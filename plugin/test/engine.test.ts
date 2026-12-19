// Ported from cherryX devtools/dsh-guard/test/engine.test.mjs (prompt C session);
// converted to vitest for dsh-angel (prompt D session).
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { GuardEngine } from '../src/engine.js'
import { resolveConfig } from '../src/config.js'
import { SAME_BATCH_TEXT, THRASH_TEXT, UNTESTED_TEXT, NO_EDIT_TEXT, RED_TEXT, HYA_FINAL_DISCIPLINE } from '../src/messages.js'

function makeEngine(overrides = {}) {
  const engine = new GuardEngine(resolveConfig(overrides))
  engine.setStep(1, 1)
  return engine
}

function bashResult(exitCode, text) {
  return {
    isError: false,
    text,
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

function editResult(path, after) {
  return {
    isError: false,
    text: `The file ${path} has been updated successfully.`,
    value: { path, before: '', after },
  }
}

let callCounter = 0
function runCall(engine, tool, args, result, stepOverride) {
  callCounter += 1
  if (stepOverride !== undefined) engine.setStep(1, stepOverride)
  const pre = engine.preExecute({ callId: `c${callCounter}`, tool, arguments: args })
  if (pre.decision === 'deny') {
    const res = engine.onResult(pre.meta, {
      isError: true,
      text: `Error: ${pre.reason}`,
      errorMessage: pre.reason,
    }, { denied: true, executable: false })
    return { pre, res }
  }
  const res = engine.onResult(pre.meta, result, { denied: false, executable: true })
  return { pre, res }
}

test('G1: consecutive identical call warns on 2nd and denies from 3rd with full SAME_BATCH page', () => {
  const engine = makeEngine()
  const args = { command: 'python -c "print(1)"' }
  const r1 = runCall(engine, 'bash', args, bashResult(0, '1'))
  assert.equal(r1.pre.decision, 'allow')
  assert.equal(r1.res.notices.filter((n) => n.rule === 'g1').length, 0)

  const r2 = runCall(engine, 'bash', args, bashResult(0, '1'))
  assert.equal(r2.pre.decision, 'allow')
  const notice = r2.res.notices.find((n) => n.rule === 'g1')
  assert.ok(notice, 'second identical call must inject a notice')
  assert.equal(notice.count, 2)
  assert.match(notice.text, /twice in a row/)

  const r3 = runCall(engine, 'bash', args, bashResult(0, '1'))
  assert.equal(r3.pre.decision, 'deny')
  assert.equal(r3.pre.reason, `${SAME_BATCH_TEXT}\n\nThis exact call has now been issued 3 times in a row with identical arguments. It was refused and did not run.`)
  assert.equal(r3.pre.events[0].rule, 'g1')
  assert.equal(r3.pre.events[0].action, 'deny')
  assert.equal(r3.pre.events[0].count, 3)

  const r4 = runCall(engine, 'bash', args, bashResult(0, '1'))
  assert.equal(r4.pre.decision, 'deny')
  assert.equal(r4.pre.events[0].count, 4)
})

test('G1: sliding window denies the 4th identical signature within 12 calls when results are unchanged', () => {
  const engine = makeEngine()
  const a = { command: 'probe A' }
  const b = { command: 'probe B' }
  const resultA = bashResult(0, 'A')
  const resultB = bashResult(0, 'B')
  for (let round = 0; round < 3; round += 1) {
    assert.equal(runCall(engine, 'bash', a, resultA).pre.decision, 'allow')
    assert.equal(runCall(engine, 'bash', b, resultB).pre.decision, 'allow')
  }
  const r4 = runCall(engine, 'bash', a, resultA)
  assert.equal(r4.pre.decision, 'deny')
  assert.equal(r4.pre.events[0].details.kind, 'window')
  assert.equal(r4.pre.events[0].count, 4)
  assert.match(r4.pre.reason, /already ran 3 times in the last 12 calls/)

  const varying = makeEngine()
  for (let i = 0; i < 3; i += 1) {
    runCall(varying, 'bash', a, bashResult(0, `A changed ${i}`))
    runCall(varying, 'bash', b, bashResult(0, 'B'))
  }
  const allowed = runCall(varying, 'bash', a, bashResult(0, 'A changed final'))
  assert.equal(allowed.pre.decision, 'allow')
})

test('G1: different results prevent the sliding-window denial', () => {
  const engine = makeEngine()
  const a = { command: 'probe A' }
  const b = { command: 'probe B' }
  for (let round = 0; round < 3; round += 1) {
    runCall(engine, 'bash', a, bashResult(0, `A result ${round}`))
    runCall(engine, 'bash', b, bashResult(0, 'B'))
  }
  const r4 = runCall(engine, 'bash', a, bashResult(0, 'A result new'))
  assert.equal(r4.pre.decision, 'allow')
})

test('G2: alternating A/B edits detect a period-2 cycle and attach the hya copying discipline + UNTESTED', () => {
  const engine = makeEngine({ g6: { enabled: false } })
  const editA = { file_path: 'bowling.js', old_string: 'a', new_string: 'b' }
  const editB = { file_path: 'bowling.js', old_string: 'b', new_string: 'a' }
  const results = []
  for (let i = 0; i < 6; i += 1) {
    const args = i % 2 === 0 ? editA : editB
    results.push(runCall(engine, 'edit', args, editResult('bowling.js', i % 2 === 0 ? 'b' : 'a'), i + 1))
  }
  assert.equal(results[4].res.notices.filter((n) => n.rule === 'g2').length, 0)
  const cycle = results[5].res.notices.filter((n) => n.rule === 'g2')
  assert.equal(cycle.length, 2)
  assert.equal(cycle[0].details.kind, 'cycle')
  assert.equal(cycle[0].details.period, 2)
  assert.match(cycle[0].text, /period-2 pattern repeated 3 times/)
  assert.ok(cycle[0].text.includes(HYA_FINAL_DISCIPLINE))
  assert.equal(cycle[1].details.kind, 'cycle-untested')
  assert.equal(cycle[1].text, UNTESTED_TEXT)

  // Reshow is throttled (default every 4 observations).
  const seventh = runCall(engine, 'edit', editA, editResult('bowling.js', 'b'), 7)
  assert.equal(seventh.res.notices.filter((n) => n.rule === 'g2').length, 0)
  const eighth = runCall(engine, 'edit', editB, editResult('bowling.js', 'a'), 8)
  assert.equal(eighth.res.notices.filter((n) => n.rule === 'g2').length, 0)
  const ninth = runCall(engine, 'edit', editA, editResult('bowling.js', 'b'), 9)
  assert.equal(ninth.res.notices.filter((n) => n.rule === 'g2').length, 0)
  const tenth = runCall(engine, 'edit', editB, editResult('bowling.js', 'a'), 10)
  assert.ok(tenth.res.notices.some((n) => n.rule === 'g2'), 'cycle advice should be re-shown after reshow observations')
})

test('G2: period-3 cycles are detected', () => {
  const engine = makeEngine({ g2: { periods: [2, 3] }, g6: { enabled: false }, g1: { enabled: false } })
  const calls = [
    [{ file_path: 'f', old_string: 'a', new_string: 'b' }, editResult('f', 'b')],
    [{ file_path: 'f', old_string: 'b', new_string: 'c' }, editResult('f', 'c')],
    [{ file_path: 'f', old_string: 'c', new_string: 'a' }, editResult('f', 'a')],
  ]
  let last
  for (let i = 0; i < 9; i += 1) {
    const [args, res] = calls[i % 3]
    last = runCall(engine, 'edit', args, res, i + 1)
  }
  const cycle = last.res.notices.find((n) => n.rule === 'g2' && n.details.kind === 'cycle')
  assert.ok(cycle)
  assert.equal(cycle.details.period, 3)
})

test('G2: cycle containing a verification call does not add the UNTESTED page', () => {
  const engine = makeEngine({ g2: { periods: [2, 3], repeats: 3 }, g1: { enabled: false }, g3: { enabled: false } })
  const editA = { file_path: 'f', old_string: 'a', new_string: 'b' }
  const editB = { file_path: 'f', old_string: 'b', new_string: 'a' }
  // Alternate one edit with a verification command: period 2 repeated 3 times, with verification.
  let last
  for (let i = 0; i < 6; i += 1) {
    if (i % 2 === 0) {
      last = runCall(engine, 'edit', editA, editResult('f', 'b'), i + 1)
    } else {
      last = runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(1, '1 failed, 1 passed'), i + 1)
    }
  }
  const g2 = last.res.notices.filter((n) => n.rule === 'g2')
  assert.ok(g2.some((n) => n.details.kind === 'cycle'))
  assert.ok(!g2.some((n) => n.details.kind === 'cycle-untested'))
})

test('G3: unproductive streak warns at 6, escalates at 12 and includes the last verifier result', () => {
  const engine = makeEngine({ g1: { enabled: false }, g2: { enabled: false }, g6: { enabled: false } })
  let sixth
  let twelfth
  for (let i = 1; i <= 12; i += 1) {
    const r = runCall(engine, 'read', { file_path: `file${i}.txt` }, { isError: false, text: `contents ${i}`, value: { path: `file${i}.txt` } }, i)
    if (i === 6) sixth = r
    if (i === 12) twelfth = r
  }
  const warn = sixth.res.notices.find((n) => n.rule === 'g3')
  assert.ok(warn)
  assert.equal(warn.details.kind, 'warn')
  assert.equal(warn.count, 6)
  assert.match(warn.text, /last verifier result was: not run yet/)
  const strong = twelfth.res.notices.find((n) => n.rule === 'g3')
  assert.ok(strong)
  assert.equal(strong.details.kind, 'strong')
  assert.equal(strong.count, 12)
})

test('G3: productive calls reset the unproductive streak (file change, first verifier run, new failure, state change)', () => {
  const engine = makeEngine({ g1: { enabled: false }, g2: { enabled: false }, g6: { enabled: false } })
  for (let i = 1; i <= 5; i += 1) {
    runCall(engine, 'read', { file_path: `r${i}` }, { isError: false, text: `r${i}`, value: {} }, i)
  }
  runCall(engine, 'edit', { file_path: 'x.py', old_string: 'a', new_string: 'b' }, editResult('x.py', 'b'), 6)
  assert.equal(engine.snapshot().unproductiveStreak, 0)

  // First verifier run after an edit counts as progress.
  runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(1, 'FAILED test_a\n1 failed'), 7)
  assert.equal(engine.snapshot().unproductiveStreak, 0)

  // Same command, same failure set, no intervening edit: no progress.
  runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(1, 'FAILED test_a\n1 failed'), 8)
  assert.equal(engine.snapshot().unproductiveStreak, 1)

  // A new failing test counts as progress.
  runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(1, 'FAILED test_a\nFAILED test_b\n2 failed'), 9)
  assert.equal(engine.snapshot().unproductiveStreak, 0)

  // First successful state-changing command counts as progress.
  runCall(engine, 'bash', { command: 'pip install foo' }, bashResult(0, 'Successfully installed'), 10)
  assert.equal(engine.snapshot().unproductiveStreak, 0)
  runCall(engine, 'bash', { command: 'pip install foo' }, bashResult(0, 'Successfully installed'), 11)
  assert.equal(engine.snapshot().unproductiveStreak, 1)
})

