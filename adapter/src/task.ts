// Task YAML + duration parsing for the dsh-angel adapter.
// Ported from cherryX devtools/dshadapter/main.go (behavioral spec, prompt D session).

export interface ParsedTaskSpec {
  promptFile: string
  turnCap: number
}

export function parseTaskSpec(data: string): ParsedTaskSpec | null {
  const promptMatch = data.match(/prompt_file:\s*"([^"]+)"/)
  if (!promptMatch) return null
  const turnsMatch = data.match(/turns:\s*(\d+)/)
  let turnCap = turnsMatch ? Number.parseInt(turnsMatch[1], 10) : 0
  if (!Number.isFinite(turnCap) || turnCap <= 0) turnCap = 60
  return { promptFile: promptMatch[1], turnCap }
}

/** Parse a Go-style duration ("570s", "9m30s", "1h2m3s") to milliseconds. */
export function parseDurationMs(value: string): number | null {
  const trimmed = value.trim()
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000
  const re = /(\d+(?:\.\d+)?)(ns|us|µs|ms|s|m|h)/g
  let total = 0
  let consumed = ''
  let match: RegExpExecArray | null
  while ((match = re.exec(trimmed)) !== null) {
    if (match.index !== consumed.length) return null
    consumed += match[0]
    const amount = Number.parseFloat(match[1])
    const unit = match[2]
    const factor = unit === 'ns' ? 1e-6
      : unit === 'us' || unit === 'µs' ? 1e-3
        : unit === 'ms' ? 1
          : unit === 's' ? 1000
            : unit === 'm' ? 60000
              : 3600000
    total += amount * factor
  }
  if (consumed.length === 0 || consumed.length !== trimmed.length) return null
  return total
}

/** Format milliseconds roughly like Go's time.Duration.String() for messages. */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`
  const totalSeconds = ms / 1000
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const secondsText = Number.isInteger(seconds) ? `${seconds}s` : `${seconds.toFixed(3).replace(/0+$/, '')}s`
  if (hours > 0) return `${hours}h${minutes}m${secondsText}`
  if (minutes > 0) return `${minutes}m${secondsText}`
  return secondsText
}

export interface AdapterFlags {
  task: string
  workspace: string
  receiptsDir: string
  transcript: string
  dsh: string
  dshHome: string
  profile: string
  gitBin: string
  timeoutMs: number
}

export const DEFAULT_FLAGS: AdapterFlags = {
  task: '',
  workspace: '.',
  receiptsDir: 'receipts',
  transcript: '',
  dsh: 'C:/Users/Jerry/AppData/Local/Programs/DeepSeek Harness/resources/runtime/cli/bin/dsh.cmd',
  dshHome: 'E:/tmp/dsh-bench/home',
  profile: 'headless',
  gitBin: 'D:/Program Files/Git/bin',
  timeoutMs: 570_000,
}

export class FlagError extends Error {}

export function parseFlags(argv: string[]): AdapterFlags {
  const flags: AdapterFlags = { ...DEFAULT_FLAGS }
  const takesValue = new Set(['task', 'workspace', 'receipts-dir', 'transcript', 'dsh', 'dsh-home', 'profile', 'git-bin', 'timeout'])
  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i]
    if (!raw.startsWith('--')) throw new FlagError(`unexpected argument: ${raw}`)
    let name = raw.slice(2)
    let value: string | undefined
    const eq = name.indexOf('=')
    if (eq >= 0) {
      value = name.slice(eq + 1)
      name = name.slice(0, eq)
    }
    if (!takesValue.has(name)) throw new FlagError(`unknown flag: --${name}`)
    if (value === undefined) {
      i += 1
      if (i >= argv.length) throw new FlagError(`flag needs an argument: --${name}`)
      value = argv[i]
    }
    switch (name) {
      case 'task': flags.task = value; break
      case 'workspace': flags.workspace = value; break
      case 'receipts-dir': flags.receiptsDir = value; break
      case 'transcript': flags.transcript = value; break
      case 'dsh': flags.dsh = value; break
      case 'dsh-home': flags.dshHome = value; break
      case 'profile': flags.profile = value; break
      case 'git-bin': flags.gitBin = value; break
      case 'timeout': {
        const ms = parseDurationMs(value)
        if (ms === null) throw new FlagError(`invalid timeout: ${value}`)
        flags.timeoutMs = ms
        break
      }
    }
  }
  if (flags.task === '') throw new FlagError('--task 必填')
  return flags
}
