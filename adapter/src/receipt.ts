// Receipt writer for the polyglot runner (fields aligned with bench/polyglot agentReceipt).
// Ported from cherryX devtools/dshadapter/main.go (behavioral spec, prompt D session).

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface ReceiptData {
  terminatedBy: string
  turns: number
  calls: number
  prompt: number
  cached: number
  completion: number
  reasoning: number
  total: number
  error?: string
}

export function receiptJson(data: ReceiptData): Record<string, unknown> {
  const rec: Record<string, unknown> = {
    terminated_by: data.terminatedBy,
    turns_used: data.turns,
    tokens_used: data.total,
    tokens: {
      model_calls: data.calls,
      prompt_tokens: data.prompt,
      cached_tokens: data.cached,
      completion_tokens: data.completion,
      reasoning_tokens: data.reasoning,
    },
  }
  if (data.error) rec.error = data.error
  return rec
}

export function writeReceipt(dir: string, data: ReceiptData): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'receipt.json'), JSON.stringify(receiptJson(data), null, 2), 'utf8')
}