test('G3: step limit concludes the turn with a stalled fact delivered through turn-stopping (G4)', () => {
  const engine = makeEngine({
    g3: { warnAfter: 2, strongAfter: 4, stepLimit: 5 },
    g1: { enabled: false },
    g2: { enabled: false },
    g6: { enabled: false },
  })
  let fifth
  for (let i = 1; i <= 5; i += 1) {
    fifth = runCall(engine, 'read', { file_path: `f${i}` }, { isError: false, text: `v${i}`, value: {} }, i)
  }
  assert.equal(fifth.res.conclude, true)
  assert.equal(fifth.res.concludeReason, 'stalled')
  assert.ok(fifth.res.events.some((e) => e.rule === 'g3' && e.action === 'conclude'))
  assert.equal(fifth.res.notices.length, 0)

  const stop = engine.onTurnStopping(1)
  assert.ok(stop.steerText)
  assert.ok(stop.facts.includes('stalled'))
  assert.match(stop.steerText, /UNPRODUCTIVE LIMIT REACHED/)
  assert.equal(engine.onTurnStopping(1).steerText, undefined, 'stop checkpoint fires once per turn')
})

test('G3: the step limit is also a hard turn step cap even when calls are productive', () => {
  const engine = makeEngine({
    g3: { warnAfter: 20, strongAfter: 25, stepLimit: 4 },
    g1: { enabled: false },
    g2: { enabled: false },
    g6: { enabled: false },
  })
  let fourth
  for (let i = 1; i <= 4; i += 1) {
    fourth = runCall(engine, 'write', { file_path: 'a.py', content: `v${i}` }, {
      isError: false,
      text: 'Updated',
      value: { path: 'a.py', before: '', after: `v${i}` },
    }, i)
  }
  assert.equal(engine.snapshot().unproductiveStreak, 0, 'each write changes the file fingerprint')
  assert.equal(fourth.res.conclude, true)
  assert.equal(fourth.res.concludeReason, 'stalled')
  const event = fourth.res.events.find((e) => e.rule === 'g3' && e.action === 'conclude')
  assert.ok(event)
  assert.equal(event.details.kind, 'stalled-limit')
  assert.equal(event.details.step, 4)
})

