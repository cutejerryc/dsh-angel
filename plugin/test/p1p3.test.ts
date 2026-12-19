// P1 write-then-verify gate and P3 blind whole-file rewrite guard tests.
// Synthetic call sequences, no network or filesystem access.

import { test } from 'vitest'
import assert from 'node:assert/strict'
import { GuardEngine, rewriteSimilarity } from '../src/engine.js'

function makeEngine(overrides: Record<string, unknown> = {}): GuardEngine {
  const engine = new GuardEngine({
    g1: { enabled: false },
    g2: { enabled: false },
    g3: { enabled: false },
    g4: { enabled: false },
    g6: { enabled: false },
    g7: { enabled: false },
    g8: { enabled: false },
    g10: { enabled: false },
    g11: { enabled: false },
    g12: { enabled: false },
    ...overrides,
  } as any)
  engine.setStep(1, 1)
  return engine
}

function bashResult(exitCode: number, text: string) {
  return {
    isError: false,
    text,
    stdout: text,
    value: {
      kind: 'foreground',
      exitCode,
      timedOut: false,
      aborted: false,
      signal: null,
      stdout: { text, truncated: false },
      stderr: { text: '', truncated: false },
    },
  }
}

function editResult(path: string, after: string) {
  return { isError: false, text: `Edited ${path}`, value: { path, before: '', after } }
}

function writeResult(path: string, after: string) {
  return { isError: false, text: `Wrote ${path}`, value: { path, before: '', after } }
}

const counter = { n: 0 }
function runCall(engine: GuardEngine, tool: string, args: unknown, result: any, step: number) {
  counter.n += 1
  engine.setStep(1, step)
  const pre = engine.preExecute({ callId: `p1p3-${counter.n}`, tool, arguments: args })
  if (pre.decision === 'deny') return { pre, res: null as any }
  const res = engine.onResult(pre.meta, result, { denied: false, executable: true })
  return { pre, res }
}

const P1 = { enabled: true, verifyAfterEdit: true, verifyGateMaxBlocks: 2, requirePriorFailure: true }
const P3 = { enabled: true, rewriteGuard: true, rewriteLimit: 2, rewriteSimilarity: 0.9 }

const LARGE_A = Array.from({ length: 24 }, (_, i) => `def line_${i}(value):\n    return value + ${i}`).join('\n') + '\n'
const LARGE_B = LARGE_A.replace('return value + 7', 'return value * 3')
const LARGE_C = Array.from({ length: 24 }, (_, i) => `class Other${i}:\n    def run(self):\n        return ${i} * 11`).join('\n') + '\n'

// ------------------------------------------------------------------ P1

test('P1 trigger: edit lands, next edit is refused, a verifier attempt unlocks editing', () => {
  const engine = makeEngine({ g5: P1 })
  const first = runCall(engine, 'edit', { file_path: 'app.py', old_string: 'a', new_string: 'b' },
    editResult('app.py', 'b'), 1)
  assert.equal(first.pre.decision, 'allow')
  assert.ok(first.res.notices.some((n: any) => n.rule === 'g5' && n.details?.kind === 'verify-after-edit'))
  assert.equal(engine.snapshot().verificationPending, true)

  const blocked = runCall(engine, 'edit', { file_path: 'app.py', old_string: 'b', new_string: 'c' },
    editResult('app.py', 'c'), 2)
  assert.equal(blocked.pre.decision, 'deny')
  assert.equal(blocked.pre.events.some((e) => e.rule === 'g5' && e.action === 'deny'
    && e.details?.kind === 'verify-before-edit'), true)
  assert.equal(engine.snapshot().verificationPending, true)

  // A red verifier is still a real verification attempt: record it honestly
  // and allow the next edit to fix the failing code.
  const red = runCall(engine, 'bash', { command: 'pytest -q' }, bashResult(1, '1 failed, 3 passed'), 3)
  assert.equal(red.res.conclude, false)
  assert.equal(engine.snapshot().verificationPending, false)
  const fix = runCall(engine, 'edit', { file_path: 'app.py', old_string: 'b', new_string: 'c' },
    editResult('app.py', 'c'), 4)
  assert.equal(fix.pre.decision, 'allow')
  assert.equal(engine.snapshot().verificationPending, true)
})

