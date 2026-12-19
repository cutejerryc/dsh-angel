import { test } from 'vitest'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Accounting } from '../src/accounting.js'
import { buildChildEnv, ensurePython3Shim, findRealSecretEnv, PLACEHOLDER } from '../src/env.js'
import { receiptJson, writeReceipt } from '../src/receipt.js'
import { FlagError, formatDuration, parseDurationMs, parseFlags, parseTaskSpec } from '../src/task.js'
import { runCli } from '../src/adapter.js'

test('task yaml parsing extracts prompt_file and turns with fallback 60', () => {
  const task = parseTaskSpec('name: x\nprompt_file: "E:/a/prompt.md"\nbudget: { turns: 42 }\n')
  assert.deepEqual(task, { promptFile: 'E:/a/prompt.md', turnCap: 42 })
  const fallback = parseTaskSpec('prompt_file: "p.md"')
  assert.equal(fallback?.turnCap, 60)
  assert.equal(parseTaskSpec('name: missing'), null)
})

test('Go-style durations and flags parse', () => {
  assert.equal(parseDurationMs('570s'), 570000)
  assert.equal(parseDurationMs('9m30s'), 570000)
  assert.equal(parseDurationMs('1h2m3s'), 3723000)
  assert.equal(parseDurationMs('120'), 120000)
  assert.equal(parseDurationMs('bogus'), null)
  assert.equal(formatDuration(570000), '9m30s')
  const flags = parseFlags(['--task', 't.yaml', '--workspace=W'])
  assert.equal(flags.task, 't.yaml')
  assert.equal(flags.workspace, 'W')
  assert.throws(() => parseFlags(['--task']), FlagError)
  assert.throws(() => parseFlags([]), FlagError)
  assert.throws(() => parseFlags(['--task', 't', '--nope', '1']), FlagError)
})

test('secret screening refuses real keys and child env keeps only placeholders', () => {
  assert.deepEqual(findRealSecretEnv({ DEEPSEEK_API_KEY: PLACEHOLDER, QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY: '' }), [])
  assert.deepEqual(findRealSecretEnv({ DEEPSEEK_API_KEY: 'sk-real-value' }), ['DEEPSEEK_API_KEY'])

  const env = {
    Path: 'C:\\Windows\\System32',
    HOME: 'C:\\home',
    DEEPSEEK_API_KEY: 'sk-real',
    MY_API_KEY: 'x',
    PASSWORD: 'y',
    AUTH_TOKEN: 'z',
    SAFE: 'keep',
  }
  const child = buildChildEnv(env, { placeholder: PLACEHOLDER, gitBin: 'D:/Program Files/Git/bin', dshHome: 'E:/tmp/home' })
  assert.equal(child.MY_API_KEY, undefined)
  assert.equal(child.PASSWORD, undefined)
  assert.equal(child.AUTH_TOKEN, undefined)
  assert.equal(child.SAFE, 'keep')
  assert.equal(child.Path, 'D:/Program Files/Git/bin;C:\\Windows\\System32')
  assert.equal(child.DEEPSEEK_API_KEY, PLACEHOLDER)
  assert.equal(child.RESEARCH_AGENT_LLM_API_KEY, PLACEHOLDER)
  assert.equal(child.QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY, PLACEHOLDER)
  assert.equal(child.DSH_HOME, 'E:/tmp/home')
  assert.equal(child.HOME, 'C:\\home')
})

test('Git Bash python3 shim: ensurePython3Shim writes the wrapper and shimDir prefixes PATH', () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-angel-home-'))
  const shimDir = ensurePython3Shim(home)
  assert.ok(shimDir.length > 0)
  const script = readFileSync(join(home, 'shims', 'python3'), 'utf8')
  assert.match(script, /exec python "\$@"/)
  const child = buildChildEnv(
    { Path: 'C:\Windows\System32', SAFE: 'keep' },
    { placeholder: PLACEHOLDER, gitBin: 'D:/Program Files/Git/bin', dshHome: home, shimDir },
  )
  assert.equal(child.Path, `${shimDir};D:/Program Files/Git/bin;C:\Windows\System32`)
})

test('accounting counts completed steps and aggregates usage', () => {
  const acc = new Accounting()
  acc.observe({ type: 'status', phase: 'step_start' })
  acc.observe({
    type: 'status',
    phase: 'step_end',
    usage: { inputTokens: 100, outputTokens: 20, totalTokens: 1100, cacheReadTokens: 900, cacheWriteTokens: 80, reasoningTokens: 0 },
  })
  acc.observe({ type: 'tool_call', tool: 'bash' })
  acc.observe({ type: 'status', phase: 'step_end' })
  const snap = acc.snapshot()
  assert.equal(snap.steps, 2)
  assert.equal(snap.modelCalls, 1)
  assert.equal(snap.prompt, 1080)
  assert.equal(snap.cached, 900)
  assert.equal(snap.completion, 20)
  assert.equal(snap.total, 1100)
})

test('receipt json matches runner schema and omits empty error', () => {
  const rec = receiptJson({
    terminatedBy: 'completed',
    turns: 3,
    calls: 3,
    prompt: 100,
    cached: 80,
    completion: 10,
    reasoning: 0,
    total: 110,
  })
  assert.deepEqual(rec, {
    terminated_by: 'completed',
    turns_used: 3,
    tokens_used: 110,
    tokens: {
      model_calls: 3,
      prompt_tokens: 100,
      cached_tokens: 80,
      completion_tokens: 10,
      reasoning_tokens: 0,
    },
  })
  const dir = mkdtempSync(join(tmpdir(), 'dsh-angel-receipt-'))
  writeReceipt(dir, { terminatedBy: 'budget', turns: 60, calls: 60, prompt: 1, cached: 0, completion: 0, reasoning: 0, total: 1, error: 'cap' })
  const written = JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8'))
  assert.equal(written.terminated_by, 'budget')
  assert.equal(written.error, 'cap')
})