test('G3: a denied call at the step limit ends the turn via agent/pre-step reject', () => {
  const engine = makeEngine({
    g3: { warnAfter: 20, strongAfter: 25, stepLimit: 5 },
    g1: { consecutiveWarn: 2, consecutiveDeny: 3, windowMinCount: 99 },
    g2: { enabled: false },
    g6: { enabled: false },
  })
  for (let i = 1; i <= 2; i += 1) {
    runCall(engine, 'read', { file_path: `f${i}` }, { isError: false, text: `v${i}`, value: {} }, i)
  }
  const args = { command: 'echo again' }
  runCall(engine, 'bash', args, bashResult(0, 'again'), 3)
  runCall(engine, 'bash', args, bashResult(0, 'again'), 4)
  const denied = runCall(engine, 'bash', args, bashResult(0, 'again'), 5)
  assert.equal(denied.pre.decision, 'deny')
  assert.equal(denied.res.conclude, false)
  assert.equal(denied.res.notices.filter((n) => n.rule === 'g3' && n.details.kind === 'stalled').length, 1)
  const reject = engine.preStepReject()
  assert.ok(reject)
  assert.equal(reject.rule, 'g3')
  assert.equal(reject.action, 'conclude')
  assert.equal(reject.details.kind, 'stalled-reject')
  assert.equal(engine.preStepReject(), null, 'reject fires once')
})

