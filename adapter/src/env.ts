// Child environment construction and secret screening for the dsh-angel adapter.
// Ported from cherryX devtools/dshadapter/main.go (behavioral spec, prompt D session).
// Secret rule: the dsh child process may only ever see the placeholder key; the
// real key lives in the metering proxy process. A real key in our own
// environment makes the adapter refuse to start.

import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const PLACEHOLDER = 'bench-proxy-holds-the-key'

// Git Bash on Windows has no working `python3` (only a Store alias that fails
// with "command not found"), while the model habitually calls python3. A
// one-line shim under the isolated DSH_HOME makes the default Git Bash shell
// behave like the WSL environment the tasks were authored for.
export const PYTHON3_SHIM = '#!/usr/bin/env bash\nexec python "$@"\n'

export function ensurePython3Shim(dshHome: string): string {
  try {
    const dir = join(dshHome, 'shims')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'python3')
    writeFileSync(file, PYTHON3_SHIM, 'utf8')
    try { chmodSync(file, 0o755) } catch { /* NTFS may not keep POSIX mode bits */ }
    return dir.replace(/\\/g, '/')
  } catch {
    return ''
  }
}

export const SECRET_ENV_KEYS = [
  'DEEPSEEK_API_KEY',
  'RESEARCH_AGENT_LLM_API_KEY',
  'QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY',
]

export const SECRET_NAME_RE = /(API_?KEY|SECRET|PASSW(OR)?D|CREDENTIAL|TOKEN)/i

export function findRealSecretEnv(env: Record<string, string | undefined>, placeholder = PLACEHOLDER): string[] {
  const offending: string[] = []
  for (const key of SECRET_ENV_KEYS) {
    const value = (env[key] ?? '').trim()
    if (value !== '' && value !== placeholder) offending.push(key)
  }
  return offending
}

export interface ChildEnvOptions {
  placeholder: string
  gitBin: string
  dshHome: string
  /** Optional shim directory placed before Git bin on PATH (python3 wrapper). */
  shimDir?: string
}

export function buildChildEnv(
  env: Record<string, string | undefined>,
  options: ChildEnvOptions,
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue
    if (SECRET_NAME_RE.test(name)) continue
    if (name.toLowerCase() === 'path') {
      const prefix = [options.shimDir, options.gitBin].filter((part): part is string => Boolean(part)).join(';')
      out[name] = prefix ? `${prefix};${value}` : value
      continue
    }
    out[name] = value
  }
  if (!Object.keys(out).some((key) => key.toLowerCase() === 'path')) {
    out.PATH = [options.shimDir, options.gitBin].filter((part): part is string => Boolean(part)).join(';')
  }
  out.QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY = options.placeholder
  out.DEEPSEEK_API_KEY = options.placeholder
  out.RESEARCH_AGENT_LLM_API_KEY = options.placeholder
  out.DSH_HOME = options.dshHome
  return out
}