test('P1 green conclude: first exit-0 verifier after an edit ends the turn even with requirePriorFailure', () => {
  const engine = makeEngine({ g5: P1 })
  runCall(engine, 'edit', { file_path: 'app.py', old_string: 'a', new_string: 'b' }, editResult('app.py', 'b'), 1)
  const green = runCall(engine, 'bash', { command: 'pytest -q' }, bashResult(0, '4 passed'), 2)
  assert.equal(green.res.conclude, true)
  assert.equal(green.res.concludeReason, 'green')
  assert.equal(engine.snapshot().lastVerificationOutcome, 'passed')
  assert.equal(engine.snapshot().verificationPending, false)
  assert.ok(green.res.events.some((e) => e.rule === 'g5' && e.action === 'conclude'))
})

test('P1 finish gate and no duplicate notices: unverified edit steers the stop checkpoint once', () => {
  const engine = makeEngine({
    g5: P1,
    g4: { enabled: true, checkEditedUntested: true },
    g11: { enabled: true, postEdit: true },
  })
  const edit = runCall(engine, 'edit', { file_path: 'app.py', old_string: 'a', new_string: 'b' },
    editResult('app.py', 'b'), 1)
  assert.equal(edit.res.notices.filter((n: any) => n.rule === 'g5' && n.details?.kind === 'verify-after-edit').length, 1)
  assert.equal(edit.res.notices.filter((n: any) => n.details?.kind === 'post-edit').length, 0)
  const stop = engine.onTurnStopping(1)
  assert.match(stop.steerText ?? '', /VERIFY THIS CHANGE BEFORE EDITING AGAIN OR FINISHING/)
  assert.ok(stop.facts.includes('verify-after-edit'))
  assert.equal(stop.facts.includes('edited-untested'), false)
  assert.equal(engine.onTurnStopping(1).events.filter((e) => e.rule === 'g5').length, 0)
})

test('P1 deadlock guard: the configured block budget eventually lets an edit through', () => {
  const engine = makeEngine({ g5: { ...P1, verifyGateMaxBlocks: 2 } })
  runCall(engine, 'edit', { file_path: 'app.py', old_string: 'a', new_string: 'b' }, editResult('app.py', 'b'), 1)
  assert.equal(runCall(engine, 'edit', { file_path: 'app.py', old_string: 'b', new_string: 'c' },
    editResult('app.py', 'c'), 2).pre.decision, 'deny')
  assert.equal(runCall(engine, 'edit', { file_path: 'app.py', old_string: 'b', new_string: 'c' },
    editResult('app.py', 'c'), 3).pre.decision, 'deny')
  const allowed = runCall(engine, 'edit', { file_path: 'app.py', old_string: 'b', new_string: 'c' },
    editResult('app.py', 'c'), 4)
  assert.equal(allowed.pre.decision, 'allow')
})

test('P1 disabled: edits are not gated, no post-edit G5 notice, no G5 stop steer, and first green does not conclude', () => {
  const engine = makeEngine({ g5: { enabled: true, verifyAfterEdit: false, requirePriorFailure: true } })
  runCall(engine, 'edit', { file_path: 'app.py', old_string: 'a', new_string: 'b' }, editResult('app.py', 'b'), 1)
  const second = runCall(engine, 'edit', { file_path: 'app.py', old_string: 'b', new_string: 'c' }, editResult('app.py', 'c'), 2)
  assert.equal(second.pre.decision, 'allow')
  assert.equal(second.res.notices.filter((n: any) => n.rule === 'g5').length, 0)
  assert.equal(engine.onTurnStopping(1).events.filter((e) => e.rule === 'g5').length, 0)
  const green = runCall(engine, 'bash', { command: 'pytest -q' }, bashResult(0, '4 passed'), 3)
  assert.equal(green.res.conclude, false)
})

