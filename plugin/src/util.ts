// Ported from cherryX devtools/dsh-guard (prompt C session).
import { createHash } from 'node:crypto'

export function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJsonValue)
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort()) sorted[key] = sortJsonValue(record[key])
    return sorted
  }
  return value
}

export function canonicalArguments(args: unknown): string {
  try {
    return JSON.stringify(sortJsonValue(args ?? {}))
  } catch {
    return JSON.stringify(String(args))
  }
}

export function canonicalCall(tool: string, args: unknown): string {
  return `${tool}\0${canonicalArguments(args)}`
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

export function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
}

export function matchesAnyPattern(command: string, patterns: RegExp[]): boolean {
  return patterns.some((pattern) => {
    pattern.lastIndex = 0
    return pattern.test(command)
  })
}

export function compilePatterns(patterns: string[]): RegExp[] {
  const compiled: RegExp[] = []
  for (const source of patterns) {
    try {
      compiled.push(new RegExp(source, 'i'))
    } catch {
      // A malformed user pattern is ignored rather than crashing the turn.
    }
  }
  return compiled
}

export function textOfContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (block && typeof block === 'object') {
      const b = block as { type?: string; text?: unknown }
      if (typeof b.text === 'string') parts.push(b.text)
    }
  }
  return parts.join('\n')
}