test('G2: volatile heap addresses in results are normalized so cycles still detect', () => {
  const engine = makeEngine({ g1: { enabled: false }, g3: { enabled: false }, g6: { enabled: false } })
  let last
  for (let i = 0; i < 6; i += 1) {
    if (i % 2 === 0) {
      last = runCall(engine, 'bash', { command: 'probe a' }, bashResult(0, `<pov.Tree object at 0x00000127830D73${10 + i}>`), i + 1)
    } else {
      last = runCall(engine, 'bash', { command: 'probe b' }, bashResult(0, 'stable output'), i + 1)
    }
  }
  const cycle = last.res.notices.find((n) => n.rule === 'g2' && n.details.kind === 'cycle')
  assert.ok(cycle)
  assert.equal(cycle.details.period, 2)
})

test('G1: volatile heap addresses do not defeat the repeated-result window check', () => {
  const engine = makeEngine({ g2: { enabled: false }, g3: { enabled: false }, g6: { enabled: false } })
  const args = { command: 'probe only' }
  const other = { command: 'probe other' }
  for (let i = 0; i < 3; i += 1) {
    const r = runCall(engine, 'bash', args, bashResult(0, `<Tree at 0x00000127830D73${10 + i}>`))
    assert.equal(r.pre.decision, 'allow')
    runCall(engine, 'bash', other, bashResult(0, 'other'))
  }
  const fourth = runCall(engine, 'bash', args, bashResult(0, '<Tree at 0x00000127830D73ff>'))
  assert.equal(fourth.pre.decision, 'deny')
  assert.equal(fourth.pre.events[0].details.kind, 'window')
})

