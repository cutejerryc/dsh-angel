#!/usr/bin/env node
// Run-directory analyzer for dsh-angel (TypeScript, run with Node >= 22/24 native TS stripping:
//   node scripts/analyze.ts <run-dir> [--json]
// Computes the process metrics used in the prompt D A/B: per-task calls, pass, same-signature
// repeats (both dshstats-compatible truncated-400 keys and full-argument keys), max repeat,
// A/B alternation rounds, and guard-event-log counts.

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

type Json = Record<string, any>

function readJsonl(path: string): Json[] {
  if (!existsSync(path)) return []
  const out: Json[] = []
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      out.push(JSON.parse(line))
    } catch {
      // ignore malformed lines
    }
  }
  return out
}

function canonicalSort(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalSort)
  if (value && typeof value === 'object') {
    const rec: Record<string, unknown> = {}
    for (const key of Object.keys(value as Json).sort()) rec[key] = canonicalSort((value as Json)[key])
    return rec
  }
  return value
}

function signatureStats(transcript: Json[], truncate: number | null) {
  const counts = new Map<string, number>()
  const order: string[] = []
  for (const ev of transcript) {
    if (ev.type !== 'tool_call') continue
    let args = JSON.stringify(canonicalSort(ev.input ?? {}))
    if (truncate !== null) args = args.slice(0, truncate)
    const key = `${ev.tool}\u0000${args}`
    if (!counts.has(key)) order.push(key)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  let repeatedTotal = 0
  let maxRepeat = 0
  let repeatedSignatures = 0
  let top: { tool: string; count: number; preview: string } | null = null
  for (const key of order) {
    const count = counts.get(key) ?? 0
    if (count > 1) {
      repeatedSignatures += 1
      repeatedTotal += count - 1
      if (count > maxRepeat) {
        maxRepeat = count
        const [tool, args] = key.split('\u0000')
        top = { tool, count, preview: args.slice(0, 80) }
      }
    }
  }
  return { repeatedTotal, maxRepeat, repeatedSignatures, top }
}

function alternationRounds(transcript: Json[]): number {
  const editSigs: string[] = []
  for (const ev of transcript) {
    if (ev.type !== 'tool_call') continue
    if (ev.tool !== 'edit' && ev.tool !== 'write') continue
    if (editSigs.length > 0 && editSigs[editSigs.length - 1] === '__other__') { /* keep */ }
    editSigs.push(`${ev.tool}:${JSON.stringify(canonicalSort(ev.input ?? {}))}`)
  }
  // Count alternating A/B/A/B runs among the last two distinct signatures.
  let rounds = 0
  let last: string | null = null
  let run = 0
  for (const sig of editSigs) {
    if (sig === last) {
      run += 1
    } else {
      if (run >= 2 && (last === null || sig === editSigs[editSigs.length - 1] || true)) {
        // handled below by pair tracking
      }
      run = 1
      last = sig
    }
  }
  // Pair-based alternation: count consecutive steps where the same unordered pair repeats.
  const recent = editSigs.slice(-40)
  for (let i = 0; i + 3 < recent.length; i += 1) {
    if (recent[i] !== recent[i + 1] && recent[i] === recent[i + 2] && recent[i + 1] === recent[i + 3]) {
      rounds += 1
    }
  }
  return rounds
}

function main() {
  const args = process.argv.slice(2)
  const runDir = args.find((a) => !a.startsWith('--'))
  if (!runDir) {
    process.stderr.write('usage: node scripts/analyze.ts <run-dir> [--json]\n')
    process.exit(2)
  }
  const asJson = args.includes('--json')
  const results = readJsonl(join(runDir, 'results.jsonl'))
  const events = readJsonl(join(runDir, 'guard-events.jsonl'))
  const eventCounts = new Map<string, number>()
  for (const ev of events) {
    const key = `${ev.rule}/${ev.action}/${ev.details?.kind ?? ''}`
    eventCounts.set(key, (eventCounts.get(key) ?? 0) + 1)
  }

  const tasks = results.map((row) => {
    const transcript = readJsonl(join(runDir, 'transcripts', `${row.task}.jsonl`))
    const trunc = signatureStats(transcript, 400)
    const full = signatureStats(transcript, null)
    const toolCalls = transcript.filter((ev) => ev.type === 'tool_call').length
    const solutionDir = join(runDir, 'solutions', row.task)
    const solutionFiles = existsSync(solutionDir) ? readdirSync(solutionDir) : []
    return {
      task: row.task,
      passed: Boolean(row.passed),
      calls: row.calls ?? toolCalls,
      turns: row.turns,
      terminatedBy: row.terminated_by,
      summary: row.summary,
      missingSolutionFiles: row.missing_solution_files,
      solutionFiles,
      repeatedTotalDshstatsKey: trunc.repeatedTotal,
      maxRepeatDshstatsKey: trunc.maxRepeat,
      repeatedTotalFullArgs: full.repeatedTotal,
      maxRepeatFullArgs: full.maxRepeat,
      topRepeat: full.top,
      alternationRounds: alternationRounds(transcript),
      input: row.input,
      cached: row.cached,
    }
  })

  const summary = {
    runDir,
    solved: tasks.filter((t) => t.passed).length,
    totalTasks: tasks.length,
    totalCalls: tasks.reduce((sum, t) => sum + (t.calls ?? 0), 0),
    repeatedTotalDshstatsKey: tasks.reduce((sum, t) => sum + t.repeatedTotalDshstatsKey, 0),
    repeatedTotalFullArgs: tasks.reduce((sum, t) => sum + t.repeatedTotalFullArgs, 0),
    tasks,
    guardEvents: Object.fromEntries([...eventCounts.entries()].sort()),
  }

  if (asJson) {
    process.stdout.write(JSON.stringify(summary, null, 2) + '\n')
    return
  }
  process.stdout.write(`run: ${runDir}\n`)
  process.stdout.write('task           pass  calls  rep(key400)  rep(full)  maxRep  alt  term         solutionFiles\n')
  for (const t of tasks) {
    process.stdout.write(
      `${String(t.task).padEnd(14)} ${t.passed ? 'PASS' : 'FAIL'}  ${String(t.calls).padStart(5)}  `
      + `${String(t.repeatedTotalDshstatsKey).padStart(11)}  ${String(t.repeatedTotalFullArgs).padStart(9)}  `
      + `${String(t.maxRepeatFullArgs).padStart(6)}  ${String(t.alternationRounds).padStart(3)}  `
      + `${String(t.terminatedBy).padEnd(12)} ${t.solutionFiles.join(',')}\n`,
    )
  }
  process.stdout.write(`solved ${summary.solved}/${summary.totalTasks} | calls ${summary.totalCalls} | repeated(key400) ${summary.repeatedTotalDshstatsKey} | repeated(full) ${summary.repeatedTotalFullArgs}\n`)
  if (events.length > 0) {
    process.stdout.write('guard events:\n')
    for (const [key, count] of [...eventCounts.entries()].sort()) process.stdout.write(`  ${key}: ${count}\n`)
  }
}

main()