test('P1 false-positive release: a normal edit followed by its own green test concludes, unaffected tools stay allowed', () => {
  const engine = makeEngine({ g5: P1 })
  const read = runCall(engine, 'read', { file_path: 'app.py' }, { isError: false, text: 'source', value: {} }, 1)
  assert.equal(read.pre.decision, 'allow')
  runCall(engine, 'edit', { file_path: 'app.py', old_string: 'a', new_string: 'b' }, editResult('app.py', 'b'), 2)
  const unrelated = runCall(engine, 'read', { file_path: 'other.py' }, { isError: false, text: 'x', value: {} }, 3)
  assert.equal(unrelated.pre.decision, 'allow')
  const green = runCall(engine, 'bash', { command: 'pytest -q' }, bashResult(0, '4 passed'), 4)
  assert.equal(green.res.conclude, true)
})

// ------------------------------------------------------------------ P3

test('P3 helper similarity: near-identical content is high, a genuinely different rewrite is low', () => {
  assert.ok(rewriteSimilarity(LARGE_A, LARGE_B) >= 0.9)
  assert.ok(rewriteSimilarity(LARGE_A, LARGE_C) < 0.5)
  assert.equal(rewriteSimilarity('a\nb', 'a\nb'), 1)
})

test('P3 trigger: first write is allowed, repeated near-identical write is refused, edit stays available', () => {
  const engine = makeEngine({ g11: { ...P3, rewriteLimit: 5 } })
  const first = runCall(engine, 'write', { file_path: 'bowling.py', content: LARGE_A }, writeResult('bowling.py', LARGE_A), 1)
  assert.equal(first.pre.decision, 'allow')
  const similar = runCall(engine, 'write', { file_path: 'bowling.py', content: LARGE_B }, writeResult('bowling.py', LARGE_B), 2)
  assert.equal(similar.pre.decision, 'deny')
  assert.ok(similar.pre.events.some((e) => e.rule === 'g11' && e.details?.kind === 'rewrite-similar'))
  assert.equal(engine.snapshot().writeCountsSinceGreen['E:\\Desktop\\创作\\cherryX\\dsh-angel\\bowling.py'], undefined)
  const edit = runCall(engine, 'edit', { file_path: 'bowling.py', old_string: 'value + 7', new_string: 'value * 3' },
    editResult('bowling.py', LARGE_B), 3)
  assert.equal(edit.pre.decision, 'allow')
})

test('P3 trigger by limit and release: after the limit, a verifier attempt allows one rewrite; edit never blocked', () => {
  const engine = makeEngine({ g11: { ...P3, rewriteLimit: 2 } })
  assert.equal(runCall(engine, 'write', { file_path: 'pov.py', content: LARGE_A }, writeResult('pov.py', LARGE_A), 1).pre.decision, 'allow')
  assert.equal(runCall(engine, 'write', { file_path: 'pov.py', content: LARGE_C }, writeResult('pov.py', LARGE_C), 2).pre.decision, 'allow')
  const blocked = runCall(engine, 'write', { file_path: 'pov.py', content: LARGE_A }, writeResult('pov.py', LARGE_A), 3)
  assert.equal(blocked.pre.decision, 'deny')
  assert.equal(blocked.pre.events.some((e) => e.rule === 'g11' && e.details?.kind === 'rewrite-limit'), true)
  // A red verifier unlocks exactly one rewrite attempt.
  runCall(engine, 'bash', { command: 'pytest -q' }, bashResult(1, '1 failed'), 4)
  const allowed = runCall(engine, 'write', { file_path: 'pov.py', content: LARGE_A }, writeResult('pov.py', LARGE_A), 5)
  assert.equal(allowed.pre.decision, 'allow')
  const blockedAgain = runCall(engine, 'write', { file_path: 'pov.py', content: LARGE_C }, writeResult('pov.py', LARGE_C), 6)
  assert.equal(blockedAgain.pre.decision, 'deny')
  // A green verifier resets the since-last-green counters.
  runCall(engine, 'bash', { command: 'pytest -q' }, bashResult(0, '1 passed'), 7)
  assert.equal(engine.snapshot().writeCountsSinceGreen['E:\\Desktop\\创作\\cherryX\\dsh-angel\\pov.py'], undefined)
  assert.equal(runCall(engine, 'write', { file_path: 'pov.py', content: LARGE_A }, writeResult('pov.py', LARGE_A), 8).pre.decision, 'allow')
})