test('G4: stop checkpoint steers once for untested edit, failed test, no edit, and loop', () => {
  const engine = makeEngine({ g6: { enabled: false } })
  runCall(engine, 'edit', { file_path: 'a.py', old_string: 'x', new_string: 'y' }, editResult('a.py', 'y'), 1)
  const stop1 = engine.onTurnStopping(1)
  assert.ok(stop1.steerText.includes(UNTESTED_TEXT))
  assert.ok(stop1.facts.includes('edited-untested'))
  assert.equal(stop1.event.rule, 'g4')
  assert.equal(stop1.event.action, 'steer')
  assert.equal(engine.onTurnStopping(1).steerText, undefined)

  // New turn: no edit yet -> no-edit fact.
  engine.setStep(2, 1)
  const stop2 = engine.onTurnStopping(2)
  assert.ok(stop2.steerText.includes(NO_EDIT_TEXT))
  assert.ok(stop2.facts.includes('no-edit'))

  // Failed test fact in a fresh turn.
  engine.setStep(3, 1)
  runCall(engine, 'edit', { file_path: 'b.py', old_string: 'x', new_string: 'y' }, editResult('b.py', 'y'), 1)
  runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(1, 'FAILED test_x\n1 failed, 3 passed'), 2)
  const stop3 = engine.onTurnStopping(3)
  assert.ok(stop3.steerText.includes(RED_TEXT))
  assert.ok(stop3.facts.includes('last-test-failed'))
})

test('G4: a green conclusion suppresses the stop checkpoint', () => {
  const engine = makeEngine({ g6: { enabled: false } })
  runCall(engine, 'edit', { file_path: 'a.py', old_string: 'x', new_string: 'y' }, editResult('a.py', 'y'), 1)
  runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(1, 'FAILED test_x\n1 failed'), 2)
  const green = runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(0, '4 passed'), 3)
  assert.equal(green.res.conclude, true)
  assert.equal(green.res.concludeReason, 'green')
  assert.equal(engine.onTurnStopping(1).steerText, undefined)
})

test('G5: green only concludes after the same verification command failed, and non-0/1 exit codes are broken checks', () => {
  const engine = makeEngine({ g6: { enabled: false }, g3: { enabled: false }, g1: { enabled: false } })

  // First green run (never failed): no conclude.
  const firstGreen = runCall(engine, 'bash', { command: 'go test ./...' }, bashResult(0, 'ok example 0.1s'), 1)
  assert.equal(firstGreen.res.conclude, false)

  // Failure exit 1.
  const fail = runCall(engine, 'bash', { command: 'go test ./...' }, bashResult(1, '--- FAIL: TestA (0.00s)\nFAIL'), 2)
  assert.equal(fail.res.conclude, false)
  assert.equal(engine.snapshot().lastVerificationOutcome, 'failed')

  // Exit code 2: broken check; logged, does not turn green, does not change last outcome.
  const broken = runCall(engine, 'bash', { command: 'go test ./...' }, bashResult(2, 'build failed'), 3)
  assert.equal(broken.res.conclude, false)
  const brokenEvent = broken.res.events.find((e) => e.rule === 'g5' && e.action === 'check-broken')
  assert.ok(brokenEvent)
  assert.equal(brokenEvent.details.exitCode, 2)
  assert.equal(engine.snapshot().lastVerificationOutcome, 'failed')

  // Exit code 0 after failure: conclude.
  const green = runCall(engine, 'bash', { command: 'go test ./...' }, bashResult(0, 'ok example 0.1s'), 4)
  assert.equal(green.res.conclude, true)
  assert.equal(green.res.concludeReason, 'green')
  assert.ok(green.res.events.some((e) => e.rule === 'g5' && e.action === 'conclude'))
})

