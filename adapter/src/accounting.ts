// NDJSON event accounting for `dsh --json` (port of dshadapter accounting).
// Ported from cherryX devtools/dshadapter/main.go (behavioral spec, prompt D session).
//
// dsh usage semantics: inputTokens counts only uncached input; cached input is
// in cacheReadTokens. Receipt prompt_tokens = input + cacheRead (+ cacheWrite).
// One step equals one model call; turns count completed steps (step_end).

export interface DshUsage {
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
}

export interface DshEvent {
  type?: string
  phase?: string
  usage?: DshUsage
  tool?: string
  status?: string
  reason?: { kind?: string }
  message?: string
  turn?: number
}

export interface AccountingSnapshot {
  steps: number
  modelCalls: number
  prompt: number
  cached: number
  completion: number
  reasoning: number
  total: number
  /** Terminal status turn_end reason kind from `dsh --json` (e.g. completed, blocked, error). */
  turnEndKind: string | null
}

export class Accounting {
  private steps = 0
  private modelCalls = 0
  private prompt = 0
  private cached = 0
  private completion = 0
  private reasoning = 0
  private total = 0
  private turnEndKind: string | null = null

  observe(ev: DshEvent): void {
    if (ev.type === 'status' && ev.phase === 'turn_end') {
      this.turnEndKind = ev.reason?.kind ?? null
      return
    }
    if (ev.type === 'status' && ev.phase === 'step_end') {
      this.steps += 1
      if (ev.usage) {
        const u = ev.usage
        this.modelCalls += 1
        this.prompt += (u.inputTokens ?? 0) + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0)
        this.cached += u.cacheReadTokens ?? 0
        this.completion += u.outputTokens ?? 0
        this.reasoning += u.reasoningTokens ?? 0
        this.total += u.totalTokens ?? 0
      }
    }
  }

  snapshot(): AccountingSnapshot {
    return {
      steps: this.steps,
      modelCalls: this.modelCalls,
      prompt: this.prompt,
      cached: this.cached,
      completion: this.completion,
      reasoning: this.reasoning,
      total: this.total,
      turnEndKind: this.turnEndKind,
    }
  }
}
