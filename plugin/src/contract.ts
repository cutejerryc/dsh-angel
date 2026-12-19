// G12 task-contract literalness heuristics (2026-12-19).
// Origin: arena failure-trajectory audit (angelX/tunc-cli/arcus on the 25-task
// frontier-harness-eval lite set):
//   - dna-insert: the prompt names primer3 oligotm with exact flags as the
//     ground truth; the failing run checked with a substitute formula whose
//     Tm difference was 1.3 C while the grader's flagged oligotm saw 6.5 C.
//   - chess-best-move: the prompt says "if there are multiple winning moves,
//     print them all"; the failing run verified only "mate in 1" and missed
//     one of the two expected moves.
//   - video-processing: the prompt leaves the frame definition vague and
//     gives one example video; runs that validated only the example missed
//     the grader's frame window on the unseen test video.
//   - caffe-cifar-10 / portfolio-optimization: a numeric threshold was met
//     on the example/default scale but missed at the grader's scale or by a
//     small margin (0.43 < 0.45 accuracy; 1.10x < 1.2x speedup).
// Each contract steer fires at most once per kind. Evidence is matched
// heuristically against the commands and file contents the model produced;
// when in doubt the check resolves to "satisfied" (allow), mirroring G7.

export type ContractKind = 'ground-truth-tool' | 'enumerate-all' | 'numeric-threshold' | 'unlabeled-instance'

export interface ContractItem {
  kind: ContractKind
  /** Literal tokens that must appear in the observed commands/artifacts. */
  tokens: string[]
  /** Short excerpt of the task text that triggered the contract. */
  quote: string
  /** Numeric literal to look for (numeric-threshold only). */
  number?: string
}

export function contractKey(item: ContractItem): string {
  if (item.kind === 'ground-truth-tool') return `${item.kind}:${item.tokens.join('|')}`
  if (item.kind === 'numeric-threshold') return `${item.kind}:${item.number ?? ''}`
  return item.kind
}