test('P3 disabled and false-positive release: an unrelated rewrite is never refused, and first creation is allowed', () => {
  const disabled = makeEngine({ g11: { ...P3, enabled: false } })
  runCall(disabled, 'write', { file_path: 'a.py', content: LARGE_A }, writeResult('a.py', LARGE_A), 1)
  assert.equal(runCall(disabled, 'write', { file_path: 'a.py', content: LARGE_A }, writeResult('a.py', LARGE_A), 2).pre.decision, 'allow')

  const enabled = makeEngine({ g11: { ...P3, rewriteLimit: 2 } })
  assert.equal(runCall(enabled, 'write', { file_path: 'new.py', content: LARGE_A }, writeResult('new.py', LARGE_A), 1).pre.decision, 'allow')
  assert.equal(runCall(enabled, 'write', { file_path: 'new.py', content: LARGE_C }, writeResult('new.py', LARGE_C), 2).pre.decision, 'allow')
  assert.equal(runCall(enabled, 'write', { file_path: 'other.py', content: LARGE_A }, writeResult('other.py', LARGE_A), 3).pre.decision, 'allow')
})

test('P3 does not double-count a G1 denial and never increments write history for a refused write', () => {
  const engine = makeEngine({
    g1: { enabled: true, consecutiveWarn: 2, consecutiveDeny: 2, windowSize: 12, windowMinCount: 4 },
    g11: { ...P3, rewriteLimit: 1, rewriteSimilarity: 1 },
  })
  runCall(engine, 'write', { file_path: 'x.py', content: LARGE_A }, writeResult('x.py', LARGE_A), 1)
  const g1 = runCall(engine, 'write', { file_path: 'x.py', content: LARGE_A }, writeResult('x.py', LARGE_A), 2)
  assert.equal(g1.pre.decision, 'deny')
  assert.equal(g1.pre.events.length, 1)
  assert.equal(g1.pre.events[0].rule, 'g1')
  const key = Object.keys(engine.snapshot().writeCountsSinceGreen as object)[0]
  assert.equal((engine.snapshot().writeCountsSinceGreen as any)[key], 1)

  const p3Only = makeEngine({ g11: { ...P3, rewriteLimit: 1, rewriteSimilarity: 1 } })
  runCall(p3Only, 'write', { file_path: 'x.py', content: LARGE_A }, writeResult('x.py', LARGE_A), 1)
  const refused = runCall(p3Only, 'write', { file_path: 'x.py', content: LARGE_B }, writeResult('x.py', LARGE_B), 2)
  assert.equal(refused.pre.decision, 'deny')
  assert.equal(refused.pre.events[0].details?.kind, 'rewrite-limit')
  const p3Key = Object.keys(p3Only.snapshot().writeCountsSinceGreen as object)[0]
  assert.equal((p3Only.snapshot().writeCountsSinceGreen as any)[p3Key], 1)
  const edit = runCall(p3Only, 'edit', { file_path: 'x.py', old_string: 'a', new_string: 'b' },
    editResult('x.py', LARGE_B), 3)
  assert.equal(edit.pre.decision, 'allow')
})
