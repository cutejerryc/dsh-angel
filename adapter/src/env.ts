// Child environment construction and secret screening for the dsh-angel adapter.
// Ported from cherryX devtools/dshadapter/main.go (behavioral spec, prompt D session).
// Secret rule: the dsh child process may only ever see the placeholder key; the
// real key lives in the metering proxy process. A real key in our own
// environment makes the adapter refuse to start.

export const PLACEHOLDER = 'bench-proxy-holds-the-key'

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
      out[name] = options.gitBin ? `${options.gitBin};${value}` : value
      continue
    }
    out[name] = value
  }
  if (!Object.keys(out).some((key) => key.toLowerCase() === 'path')) {
    out.PATH = options.gitBin
  }
  out.QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY = options.placeholder
  out.DEEPSEEK_API_KEY = options.placeholder
  out.RESEARCH_AGENT_LLM_API_KEY = options.placeholder
  out.DSH_HOME = options.dshHome
  return out
}
