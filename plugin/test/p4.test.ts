// P4: graceful halt steer vs. hard reject, terminal `turn_end` blocked reason,
// and extra G5 exit-status masking forms (newline/background commands).

import { test } from 'vitest'
import assert from 'node:assert/strict'
import { GuardEngine, verificationStatusMasked } from '../src/engine.js'
import { Accounting } from '../../adapter/src/accounting.js'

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

function call(engine: GuardEngine, tool: string, args: unknown, result: any, step: number, n: number) {
  engine.setStep(1, step)
  const pre = engine.preExecute({ callId: `p4-${n}`, tool, arguments: args })
  if (pre.decision === 'deny') {
    engine.onResult(pre.meta, { isError: true, text: 'Error: refused', value: {} }, { denied: true, executable: false })
    return pre
  }
  engine.onResult(pre.meta, result, { denied: false, executable: true })
  return pre
}

test('P4 G1 halt: first pending halt is a graceful steer message, an ignored second repeat becomes a hard reject', () => {
  const engine = makeEngine({
    g1: { enabled: true, consecutiveWarn: 2, consecutiveDeny: 2, windowSize: 99, windowMinCount: 99, haltTurnOnDeny: true },
  })
  call(engine, 'bash', { command: 'echo loop' }, bashResult(0, 'loop'), 1, 1)
  call(engine, 'bash', { command: 'echo loop' }, bashResult(0, 'loop'), 2, 2)
  const soft = engine.preStepStop()
  assert.ok(soft)
  assert.equal(soft?.hard, undefined)
  assert.equal(soft?.event.rule, 'g1')
  assert.equal(soft?.event.details?.stopMode, 'steer')
  assert.match(soft?.text ?? '', /STOP NOW/)
  assert.match(soft?.text ?? '', /Do not call any more tools/)

  const ignored = call(engine, 'bash', { command: 'echo loop' }, bashResult(0, 'loop'), 3, 3)
  assert.equal(ignored.decision, 'deny')
  const hard = engine.preStepStop()
  assert.equal(hard?.hard, true)
  assert.equal(hard?.text, undefined)
  assert.equal(hard?.event.details?.stopMode, 'reject')
})

test('P4 G3 stalled-denial halt uses the same graceful steer first and hard reject second', () => {
  const engine = makeEngine({
    g1: { enabled: true, consecutiveWarn: 2, consecutiveDeny: 1, windowSize: 99, windowMinCount: 99, haltTurnOnDeny: false },
    g3: { enabled: true, stepLimit: 1, warnAfter: 99, strongAfter: 99 },
  })
  call(engine, 'bash', { command: 'echo loop' }, bashResult(0, 'loop'), 1, 1)
  const soft = engine.preStepStop()
  assert.ok(soft)
  assert.equal(soft?.event.rule, 'g3')
  assert.equal(soft?.event.details?.kind, 'stalled-reject')
  assert.match(soft?.text ?? '', /STOP NOW/)
  assert.equal(engine.preStepStop(), null, 'soft halt fires once')

  call(engine, 'bash', { command: 'echo loop' }, bashResult(0, 'loop'), 2, 2)
  const hard = engine.preStepStop()
  assert.equal(hard?.hard, true)
})

test('P4 soft halt state resets for the next user turn', () => {
  const engine = makeEngine({
    g1: { enabled: true, consecutiveWarn: 2, consecutiveDeny: 2, windowSize: 99, windowMinCount: 99, haltTurnOnDeny: true },
  })
  call(engine, 'bash', { command: 'echo loop' }, bashResult(0, 'loop'), 1, 1)
  call(engine, 'bash', { command: 'echo loop' }, bashResult(0, 'loop'), 2, 2)
  assert.equal(engine.preStepStop()?.hard, undefined)
  engine.setStep(2, 1)
  call(engine, 'bash', { command: 'echo loop' }, bashResult(0, 'loop'), 2, 3)
  call(engine, 'bash', { command: 'echo loop' }, bashResult(0, 'loop'), 3, 4)
  assert.equal(engine.preStepStop()?.hard, undefined)
})

test('P4 after a graceful halt the stop-checkpoint must not reopen the turn with G4/G7/G8/G12 steers', () => {
  const engine = makeEngine({
    g1: { enabled: true, consecutiveWarn: 2, consecutiveDeny: 2, windowSize: 99, windowMinCount: 99, haltTurnOnDeny: true },
    g4: { enabled: true, checkLooping: true, checkEditedUntested: true, checkNoEdit: true, checkLastTestFailed: true },
    g7: { enabled: true, minVariedInputs: 2 },
    g8: { enabled: true, maxSteersPerTurn: 3 },
    g12: { enabled: true, maxSteersPerTurn: 2 },
  })
  call(engine, 'bash', { command: 'echo loop' }, bashResult(0, 'loop'), 1, 1)
  call(engine, 'bash', { command: 'echo loop' }, bashResult(0, 'loop'), 2, 2)
  assert.ok(engine.preStepStop()?.text)
  const stop = engine.onTurnStopping(1)
  assert.equal(stop.steerText, undefined)
  assert.deepEqual(stop.events, [])
  assert.deepEqual(stop.facts, [])
})

test('P4 accounting records the terminal turn_end reason so blocked is distinguishable from a real error', () => {
  const acc = new Accounting()
  acc.observe({ type: 'status', phase: 'step_end', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } })
  acc.observe({ type: 'status', phase: 'turn_end', turn: 1, reason: { kind: 'blocked' } })
  assert.equal(acc.snapshot().turnEndKind, 'blocked')
  acc.observe({ type: 'status', phase: 'turn_end', turn: 2, reason: { kind: 'completed' } })
  assert.equal(acc.snapshot().turnEndKind, 'completed')
})

test('P4 G5 masking: trailing newline commands and background jobs mask the verifier exit; a trailing && cleanup is safe', () => {
  assert.equal(verificationStatusMasked('python -m pytest -q\nrm -f ./diff.test.js'), true)
  assert.equal(verificationStatusMasked('python -m pytest -q\n# note\n'), false)
  assert.equal(verificationStatusMasked('python -m pytest -q & wait'), true)
  assert.equal(verificationStatusMasked('python -m pytest -q 2>&1'), false)
  assert.equal(verificationStatusMasked('python -m pytest -q && rm -f ./diff.test.js'), false)
  assert.equal(verificationStatusMasked('cd app && python -m pytest -q'), false)
})
