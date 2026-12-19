// Simplified Smart Fold (prompt D session, P2).
// Origin: pi-prime terminal/smart-fold.ts (cherryX docs/community-harness-mechanisms.md
// §4.2): fold only contiguous passing runs of pytest / vitest / go test output;
// failure lines are never folded; give up when the total folded entries or bytes
// saved fall below the configured thresholds. Full output is already persisted
// by dsh, so only the model-visible content is replaced.

import type { SmartFoldConfig } from './config.js'
import { stripAnsi } from './util.js'

export type TestRunner = 'pytest' | 'vitest' | 'go-test'

export interface FoldResult {
  changed: boolean
  text: string
  runner: TestRunner | null
  foldedLines: number
  savedBytes: number
}

export function testRunnerForCommand(command: string): TestRunner | null {
  const cmd = command ?? ''
  if (/\bgo\s+test\b/.test(cmd)) return 'go-test'
  if (/\b(?:python[0-9.]*\s+-m\s+)?pytest\b/.test(cmd)) return 'pytest'
  if (/\b(?:npx\s+|pnpm\s+(?:exec\s+)?|yarn\s+|bunx?\s+)?vitest\b/.test(cmd)) return 'vitest'
  return null
}

export function isPassLine(runner: TestRunner, line: string): boolean {
  const clean = stripAnsi(line)
  if (runner === 'pytest') {
    return /^\s*(?:\S+::)?\S+\s+PASSED(?:\s+\[\s*\d+%\])?\s*$/.test(clean)
  }
  if (runner === 'vitest') {
    return /^\s*[✓✔√]\s+\S/.test(clean) || /^\s*PASS\s+\S+\.(?:[cm]?[jt]sx?)\b/.test(clean)
  }
  return /^\s*---\s+PASS:\s+\S+/.test(clean)
}

interface FoldUnit {
  pass: boolean
  lines: string[]
}

function foldUnits(runner: TestRunner, lines: string[]): FoldUnit[] {
  const units: FoldUnit[] = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (runner === 'go-test') {
      const clean = stripAnsi(line)
      if (/^\s*=== RUN\s+\S+/.test(clean) && i + 1 < lines.length && isPassLine('go-test', lines[i + 1])) {
        units.push({ pass: true, lines: [line, lines[i + 1]] })
        i += 1
        continue
      }
    }
    units.push({ pass: isPassLine(runner, line), lines: [line] })
  }
  return units
}

export function maybeFoldTestOutput(command: string, text: string, config: SmartFoldConfig): FoldResult {
  const unchanged = (runner: TestRunner | null = null): FoldResult => ({
    changed: false,
    text,
    runner,
    foldedLines: 0,
    savedBytes: 0,
  })
  if (!config.enabled) return unchanged()
  const runner = testRunnerForCommand(command)
  if (!runner) return unchanged()
  const source = text ?? ''
  if (source.length === 0) return unchanged(runner)
  const minRun = Math.max(1, Math.trunc(config.minPassRun))
  const minTotal = Math.max(1, Math.trunc(config.minTotalPassEntries))
  const minSaved = Math.max(0, config.minSavedBytes)

  const units = foldUnits(runner, source.split(/\r?\n/))
  const output: string[] = []
  let run: FoldUnit[] = []
  let foldedEntries = 0
  const flushRun = () => {
    if (run.length >= minRun) {
      output.push(`[... ${run.length} passing tests folded ...]`)
      foldedEntries += run.length
    } else {
      for (const unit of run) output.push(...unit.lines)
    }
    run = []
  }
  for (const unit of units) {
    if (unit.pass) {
      run.push(unit)
    } else {
      flushRun()
      output.push(...unit.lines)
    }
  }
  flushRun()

  if (foldedEntries < minTotal) return unchanged(runner)
  const folded = output.join('\n')
  const savedBytes = Buffer.byteLength(source, 'utf8') - Buffer.byteLength(folded, 'utf8')
  if (savedBytes < minSaved) {
    return { changed: false, text, runner, foldedLines: 0, savedBytes: 0 }
  }
  return { changed: true, text: folded, runner, foldedLines: foldedEntries, savedBytes }
}
