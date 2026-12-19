// G7 differential verification heuristics (prompt D session). Origin: tunc
// trajectory audit (cherryX docs/community-harness-mechanisms.md appendix B.3/B.5):
// angelX died four times on image 36 because its only end-of-run check replayed
// the single provided sample; tunc ran differential tests on generated inputs.
//
// Heuristic for "did this verification command only use task-text samples?":
// file-like tokens in the command are compared with file-like tokens in the
// task text (the "sample words"). A command that references any other input
// path, or that runs inline code (python -c / node -e / heredoc) with its own
// literals, counts as an independent/self-made check and is allowed through.
// False positives therefore resolve to "allow".

const FILE_TOKEN_RE = new RegExp(
  [
    '[A-Za-z]:[\\\\/][^\\s"\'`<>|,;:()\\[\\]{}]+',
    '(?:[\\w.-]+[\\\\/])+[\\w.-]+',
    '\\b[\\w-]+\\.(?:py|pyi|js|mjs|cjs|ts|tsx|jsx|json|jsonl|txt|csv|tsv|dat|in|out|md|rst|rs|go|c|cc|cpp|hpp|h|sh|bash|zsh|ps1|yaml|yml|toml|xml|html|css|png|jpg|jpeg|gif|bmp|svg|bin|log|pem|key|cfg|ini|conf|sql|db|wasm|ipynb)\\b',
  ].join('|'),
  'gi',
)

const INLINE_CODE_RE = /\b(?:python3?|node|ruby|perl|deno|bun)\b[^\n]*(?:\s-[A-Za-z]*[ce]\b|<<|--eval|--input-type)/i

export function normalizeFileToken(token: string): string {
  return token
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/[.,;:!?)]+$/g, '')
    .toLowerCase()
}

export function extractFileTokens(text: string): string[] {
  const tokens: string[] = []
  const source = text ?? ''
  for (const match of source.matchAll(FILE_TOKEN_RE)) {
    const token = normalizeFileToken(match[0])
    if (token.length < 3) continue
    if (token.includes('://') || token.startsWith('http')) continue
    tokens.push(token)
  }
  return tokens
}

export function basenameOf(token: string): string {
  const slash = token.lastIndexOf('/')
  return slash >= 0 ? token.slice(slash + 1) : token
}

export function buildSampleTokens(taskText: string): string[] {
  const seen = new Set<string>()
  for (const token of extractFileTokens(taskText)) {
    seen.add(token)
    seen.add(basenameOf(token))
  }
  return [...seen]
}

export type VerificationSource = 'sample' | 'independent'

export function classifyVerificationCommand(command: string, sampleTokens: Iterable<string>): VerificationSource {
  const samples = new Set<string>()
  for (const token of sampleTokens) {
    const normalized = normalizeFileToken(token)
    samples.add(normalized)
    samples.add(basenameOf(normalized))
  }
  const inlineCode = INLINE_CODE_RE.test(command)
  const tokens = extractFileTokens(command)
  if (tokens.length === 0) {
    // A bare test-runner command (pytest, npm test, go test, node --test) runs
    // the task-provided suite; inline ad-hoc programs use self-made inputs.
    return inlineCode ? 'independent' : 'sample'
  }
  const allFromTask = tokens.every((token) => samples.has(token) || samples.has(basenameOf(token)))
  if (inlineCode) {
    // Inline code with a task file reference still hard-codes the model's own
    // literals; treat it as an independent check and allow it through.
    return 'independent'
  }
  return allFromTask ? 'sample' : 'independent'
}