test('adapter end-to-end against a fake dsh.cmd: stdin prompt, NDJSON accounting, transcript, receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-angel-adapter-'))
  const promptPath = join(root, 'prompt.md')
  const taskPath = join(root, 'task.yaml')
  const ws = join(root, 'ws')
  const receipts = join(root, 'receipts')
  const transcript = join(root, 'transcript.jsonl')
  const captured = join(root, 'captured-prompt.txt')
  mkdirSync(ws, { recursive: true })
  writeFileSync(promptPath, 'PROMPT-FROM-STDIN', 'utf8')
  writeFileSync(taskPath, `prompt_file: "${promptPath}"\nbudget: { turns: 10 }\n`, 'utf8')
  const fakeScript = join(root, 'fake-dsh.mjs')
  writeFileSync(fakeScript, `
import { readFileSync, writeFileSync } from 'node:fs'
const input = readFileSync(0, 'utf8')
writeFileSync(${JSON.stringify(captured)}, input, 'utf8')
process.stdout.write(JSON.stringify({ type: 'session', sessionId: 's1' }) + '\\n')
process.stdout.write(JSON.stringify({ type: 'status', phase: 'step_end', usage: { inputTokens: 10, cacheReadTokens: 90, outputTokens: 5, totalTokens: 105, reasoningTokens: 0 } }) + '\\n')
process.stdout.write(JSON.stringify({ type: 'status', phase: 'step_end', usage: { inputTokens: 20, cacheReadTokens: 80, outputTokens: 6, totalTokens: 106, reasoningTokens: 0 } }) + '\\n')
`, 'utf8')
  const fakeCmd = join(root, 'fake-dsh.cmd')
  writeFileSync(fakeCmd, `@echo off\r\nnode "${fakeScript}" %*\r\n`, 'utf8')

  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, DEEPSEEK_API_KEY: PLACEHOLDER }
  const code = await runCli([
    'run',
    '--task', taskPath,
    '--workspace', ws,
    '--receipts-dir', receipts,
    '--transcript', transcript,
    '--dsh', fakeCmd,
    '--timeout', '60s',
  ], env)
  assert.equal(code, 0)
  assert.equal(readFileSync(captured, 'utf8'), 'PROMPT-FROM-STDIN')
  const receipt = JSON.parse(readFileSync(join(receipts, 'receipt.json'), 'utf8'))
  assert.equal(receipt.terminated_by, 'completed')
  assert.equal(receipt.turns_used, 2)
  assert.equal(receipt.tokens.model_calls, 2)
  assert.equal(receipt.tokens.prompt_tokens, 200)
  assert.equal(receipt.tokens.cached_tokens, 170)
  assert.equal(receipt.tokens.completion_tokens, 11)
  const lines = readFileSync(transcript, 'utf8').trim().split('\n')
  assert.equal(lines.length, 3)
})

test('adapter refuses to start when a real-looking key is in its environment', async () => {
  const code = await runCli(['run', '--task', 'x.yaml'], { DEEPSEEK_API_KEY: 'sk-not-a-placeholder' })
  assert.equal(code, 2)
})

test('adapter termination: durable turn_end blocked is guard-blocked (exit 0), a plain nonzero exit stays error (exit 1)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-angel-termination-'))
  const promptPath = join(root, 'prompt.md')
  writeFileSync(promptPath, 'PROMPT', 'utf8')
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, DEEPSEEK_API_KEY: PLACEHOLDER }
  async function runCase(name: string, scriptBody: string, exitCode: number) {
    const dir = join(root, name)
    const ws = join(dir, 'ws')
    const receipts = join(dir, 'receipts')
    mkdirSync(ws, { recursive: true })
    const taskPath = join(dir, 'task.yaml')
    writeFileSync(taskPath, `prompt_file: "${promptPath}"\nbudget: { turns: 10 }\n`, 'utf8')
    const script = join(dir, 'fake.mjs')
    writeFileSync(script, scriptBody, 'utf8')
    const cmd = join(dir, 'fake.cmd')
    writeFileSync(cmd, `@echo off\r\nnode "${script}" %*\r\n`, 'utf8')
    const code = await runCli([
      'run', '--task', taskPath, '--workspace', ws, '--receipts-dir', receipts,
      '--dsh', cmd, '--timeout', '60s',
    ], env)
    return { code, receipt: JSON.parse(readFileSync(join(receipts, 'receipt.json'), 'utf8')) }
  }

  const blockedScript = [
    "process.stdout.write(JSON.stringify({ type: 'status', phase: 'step_end', usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 } }) + '\\n')",
    "process.stdout.write(JSON.stringify({ type: 'status', phase: 'turn_end', turn: 1, reason: { kind: 'blocked' } }) + '\\n')",
    'process.exitCode = 1',
  ].join('\n')
  const blocked = await runCase('blocked', blockedScript, 1)
  assert.equal(blocked.code, 0)
  assert.equal(blocked.receipt.terminated_by, 'guard-blocked')
  assert.equal(blocked.receipt.turns_used, 1)
  assert.equal(blocked.receipt.error, undefined)

  const errorScript = [
    "process.stdout.write(JSON.stringify({ type: 'status', phase: 'step_end', usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 } }) + '\\n')",
    'process.exitCode = 1',
  ].join('\n')
  const failed = await runCase('error', errorScript, 1)
  assert.equal(failed.code, 1)
  assert.equal(failed.receipt.terminated_by, 'error')
  assert.match(failed.receipt.error, /退出码非零/)
})
