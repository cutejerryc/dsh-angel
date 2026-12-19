// dsh-angel-adapter — translates the polyglot runner agent protocol into headless
// DeepSeek Harness (dsh) invocations.
// Ported from cherryX devtools/dshadapter/main.go (behavioral spec, prompt D session).
//
// The runner starts this process as `run --task X --workspace W --receipts-dir R
// [--transcript T]`. It becomes:
//
//   cmd.exe /d /c "<dsh.cmd>" --profile <profile> --json \
//       --permission-mode danger-full-access --approval-policy never -
//
// The prompt goes over stdin (`-` reads stdin), never through cmd.exe quoting.
// Usage is accounted from dsh's NDJSON event stream and written to receipt.json.
// Secret rule: the dsh child sees only the placeholder key; the real key lives
// in the metering proxy process. If our own environment carries a real key, we
// refuse to start.

import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Accounting, type DshEvent } from './accounting.js'
import { buildChildEnv, ensurePython3Shim, findRealSecretEnv, PLACEHOLDER } from './env.js'
import { writeReceipt } from './receipt.js'
import { FlagError, formatDuration, parseFlags, parseTaskSpec } from './task.js'

function tail(text: string, max: number): string {
  if (text.length <= max) return text
  return text.slice(text.length - max)
}

export async function runCli(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  if (argv.length < 1 || argv[0] !== 'run') {
    process.stderr.write('dsh-angel-adapter: 用法 dsh-angel-adapter run --task <yaml> --workspace <dir> --receipts-dir <dir> [--transcript <p>]\n')
    return 2
  }

  let flags
  try {
    flags = parseFlags(argv.slice(1))
  } catch (error) {
    if (error instanceof FlagError) {
      process.stderr.write(`dsh-angel-adapter: ${error.message}\n`)
      return 2
    }
    throw error
  }

  const offending = findRealSecretEnv(env, PLACEHOLDER)
  if (offending.length > 0) {
    process.stderr.write(`dsh-angel-adapter: 环境变量 ${offending.join(', ')} 不是占位符，拒绝启动（真实密钥只允许在 meterproxy 进程里）\n`)
    return 2
  }

  let taskText: string
  try {
    taskText = readFileSync(flags.task, 'utf8')
  } catch (error) {
    process.stderr.write(`dsh-angel-adapter: 读取任务文件失败: ${String(error)}\n`)
    return 2
  }
  const taskSpec = parseTaskSpec(taskText)
  if (!taskSpec) {
    process.stderr.write('dsh-angel-adapter: 任务文件里没有 prompt_file\n')
    return 2
  }
  let prompt: string
  try {
    prompt = readFileSync(taskSpec.promptFile, 'utf8')
  } catch (error) {
    process.stderr.write(`dsh-angel-adapter: 读取提示词失败: ${String(error)}\n`)
    return 2
  }
  const turnCap = taskSpec.turnCap

  try {
    mkdirSync(flags.receiptsDir, { recursive: true })
  } catch (error) {
    process.stderr.write(`dsh-angel-adapter: 创建收据目录失败: ${String(error)}\n`)
    return 2
  }

  const shimDir = ensurePython3Shim(flags.dshHome)
  const childEnv = buildChildEnv(env, {
    placeholder: PLACEHOLDER,
    gitBin: flags.gitBin,
    dshHome: flags.dshHome,
    shimDir,
  })

  return new Promise<number>((resolveExit) => {
    const child = spawn(
      'cmd.exe',
      [
        '/d',
        '/c',
        flags.dsh,
        '--profile',
        flags.profile,
        '--json',
        '--permission-mode',
        'danger-full-access',
        '--approval-policy',
        'never',
        '-',
      ],
      {
        cwd: flags.workspace,
        env: childEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      },
    )

    const accounting = new Accounting()
    const transcriptLines: string[] = []

    let killed = false
    const killTree = () => {
      if (killed) return
      killed = true
      const pid = child.pid
      if (pid !== undefined) {
        spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true })
      }
    }
    const timer = setTimeout(killTree, flags.timeoutMs)

    let stdoutBuffer = ''
    let stderrText = ''
    const handleLine = (rawLine: string) => {
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
      if (flags.transcript) transcriptLines.push(line)
      let ev: DshEvent
      try {
        ev = JSON.parse(line) as DshEvent
      } catch {
        return
      }
      accounting.observe(ev)
      if (accounting.snapshot().steps >= turnCap) killTree()
    }

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdoutBuffer += chunk
      let index: number
      while ((index = stdoutBuffer.indexOf('\n')) >= 0) {
        const line = stdoutBuffer.slice(0, index)
        stdoutBuffer = stdoutBuffer.slice(index + 1)
        handleLine(line)
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderrText += chunk
    })

    let settled = false
    const finish = (exitCode: number | null, signal: NodeJS.Signals | null, spawnError?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (stdoutBuffer.length > 0) {
        handleLine(stdoutBuffer)
        stdoutBuffer = ''
      }
      if (flags.transcript) {
        try {
          writeFileSync(flags.transcript, transcriptLines.length > 0 ? transcriptLines.join('\n') + '\n' : '', 'utf8')
        } catch {
          // A transcript write failure must not affect the receipt.
        }
      }
      const snap = accounting.snapshot()

      if (spawnError) {
        writeReceipt(flags.receiptsDir, {
          terminatedBy: 'error',
          turns: 0,
          calls: 0,
          prompt: 0,
          cached: 0,
          completion: 0,
          reasoning: 0,
          total: 0,
          error: `dsh 无法启动: ${spawnError.message}`,
        })
        process.stderr.write(`dsh-angel-adapter: dsh 无法启动: ${spawnError.message}\n`)
        resolveExit(1)
        return
      }

      let term = 'completed'
      let errMsg = ''
      if (killed) {
        term = 'budget'
        if (snap.steps >= turnCap) {
          errMsg = `dsh-angel-adapter: 达到轮数上限 ${turnCap}，终止 dsh`
        } else {
          errMsg = `dsh-angel-adapter: 运行时限 ${formatDuration(flags.timeoutMs)} 到，终止 dsh`
        }
      } else if (exitCode !== 0) {
        if (snap.turnEndKind === 'blocked') {
          // DSH headless emits a durable `turn_end: blocked` and exits 1 when
          // an agent/pre-step listener returns {kind:'reject'} (the hard-halt
          // fallback). That is a deliberate guard outcome, not a process error.
          term = 'guard-blocked'
        } else if (signal) {
          term = 'error'
          errMsg = `dsh 进程被信号终止: ${signal}; stderr: ${tail(stderrText, 2000)}`
        } else {
          term = 'error'
          errMsg = `dsh 退出码非零: exit status ${exitCode}; stderr: ${tail(stderrText, 2000)}`
        }
      }
      writeReceipt(flags.receiptsDir, {
        terminatedBy: term,
        turns: snap.steps,
        calls: snap.modelCalls,
        prompt: snap.prompt,
        cached: snap.cached,
        completion: snap.completion,
        reasoning: snap.reasoning,
        total: snap.total,
        ...(errMsg ? { error: errMsg } : {}),
      })
      process.stdout.write(
        `dsh-angel-adapter: task=${basename(flags.receiptsDir)} terminated_by=${term} steps=${snap.steps} calls=${snap.modelCalls} prompt=${snap.prompt} cached=${snap.cached} output=${snap.completion}\n`,
      )
      resolveExit(term === 'completed' || term === 'guard-blocked' ? 0 : term === 'budget' ? 2 : 1)
    }

    child.on('error', (error) => finish(null, null, error))
    child.on('close', (code, signal) => finish(code, signal))

    child.stdin.on('error', () => {})
    child.stdin.end(prompt, 'utf8')
  })
}

function isMainModule(): boolean {
  if (!process.argv[1]) return false
  try {
    return resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isMainModule()) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code
  }).catch((error) => {
    process.stderr.write(`dsh-angel-adapter: ${String(error)}\n`)
    process.exitCode = 1
  })
}
