// Adaptive G3 step limit (prompt D session, P2).
// The r2 experiment ran every task with stepLimit 10. Simple tasks finish well
// inside 10 steps, while multi-file or algorithm-heavy tasks need more room;
// this heuristic scores the first user message (plus its parsed deliverable
// list) and widens the step limit up to a configured cap. Deterministic and
// inspectable: every point is recorded in `reasons`.

import type { AdaptiveStepLimitConfig } from './config.js'

export interface ComplexityAssessment {
  score: number
  reasons: string[]
  stepLimit: number
}

const COMPLEXITY_KEYWORDS = /\b(?:implement|algorithm|class|interface|refactor|parse|parser|interpreter|compiler|simulate|simulation|optimize|optimise|concurrency|concurrent|thread|network|protocol|state\s+machine|recursive|matrix|graph|tree)\b/gi
const FILE_PATH = /\b[\w./-]+\.(?:py|pyi|js|mjs|cjs|ts|tsx|jsx|go|cpp|cc|cxx|hpp|h|rs|java|rb|txt|json|csv|tsv|md|yaml|yml|toml|xml|html|css|sh|sql)\b/gi
const LIST_ITEM = /^\s*(?:\d+[.)]|[-*])\s+\S/gm

export function assessTaskComplexity(
  taskText: string,
  deliverables: string[],
  baseSteps: number,
  adaptive: AdaptiveStepLimitConfig,
): ComplexityAssessment {
  const text = taskText ?? ''
  let score = 0
  const reasons: string[] = []

  const length = text.length
  if (length >= 300) {
    const points = length >= 2000 ? 3 : length >= 900 ? 2 : 1
    score += points
    reasons.push(`task text length ${length} (+${points})`)
  }

  const deliverableCount = deliverables.length
  if (deliverableCount >= 2) {
    const points = deliverableCount >= 4 ? 3 : 2
    score += points
    reasons.push(`deliverables ${deliverableCount} (+${points})`)
  }

  const keywords = new Set<string>()
  for (const match of text.matchAll(COMPLEXITY_KEYWORDS)) keywords.add(match[0].toLowerCase())
  if (keywords.size > 0) {
    const points = Math.min(3, keywords.size)
    score += points
    reasons.push(`complexity keywords ${keywords.size} (${[...keywords].slice(0, 4).join(', ')}) (+${points})`)
  }

  const listItems = [...text.matchAll(LIST_ITEM)].length
  if (listItems >= 3) {
    const points = listItems >= 6 ? 2 : 1
    score += points
    reasons.push(`requirement items ${listItems} (+${points})`)
  }

  const fileTokens = new Set<string>()
  for (const match of text.matchAll(FILE_PATH)) fileTokens.add(match[0].toLowerCase())
  for (const path of deliverables) fileTokens.add(path.toLowerCase())
  if (fileTokens.size >= 3) {
    const points = fileTokens.size >= 6 ? 2 : 1
    score += points
    reasons.push(`referenced files ${fileTokens.size} (+${points})`)
  }

  const base = Math.max(1, Math.trunc(baseSteps))
  const max = Math.max(base, Math.trunc(adaptive.maxSteps))
  const scale = Math.max(0, adaptive.stepScale)
  const stepLimit = Math.max(base, Math.min(max, base + Math.round(score * scale)))
  return { score, reasons, stepLimit }
}