test('G5: piped test output with failures is treated as failed even when the pipeline exit code is 0', () => {
  const engine = makeEngine({ g6: { enabled: false }, g3: { enabled: false }, g1: { enabled: false } })
  const cmd = { command: 'npm test 2>&1 | tail -15' }
  const failed = runCall(engine, 'bash', cmd, bashResult(0, 'Tests: 1 failed, 26 passed'), 1)
  assert.equal(failed.res.conclude, false)
  assert.equal(engine.snapshot().lastVerificationOutcome, 'failed')
  const passed = runCall(engine, 'bash', cmd, bashResult(0, 'Tests: 27 passed, 27 total'), 2)
  assert.equal(passed.res.conclude, true)
})

test('G6: THRASH fires on the third identical edit signature', () => {
  const engine = makeEngine({ g1: { enabled: false }, g2: { enabled: false }, g3: { enabled: false } })
  const args = { file_path: 'a.py', old_string: 'old', new_string: 'new' }
  runCall(engine, 'edit', args, editResult('a.py', 'new'), 1)
  runCall(engine, 'edit', args, editResult('a.py', 'new'), 2)
  const third = runCall(engine, 'edit', args, editResult('a.py', 'new'), 3)
  const thrash = third.res.notices.find((n) => n.rule === 'g6' && n.details.kind === 'thrash')
  assert.ok(thrash)
  assert.equal(thrash.count, 3)
  assert.equal(thrash.text, THRASH_TEXT)
})

test('G6: three non-verification calls after an edit inject UNTESTED; a verification call resets it', () => {
  const engine = makeEngine({ g1: { enabled: false }, g2: { enabled: false }, g3: { enabled: false } })
  runCall(engine, 'edit', { file_path: 'a.py', old_string: 'old', new_string: 'new' }, editResult('a.py', 'new'), 1)
  runCall(engine, 'read', { file_path: 'one' }, { isError: false, text: '1', value: {} }, 2)
  runCall(engine, 'read', { file_path: 'two' }, { isError: false, text: '2', value: {} }, 3)
  assert.equal(engine.snapshot().nonVerificationSinceEdit, 2)
  runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(1, '1 failed'), 4)
  assert.equal(engine.snapshot().nonVerificationSinceEdit, 0)

  runCall(engine, 'edit', { file_path: 'a.py', old_string: 'new', new_string: 'newer' }, editResult('a.py', 'newer'), 5)
  runCall(engine, 'read', { file_path: 'three' }, { isError: false, text: '3', value: {} }, 6)
  runCall(engine, 'read', { file_path: 'four' }, { isError: false, text: '4', value: {} }, 7)
  const third = runCall(engine, 'read', { file_path: 'five' }, { isError: false, text: '5', value: {} }, 8)
  const untested = third.res.notices.find((n) => n.rule === 'g6' && n.details.kind === 'untested')
  assert.ok(untested)
  assert.equal(untested.count, 3)
  assert.equal(untested.text, UNTESTED_TEXT)
})