const GROUND_TRUTH_RE = /\bground\s+truth\b|\bmust\s+be\s+computed\s+with\b|\bwith\s+the\s+following\s+flags\b/gi
const TOOL_NAME_RE = /([A-Za-z][\w.-]*)'s\s+(?=[A-Za-z])|\b([A-Za-z][\w.-]*)\s+tool\b|\buse\s+(?:the\s+)?([A-Za-z][\w.-]*)\s+(?:tool|command|binary|cli)\b/gi
const FLAG_RE = /(?:^|[\s`"'(])(--?[A-Za-z][\w-]*)(?:\s+([A-Za-z0-9_.-]+))?/g

const ENUMERATE_RE = /(?:print|output|list|report|return|write)\s+them\s+all\b|\bprint\s+all\b|\blist\s+all\b|\ball\s+(?:valid|winning|possible|optimal|candidate)?\s*(?:moves|solutions|answers|pairs|candidates)\b|\bif\s+(?:there\s+are\s+)?multiple\b[^.\n]{0,60}\ball\b|\bone\s+per\s+line\b/gi
const ENUMERATE_EVIDENCE_RE = /exhaust|enumerat|all[_ -]?(?:moves|solutions|candidates|answers|pairs)|itertools|for\s+\w+\s+in\s+[^\n]*\bmoves\b|permutations|combinations|iter_|product\(|double[_ -]?check|verify[_ -]?all/i

const THRESHOLD_RE = /\b(?:at\s+least|at\s+most|no\s+more\s+than|no\s+less\s+than|greater\s+than|less\s+than|within|below|above|exceed(?:s|ing)?|faster\s+than|slower\s+than|minimum(?:\s+of)?|maximum(?:\s+of)?|>=|<=|≥|≤)\s*~?\s*(\d+(?:\.\d+)?)\s*(%|percent\b|x\b|times\b|seconds?\b|frames?\b|degrees?\b|ms\b)?/gi
const THRESHOLD_CONTEXT_RE = /%|percent|accuracy|faster|slower|speed|performance|threshold|requirement|frames?|degrees|timeout|latency/i

const UNLABELED_RE = /\bfigure\s+out\s+how\s+to\b|\bexample\b[^.\n]{0,60}\bfor\s+(?:development|testing)\b|\bwill\s+be\s+tested\s+on\b|\ball\s+(?:test|other|hidden|unseen)\s+(?:videos|cases|inputs|files)\b|\bunseen\b|\bhidden\s+(?:tests?|cases?|inputs?)\b/gi
const UNLABELED_EVIDENCE_RE = /synthetic|generat|perturb|varied|variation|differential|shift|mirror|speed|noise|fuzz|stress|separate\s+(?:video|input|case)|synthetic_/i

const NON_TOOL_WORDS = /^(?:it|this|that|the|a|an|output|which|what)$/i

function excerpt(text: string, index: number, length = 140): string {
  const start = Math.max(0, index - 40)
  return text.slice(start, Math.min(text.length, index + length)).replace(/\s+/g, ' ').trim()
}

function unique(values: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    if (!value || seen.has(value)) continue
    seen.add(value)
    out.push(value)
  }
  return out
}

function collectGroundTruthItems(source: string): ContractItem[] {
  const items: ContractItem[] = []
  let count = 0
  for (const match of source.matchAll(GROUND_TRUTH_RE)) {
    if (count++ > 4) break
    const window = source.slice(Math.max(0, match.index - 160), match.index + 220)
    const tools: string[] = []
    for (const tm of window.matchAll(TOOL_NAME_RE)) {
      const name = tm[1] || tm[2] || tm[3]
      if (name && !NON_TOOL_WORDS.test(name)) tools.push(name.toLowerCase())
    }
    const flags: string[] = []
    const flagWindow = source.slice(match.index, match.index + 260)
    for (const fm of flagWindow.matchAll(FLAG_RE)) flags.push(fm[1])
    const tokens = unique([...tools, ...flags])
    if (tokens.length === 0) continue
    items.push({ kind: 'ground-truth-tool', tokens, quote: excerpt(source, match.index) })
  }
  return items
}

export function parseTaskContract(text: string): ContractItem[] {
  const source = text ?? ''
  if (source.trim().length === 0) return []
  const items: ContractItem[] = []

  for (const match of source.matchAll(ENUMERATE_RE)) {
    items.push({ kind: 'enumerate-all', tokens: [], quote: excerpt(source, match.index) })
  }
  for (const match of source.matchAll(UNLABELED_RE)) {
    items.push({ kind: 'unlabeled-instance', tokens: [], quote: excerpt(source, match.index) })
  }
  let guard = 0
  for (const match of source.matchAll(THRESHOLD_RE)) {
    if (guard++ > 6) break
    const number = match[1]
    const unit = match[2] ?? ''
    const phrase = match[0]
    const context = source.slice(Math.max(0, match.index - 80), match.index + phrase.length + 80)
    if (!THRESHOLD_CONTEXT_RE.test(`${phrase} ${unit} ${context}`)) continue
    items.push({ kind: 'numeric-threshold', tokens: [], number, quote: excerpt(source, match.index) })
  }
  items.push(...collectGroundTruthItems(source))

  const seen = new Set<string>()
  const result: ContractItem[] = []
  let numeric = 0
  for (const item of items) {
    const key = contractKey(item)
    if (seen.has(key)) continue
    if (item.kind === 'numeric-threshold' && numeric >= 2) continue
    if (item.kind === 'numeric-threshold') numeric += 1
    seen.add(key)
    result.push(item)
  }
  return result
}

export function hasContractEvidence(item: ContractItem, observedText: string): boolean {
  const text = observedText ?? ''
  if (text.trim().length === 0) return false
  const lower = text.toLowerCase()
  switch (item.kind) {
    case 'ground-truth-tool': {
      const names = item.tokens.filter((token) => !token.startsWith('-'))
      const flags = item.tokens.filter((token) => token.startsWith('-'))
      const nameSeen = names.length === 0 || names.some((token) => lower.includes(token.toLowerCase()))
      const escape = (token: string) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      return nameSeen && flags.every((token) => new RegExp(`(?:^|[\\s=\`'"(])${escape(token.toLowerCase())}(?=$|[\\s,;\`'")])`).test(lower))
    }
    case 'enumerate-all':
      return ENUMERATE_EVIDENCE_RE.test(text)
    case 'unlabeled-instance':
      return UNLABELED_EVIDENCE_RE.test(text)
    case 'numeric-threshold': {
      if (!item.number) return true
      const escaped = item.number.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      return new RegExp(`(?<![\\d.])${escaped}(?![\\d.])`).test(text)
    }
  }
}