test('Every rule can be disabled independently', () => {
  // G1 off: three identical calls allowed, no g1 notice.
  const g1off = makeEngine({ g1: { enabled: false } })
  for (let i = 0; i < 3; i += 1) {
    const r = runCall(g1off, 'bash', { command: 'echo x' }, bashResult(0, 'x'))
    assert.equal(r.pre.decision, 'allow')
    assert.equal(r.res.notices.filter((n) => n.rule === 'g1').length, 0)
  }

  // G2 off: no cycle notice even with perfect alternating edits.
  const g2off = makeEngine({ g1: { enabled: false }, g2: { enabled: false }, g6: { enabled: false } })
  for (let i = 0; i < 8; i += 1) {
    const r = runCall(g2off, 'edit', i % 2 === 0
      ? { file_path: 'f', old_string: 'a', new_string: 'b' }
      : { file_path: 'f', old_string: 'b', new_string: 'a' }, editResult('f', i % 2 === 0 ? 'b' : 'a'))
    assert.equal(r.res.notices.filter((n) => n.rule === 'g2').length, 0)
  }

  // G3 off: 20 unproductive reads produce no g3 notice and no conclude.
  const g3off = makeEngine({ g1: { enabled: false }, g2: { enabled: false }, g3: { enabled: false }, g6: { enabled: false } })
  for (let i = 0; i < 20; i += 1) {
    const r = runCall(g3off, 'read', { file_path: `p${i}` }, { isError: false, text: `${i}`, value: {} })
    assert.equal(r.res.notices.filter((n) => n.rule === 'g3').length, 0)
    assert.equal(r.res.conclude, false)
  }

  // G4 off: stop checkpoint never steers.
  const g4off = makeEngine({ g4: { enabled: false }, g6: { enabled: false } })
  runCall(g4off, 'edit', { file_path: 'a', old_string: 'x', new_string: 'y' }, editResult('a', 'y'))
  assert.equal(g4off.onTurnStopping(1).steerText, undefined)

  // G5 off: failing then passing verification does not conclude.
  const g5off = makeEngine({ g5: { enabled: false }, g6: { enabled: false }, g3: { enabled: false } })
  runCall(g5off, 'bash', { command: 'cargo test' }, bashResult(1, 'test result: FAILED'), 1)
  const green = runCall(g5off, 'bash', { command: 'cargo test' }, bashResult(0, 'test result: ok'), 2)
  assert.equal(green.res.conclude, false)

  // G6 off: same edit 3 times and 3 post-edit reads produce no g6 notice.
  const g6off = makeEngine({ g6: { enabled: false }, g1: { enabled: false }, g2: { enabled: false }, g3: { enabled: false } })
  const args = { file_path: 'a', old_string: 'x', new_string: 'y' }
  for (let i = 0; i < 3; i += 1) {
    const r = runCall(g6off, 'edit', args, editResult('a', 'y'))
    assert.equal(r.res.notices.filter((n) => n.rule === 'g6').length, 0)
  }
  for (let i = 0; i < 4; i += 1) {
    const r = runCall(g6off, 'read', { file_path: `q${i}` }, { isError: false, text: 'q', value: {} })
    assert.equal(r.res.notices.filter((n) => n.rule === 'g6').length, 0)
  }
})

test('Custom thresholds are honored (G1 consecutiveWarn/Deny)', () => {
  const engine = makeEngine({ g1: { consecutiveWarn: 3, consecutiveDeny: 5, windowMinCount: 99 }, g6: { enabled: false }, g2: { enabled: false } })
  const args = { command: 'echo custom' }
  const c1 = runCall(engine, 'bash', args, bashResult(0, 'custom'))
  assert.equal(c1.res.notices.filter((n) => n.rule === 'g1').length, 0)
  const c2 = runCall(engine, 'bash', args, bashResult(0, 'custom'))
  assert.equal(c2.res.notices.filter((n) => n.rule === 'g1').length, 0)
  const c3 = runCall(engine, 'bash', args, bashResult(0, 'custom'))
  assert.ok(c3.res.notices.some((n) => n.rule === 'g1' && n.count === 3))
  const c4 = runCall(engine, 'bash', args, bashResult(0, 'custom'))
  assert.equal(c4.pre.decision, 'allow')
  const c5 = runCall(engine, 'bash', args, bashResult(0, 'custom'))
  assert.equal(c5.pre.decision, 'deny')
  assert.equal(c5.pre.events[0].count, 5)
})
