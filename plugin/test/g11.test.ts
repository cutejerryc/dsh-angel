// G11 tests (community-harness follow-up): probe-spiral budget, per-file edit
// thrash, RED_STREAK, FINAL_MILE, verification-command normalization and
// repeated-error G1 handling. Synthetic call sequences only; no network.

import { test } from 'vitest'
import assert from 'node:assert/strict'
import {
  GuardEngine,
  normalizeVerificationCommand,
  verificationFamily,
  looksMutatingShell,
  looksLikeEmptyTestRun,
  hasDisplayFilter,
} from '../src/engine.js'

function makeEngine(overrides: Record<string, unknown> = {}): GuardEngine {
  const engine = new GuardEngine({ ...overrides } as any)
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
  return {
    isError: false,
    text: `The file ${path} has been updated successfully.`,
    value: { path, before: '', after },
  }
}

let callCounter = 0
function runCall(engine: GuardEngine, tool: string, args: unknown, result: any, stepOverride?: number) {
  callCounter += 1
  if (stepOverride !== undefined) engine.setStep(1, stepOverride)
  const pre = engine.preExecute({ callId: `g11-${callCounter}`, tool, arguments: args })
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

const QUIET = {
  g1: { enabled: false },
  g2: { enabled: false },
  g3: { enabled: false },
  g4: { enabled: false },
  g6: { enabled: false },
  g7: { enabled: false },
  g8: { enabled: false },
  g11: { enabled: false },
}

const G11 = {
  enabled: true,
  probeStreak: 3,
  denyProbes: true,
  editThrash: 99,
  editThrashCooldown: 2,
  redStreak: 99,
  finalMileSteps: 4,
  postEdit: false,
  filteredFailureNotice: true,
}

// ---------------------------------------------------------------- probe spiral

test('G11 probe spiral trigger: notices at the limit, then refuses shell probes while allowing read, edit and the verifier', () => {
  const engine = makeEngine({ ...QUIET, g11: G11 })
  for (let i = 0; i < 3; i += 1) {
    const r = runCall(engine, 'bash', { command: `python -c "print(${i})"` }, bashResult(0, `${i}`), i + 1)
    assert.equal(r.pre.decision, 'allow')
    if (i < 2) assert.equal(r.res.notices.filter((n) => n.rule === 'g11').length, 0)
    else {
      const notice = r.res.notices.find((n) => n.rule === 'g11' && n.details?.kind === 'probe-spiral')
      assert.ok(notice)
      assert.equal(notice.count, 3)
      assert.match(notice.text, /PROBE BUDGET SPENT/)
      assert.match(notice.text, /will be refused/)
    }
  }
  assert.equal(engine.snapshot().probeStreak, 3)

  // Next non-mutating shell probe is refused without advancing G1.
  const denied = runCall(engine, 'bash', { command: 'python -c "print(99)"' }, bashResult(0, '99'), 4)
  assert.equal(denied.pre.decision, 'deny')
  assert.equal(denied.pre.events[0].rule, 'g11')
  assert.equal(denied.pre.events[0].action, 'deny')
  assert.equal(denied.pre.events[0].details?.kind, 'probe-denied')
  assert.match(denied.pre.reason ?? '', /PROBE BUDGET EXHAUSTED/)

  // Reads are still allowed (only shell probes are refused).
  const read = runCall(engine, 'read', { file_path: 'pov.py' }, { isError: false, text: 'source', value: {} }, 5)
  assert.equal(read.pre.decision, 'allow')

  // A verification command is allowed even while the probe budget is spent, and resets it.
  const verify = runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(1, '1 failed, 2 passed'), 6)
  assert.equal(verify.pre.decision, 'allow')
  assert.equal(engine.snapshot().probeStreak, 0)
  const probeAgain = runCall(engine, 'bash', { command: 'python -c "print(7)"' }, bashResult(0, '7'), 7)
  assert.equal(probeAgain.pre.decision, 'allow')
})

test('G11 probe spiral false-positive release: mutating shell, edits and a successful verification reset the budget', () => {
  const engine = makeEngine({ ...QUIET, g11: G11 })
  runCall(engine, 'bash', { command: 'cat a.py' }, bashResult(0, 'a'), 1)
  runCall(engine, 'bash', { command: 'ls' }, bashResult(0, 'a.py'), 2)
  runCall(engine, 'bash', { command: 'grep -n foo a.py' }, bashResult(0, '1:foo'), 3)
  assert.equal(engine.snapshot().probeStreak, 3)
  // sed -i is a workspace mutation: allowed and resets the probe streak.
  const mutate = runCall(engine, 'bash', { command: 'sed -i "s/a/b/" a.py' }, bashResult(0, ''), 4)
  assert.equal(mutate.pre.decision, 'allow')
  assert.equal(engine.snapshot().probeStreak, 0)

  for (let i = 0; i < 3; i += 1) {
    runCall(engine, 'read', { file_path: `f${i}.py` }, { isError: false, text: `${i}`, value: {} }, 5 + i)
  }
  assert.equal(engine.snapshot().probeStreak, 3)
  // An edit is allowed and resets the probe streak.
  const edit = runCall(engine, 'edit', { file_path: 'a.py', old_string: 'x', new_string: 'y' }, editResult('a.py', 'y'), 8)
  assert.equal(edit.pre.decision, 'allow')
  assert.equal(engine.snapshot().probeStreak, 0)
})

test('G11 probe spiral allow paths: denyProbes=false only notifies, and g11 disabled never interferes', () => {
  const soft = makeEngine({ ...QUIET, g11: { ...G11, denyProbes: false } })
  for (let i = 0; i < 3; i += 1) {
    runCall(soft, 'bash', { command: `python -c "print(${i})"` }, bashResult(0, `${i}`), i + 1)
  }
  const next = runCall(soft, 'bash', { command: 'python -c "print(9)"' }, bashResult(0, '9'), 4)
  assert.equal(next.pre.decision, 'allow', 'soft mode never refuses the probe')
  assert.equal(soft.snapshot().probeStreak, 4)

  const off = makeEngine({ ...QUIET, g11: { ...G11, enabled: false } })
  for (let i = 0; i < 10; i += 1) {
    const r = runCall(off, 'bash', { command: `python -c "print(${i})"` }, bashResult(0, `${i}`), i + 1)
    assert.equal(r.pre.decision, 'allow')
    assert.equal(r.res.notices.filter((n) => n.rule === 'g11').length, 0)
  }
})

// ---------------------------------------------------------------- edit thrash

test('G11 edit thrash trigger: per-file edit count since the last passing verification escalates with cooldown', () => {
  const engine = makeEngine({ ...QUIET, g11: { ...G11, editThrash: 2, editThrashCooldown: 2 } })
  runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(1, 'FAILED test_a\n2 failed, 1 passed'), 1)
  const first = runCall(engine, 'edit', { file_path: 'bowling.py', old_string: 'a', new_string: 'b' }, editResult('bowling.py', 'b1'), 2)
  assert.equal(first.res.notices.filter((n) => n.rule === 'g11').length, 0)
  const second = runCall(engine, 'edit', { file_path: 'bowling.py', old_string: 'b', new_string: 'c' }, editResult('bowling.py', 'b2'), 3)
  const notice = second.res.notices.find((n) => n.rule === 'g11' && n.details?.kind === 'edit-thrash')
  assert.ok(notice)
  assert.equal(notice.count, 2)
  assert.equal(notice.details?.file, 'bowling.py')
  assert.equal(notice.details?.firstFailure, 'test_a')
  assert.match(notice.text, /STRATEGY RESET REQUIRED/)
  assert.match(notice.text, /first failing case: test_a/)

  const third = runCall(engine, 'edit', { file_path: 'bowling.py', old_string: 'c', new_string: 'd' }, editResult('bowling.py', 'b3'), 4)
  assert.equal(third.res.notices.filter((n) => n.rule === 'g11').length, 0, 'cooldown suppresses the next edit')
  const fourth = runCall(engine, 'edit', { file_path: 'bowling.py', old_string: 'd', new_string: 'e' }, editResult('bowling.py', 'b4'), 5)
  const again = fourth.res.notices.find((n) => n.rule === 'g11' && n.details?.kind === 'edit-thrash')
  assert.ok(again)
  assert.equal(again.count, 4)
})

test('G11 edit thrash false-positive release: a passing verification resets the per-file count; disabled stays silent', () => {
  const engine = makeEngine({ ...QUIET, g11: { ...G11, editThrash: 2, editThrashCooldown: 1 } })
  runCall(engine, 'edit', { file_path: 'a.py', old_string: '1', new_string: '2' }, editResult('a.py', 'v1'), 1)
  // A green first run resets the counter even though G5 does not conclude (no prior failure).
  runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(0, '4 passed'), 2)
  assert.deepEqual(engine.snapshot().editsSinceVerification, {})
  const afterReset = runCall(engine, 'edit', { file_path: 'a.py', old_string: '2', new_string: '3' }, editResult('a.py', 'v2'), 3)
  assert.equal(afterReset.res.notices.filter((n) => n.rule === 'g11').length, 0)

  const off = makeEngine({ ...QUIET, g11: { ...G11, enabled: false, editThrash: 1, editThrashCooldown: 1 } })
  for (let i = 0; i < 4; i += 1) {
    const r = runCall(off, 'edit', { file_path: 'a.py', old_string: `o${i}`, new_string: `n${i}` }, editResult('a.py', `v${i}`), i + 1)
    assert.equal(r.res.notices.filter((n) => n.rule === 'g11').length, 0)
  }
})

// ---------------------------------------------------------------- RED_STREAK

test('G11 RED_STREAK trigger: third consecutive failed verification injects the angelX recovery notice; a pass resets it', () => {
  const engine = makeEngine({ ...QUIET, g11: { ...G11, redStreak: 3 } })
  const fail = (i: number) => bashResult(1, `FAILED test_${i}\n1 failed, 3 passed`)
  runCall(engine, 'bash', { command: 'python -m pytest -q' }, fail(1), 1)
  const second = runCall(engine, 'bash', { command: 'python -m pytest -q' }, fail(2), 2)
  assert.equal(second.res.notices.filter((n) => n.rule === 'g11').length, 0)
  const third = runCall(engine, 'bash', { command: 'python -m pytest -q' }, fail(3), 3)
  const notice = third.res.notices.find((n) => n.rule === 'g11' && n.details?.kind === 'red-streak')
  assert.ok(notice)
  assert.equal(notice.count, 3)
  assert.match(notice.text, /VERIFICATION RECOVERY/)
  assert.match(notice.text, /first failing case: test_3/)
  assert.match(notice.text, /Do not re-run tests without changing code/)

  runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(0, '5 passed'), 4)
  runCall(engine, 'bash', { command: 'python -m pytest -q' }, fail(5), 5)
  runCall(engine, 'bash', { command: 'python -m pytest -q' }, fail(6), 6)
  const nextThird = runCall(engine, 'bash', { command: 'python -m pytest -q' }, fail(7), 7)
  assert.ok(nextThird.res.notices.some((n) => n.rule === 'g11' && n.details?.kind === 'red-streak'), 'streak restarts after a pass')
})

test('G11 RED_STREAK allow path: g11 disabled emits no recovery notice', () => {
  const off = makeEngine({ ...QUIET, g11: { ...G11, enabled: false, redStreak: 3 } })
  for (let i = 0; i < 4; i += 1) {
    const r = runCall(off, 'bash', { command: 'python -m pytest -q' }, bashResult(1, '1 failed'), i + 1)
    assert.equal(r.res.notices.filter((n) => n.rule === 'g11').length, 0)
  }
})

// ---------------------------------------------------------------- FINAL_MILE

test('G11 FINAL_MILE trigger: one advisory near the effective step limit, only while g3 is enabled', () => {
  const engine = makeEngine({
    ...QUIET,
    g3: { enabled: true, warnAfter: 50, strongAfter: 60, stepLimit: 10 },
    g11: { ...G11, probeStreak: 99, finalMileSteps: 3 },
  })
  for (let step = 1; step <= 6; step += 1) {
    const r = runCall(engine, 'read', { file_path: `f${step}` }, { isError: false, text: `${step}`, value: {} }, step)
    assert.equal(r.res.notices.filter((n) => n.rule === 'g11' && n.details?.kind === 'final-mile').length, 0)
  }
  const atBoundary = runCall(engine, 'read', { file_path: 'f7' }, { isError: false, text: '7', value: {} }, 7)
  const notice = atBoundary.res.notices.find((n) => n.rule === 'g11' && n.details?.kind === 'final-mile')
  assert.ok(notice)
  assert.equal(notice.details?.stepLimit, 10)
  assert.match(notice.text, /FINAL-MILE BUDGET ACTIVE/)
  assert.match(notice.text, /Stop broad inspection/)

  const later = runCall(engine, 'read', { file_path: 'f8' }, { isError: false, text: '8', value: {} }, 8)
  assert.equal(later.res.notices.filter((n) => n.rule === 'g11' && n.details?.kind === 'final-mile').length, 0, 'once per turn')

  const off = makeEngine({ ...QUIET, g3: { enabled: true, warnAfter: 50, strongAfter: 60, stepLimit: 10 }, g11: { ...G11, enabled: false, finalMileSteps: 3 } })
  const read = runCall(off, 'read', { file_path: 'x' }, { isError: false, text: 'x', value: {} }, 7)
  assert.equal(read.res.notices.filter((n) => n.rule === 'g11').length, 0)

  const noG3 = makeEngine({ ...QUIET, g11: { ...G11, probeStreak: 99, finalMileSteps: 3 } })
  const noG3Read = runCall(noG3, 'read', { file_path: 'x' }, { isError: false, text: 'x', value: {} }, 29)
  assert.equal(noG3Read.res.notices.filter((n) => n.rule === 'g11' && n.details?.kind === 'final-mile').length, 0)
})

// ---------------------------------------------------------------- G5 normalization

test('G5 normalization: output-filter changes no longer break prior-failure accounting (js-bowling shape)', () => {
  const engine = makeEngine({ ...QUIET, g5: { enabled: true, requirePriorFailure: true } })
  const failed = runCall(engine, 'bash', { command: 'npm test 2>&1 | tail -30' }, bashResult(1, 'Tests: 1 failed, 26 passed'), 1)
  assert.equal(failed.res.conclude, false)
  const passed = runCall(engine, 'bash', { command: 'npm test 2>&1 | tail -12' }, bashResult(0, 'Tests: 27 passed, 27 total'), 2)
  assert.equal(passed.res.conclude, true, 'a green run of the same runner after a prior red run concludes G5')
  const event = passed.res.events.find((e) => e.rule === 'g5' && e.action === 'conclude')
  assert.ok(event)
  assert.equal(event.details?.command, 'npm test')

  // Combined command with a diff script before the runner still matches the runner family.
  const combined = makeEngine({ ...QUIET, g5: { enabled: true, requirePriorFailure: true } })
  runCall(combined, 'bash', { command: 'npm test 2>&1 | tail -30' }, bashResult(1, 'Tests: 1 failed, 26 passed'), 1)
  const green = runCall(combined, 'bash', { command: 'node /tmp/diff.mjs; npm test 2>&1 | tail -6' }, bashResult(0, 'Tests: 30 passed, 30 total'), 2)
  assert.equal(green.res.conclude, true)
})

test('G5 normalization units: display filters are stripped, runner families stay distinct, mutating shells are recognized', () => {
  assert.equal(normalizeVerificationCommand('npm test 2>&1 | tail -15'), 'npm test')
  assert.equal(normalizeVerificationCommand('npm test 2>&1 | grep -E "●|Tests:" | head -20'), 'npm test')
  assert.equal(normalizeVerificationCommand("python -m pytest -q 2>&1 | sed -n '1,60p'"), 'python -m pytest -q')
  assert.equal(normalizeVerificationCommand('cd /tmp/x && python -m pytest -q'), 'python -m pytest -q')
  assert.equal(verificationFamily('npm test 2>&1 | tail -12'), 'npm-test')
  assert.equal(verificationFamily('python -m pytest -q'), 'pytest')
  assert.equal(verificationFamily('npx vitest run'), 'vitest')
  assert.equal(verificationFamily('node /tmp/diff.mjs; npm test 2>&1 | tail -6'), 'npm-test')
  assert.equal(looksLikeEmptyTestRun('no tests ran in 0.01s'), true)
  assert.equal(looksLikeEmptyTestRun('collected 0 items'), true)
  assert.equal(looksLikeEmptyTestRun('Tests: 0 passed, 0 total'), true)
  assert.equal(looksLikeEmptyTestRun('3 passed in 0.02s'), false)
  assert.equal(looksMutatingShell('sed -i "s/a/b/" a.py'), true)
  assert.equal(looksMutatingShell('cat > src/a.py <<EOF'), true)
  assert.equal(looksMutatingShell('cat > /tmp/probe.py <<EOF'), false)
  assert.equal(looksMutatingShell('python -c "print(1)"'), false)
  // Heredoc bodies are data: JS arrows (`=>`) and comparisons must not turn a
  // /tmp scratch write into a workspace edit (js-alphametics probe-loop shape).
  const heredocProbe = "cat > /tmp/diff3.mjs <<'EOF'\nconst f = (x) => x > 1;\nif (a === b) {}\nEOF\nnode /tmp/diff3.mjs"
  assert.equal(looksMutatingShell(heredocProbe), false)
  assert.equal(looksMutatingShell('cat > src/a.py <<\'EOF\'\nif x > 1: pass\nEOF'), true)
  assert.equal(looksMutatingShell('node -e "console.log(1 > 0)"'), false)
  assert.equal(looksMutatingShell('sed -i "s/a/b/" /tmp/diff.mjs'), false)
})

test('G5 first-try green: concludes only when a configured G9 value assertion confirmed the pass output', () => {
  const withAssertion = makeEngine({
    ...QUIET,
    g5: { enabled: true, requirePriorFailure: true, assertions: [{ command: 'npm\\s+test', pattern: 'Tests:.*\\bpassed\\b' }] },
  })
  const green = runCall(withAssertion, 'bash', { command: 'npm test 2>&1 | tail -5' }, bashResult(0, 'Tests: 9 passed, 9 total'), 1)
  assert.equal(green.res.conclude, true)
  const event = green.res.events.find((e) => e.rule === 'g5' && e.action === 'conclude')
  assert.ok(event)
  assert.equal(event.details?.assertionsChecked, 1)
  assert.equal(event.details?.priorFailure, false)

  const noAssertion = makeEngine({ ...QUIET, g5: { enabled: true, requirePriorFailure: true, assertions: [] } })
  const plainGreen = runCall(noAssertion, 'bash', { command: 'npm test' }, bashResult(0, 'Tests: 9 passed, 9 total'), 1)
  assert.equal(plainGreen.res.conclude, false, 'without a value assertion a first-try green still needs a prior failure')

  const failingAssertion = makeEngine({
    ...QUIET,
    g5: { enabled: true, requirePriorFailure: true, assertions: [{ command: 'npm\\s+test', pattern: 'Tests: 0 failed' }] },
  })
  const mismatch = runCall(failingAssertion, 'bash', { command: 'npm test' }, bashResult(0, 'Tests: 9 passed, 9 total'), 1)
  assert.equal(mismatch.res.conclude, false)
  assert.equal(failingAssertion.snapshot().lastVerificationOutcome, 'failed')
})

test('G5 empty test run: exit 0 with zero tests executed is not green', () => {
  const engine = makeEngine({ ...QUIET, g5: { enabled: true, requirePriorFailure: true } })
  runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(1, '1 failed'), 1)
  const empty = runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(0, 'no tests ran in 0.01s'), 2)
  assert.equal(empty.res.conclude, false)
  assert.equal(engine.snapshot().lastVerificationOutcome, 'failed')
  const green = runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(0, '3 passed'), 3)
  assert.equal(green.res.conclude, true)
})

// ---------------------------------------------------------------- post-edit review

test('G11 post-edit advisory: once per turn on the first landed edit; never on failed edits or when disabled', () => {
  const engine = makeEngine({ ...QUIET, g11: { ...G11, postEdit: true } })
  const failedEdit = runCall(engine, 'edit', { file_path: 'a.py', old_string: 'x', new_string: 'x' }, { isError: true, text: 'Error: old_string and new_string must differ' }, 1)
  assert.equal(failedEdit.res.notices.filter((n) => n.details?.kind === 'post-edit').length, 0)
  const first = runCall(engine, 'write', { file_path: 'bowling.py', content: 'class BowlingGame: pass' }, editResult('bowling.py', 'v1'), 2)
  const notice = first.res.notices.find((n) => n.details?.kind === 'post-edit')
  assert.ok(notice)
  assert.match(notice.text, /POST-EDIT LOGIC REVIEW/)
  assert.match(notice.text, /state transitions, invariants, empty and boundary cases/)
  const second = runCall(engine, 'edit', { file_path: 'bowling.py', old_string: 'pass', new_string: 'return 0' }, editResult('bowling.py', 'v2'), 3)
  assert.equal(second.res.notices.filter((n) => n.details?.kind === 'post-edit').length, 0, 'once per turn')

  engine.setStep(2, 1)
  const nextTurn = runCall(engine, 'edit', { file_path: 'bowling.py', old_string: '0', new_string: '1' }, editResult('bowling.py', 'v3'), 1)
  assert.ok(nextTurn.res.notices.some((n) => n.details?.kind === 'post-edit'), 're-armed on a new turn')

  const off = makeEngine({ ...QUIET, g11: { ...G11, enabled: false, postEdit: true } })
  const muted = runCall(off, 'write', { file_path: 'a.py', content: 'x' }, editResult('a.py', 'x'), 1)
  assert.equal(muted.res.notices.filter((n) => n.details?.kind === 'post-edit').length, 0)
})

// ---------------------------------------------------------------- filtered failure

test('G11 filtered-failure trigger: a failing verifier piped through grep/tail gets one advisory asking for the unfiltered diff; an edit re-arms it', () => {
  const engine = makeEngine({ ...QUIET, g11: { ...G11, probeStreak: 99, redStreak: 99 } })
  const first = runCall(engine, 'bash', { command: 'npm test 2>&1 | grep -E "Tests:|×"' }, bashResult(1, '× first line longer than second line'), 1)
  const notice = first.res.notices.find((n) => n.rule === 'g11' && n.details?.kind === 'filtered-failure')
  assert.ok(notice)
  assert.match(notice.text, /VERIFICATION OUTPUT IS FILTERED/)
  assert.match(notice.text, /without any pipe or grep/)
  assert.match(notice.text, /first failing case: .*first line longer/)
  // The same filtered family does not repeat the advisory until code changes.
  const second = runCall(engine, 'bash', { command: 'npm test 2>&1 | grep -E "Tests:|×"' }, bashResult(1, '× first line longer than second line'), 2)
  assert.equal(second.res.notices.filter((n) => n.details?.kind === 'filtered-failure').length, 0)
  // A passing run clears the advisory memory.
  runCall(engine, 'bash', { command: 'npm test 2>&1 | grep -E "Tests:"' }, bashResult(0, 'Tests: 13 passed'), 3)
  const third = runCall(engine, 'bash', { command: 'npm test 2>&1 | grep -E "Tests:|×"' }, bashResult(1, '× first line longer than second line'), 4)
  assert.ok(third.res.notices.some((n) => n.details?.kind === 'filtered-failure'), 're-armed after a green run')

  // Unfiltered failure: no filtered-failure notice.
  const plain = makeEngine({ ...QUIET, g11: { ...G11, probeStreak: 99, redStreak: 99 } })
  const unfiltered = runCall(plain, 'bash', { command: 'python -m pytest -q' }, bashResult(1, 'FAILED test_a\n1 failed'), 1)
  assert.equal(unfiltered.res.notices.filter((n) => n.details?.kind === 'filtered-failure').length, 0)

  // Disabled: silent.
  const off = makeEngine({ ...QUIET, g11: { ...G11, probeStreak: 99, redStreak: 99, enabled: false } })
  const muted = runCall(off, 'bash', { command: 'npm test 2>&1 | tail -3' }, bashResult(1, '1 failed'), 1)
  assert.equal(muted.res.notices.filter((n) => n.details?.kind === 'filtered-failure').length, 0)

  assert.equal(hasDisplayFilter('npm test 2>&1 | tail -30'), true)
  assert.equal(hasDisplayFilter('python -m pytest -q 2>&1 | grep -E "Tests:|×"'), true)
  assert.equal(hasDisplayFilter('python -m pytest -q'), false)
  assert.equal(hasDisplayFilter('node /tmp/diff.mjs'), false)
})

test('G11 defaults: probe-spiral is advisory-only unless denyProbes is opted in', () => {
  const engine = new GuardEngine()
  assert.equal(engine.cfg.g11.denyProbes, false)
  assert.equal(engine.cfg.g11.filteredFailureNotice, false)
  assert.equal(engine.cfg.g11.postEdit, false)
  assert.equal(engine.cfg.g11.probeStreak, 8)
  const off = makeEngine({ ...QUIET, g11: { ...G11, probeStreak: 2, denyProbes: false } })
  let sawNotice = false
  for (let i = 0; i < 4; i += 1) {
    const r = runCall(off, 'bash', { command: `python -c "print(${i})"` }, bashResult(0, `${i}`), i + 1)
    assert.equal(r.pre.decision, 'allow')
    if (r.res.notices.some((n) => n.details?.kind === 'probe-spiral')) sawNotice = true
  }
  assert.ok(sawNotice, 'advisory fires without refusing any call')
})

// ---------------------------------------------------------------- G1 repeated error

test('G1 repeated-error denial: retrying the same invalid edit is refused with a targeted reason and does not halt the turn', () => {
  const engine = makeEngine({
    ...QUIET,
    g1: { enabled: true, consecutiveWarn: 2, consecutiveDeny: 2, windowMinCount: 99, haltTurnOnDeny: true },
  })
  const args = { file_path: 'pig_latin.py', old_string: 'same', new_string: 'same' }
  const failedEdit = { isError: true, text: 'Error: invalid arguments: old_string and new_string must differ', errorMessage: 'old_string and new_string must differ' }
  const first = runCall(engine, 'edit', args, failedEdit, 1)
  assert.equal(first.pre.decision, 'allow')
  const second = runCall(engine, 'edit', args, failedEdit, 2)
  assert.equal(second.pre.decision, 'deny')
  assert.equal(second.pre.events[0].rule, 'g1')
  assert.equal(second.pre.events[0].details?.kind, 'consecutive-error')
  assert.match(second.pre.reason ?? '', /already failed with identical arguments/)
  assert.equal(engine.preStepReject(), null, 'a repeated error does not halt the turn')

  // The regular consecutive deny on a successful call still arms haltTurnOnDeny.
  const probe = { command: 'echo ok' }
  runCall(engine, 'bash', probe, bashResult(0, 'ok'), 3)
  const denied = runCall(engine, 'bash', probe, bashResult(0, 'ok'), 4)
  assert.equal(denied.pre.decision, 'deny')
  assert.equal(denied.pre.events[0].details?.kind, 'consecutive')
  const reject = engine.preStepReject()
  assert.ok(reject)
  assert.equal(reject.details?.kind, 'halt-turn-on-deny')
})

test('G1 halt still fires after a G3 stalled conclusion when steered steps repeat a refused call', () => {
  const engine = makeEngine({
    ...QUIET,
    g1: { enabled: true, consecutiveWarn: 2, consecutiveDeny: 2, windowMinCount: 99, haltTurnOnDeny: true },
    g3: { enabled: true, warnAfter: 99, strongAfter: 99, stepLimit: 2 },
  })
  runCall(engine, 'bash', { command: 'echo one' }, bashResult(0, 'one'), 1)
  const stalled = runCall(engine, 'bash', { command: 'echo two' }, bashResult(0, 'two'), 2)
  assert.equal(stalled.res.conclude, true)
  assert.equal(stalled.res.concludeReason, 'stalled')
  // A steer brings the model back into the same turn for step 3.
  engine.setStep(1, 3)
  assert.equal(engine.preStepReject(), null)
  const denied = runCall(engine, 'bash', { command: 'echo two' }, bashResult(0, 'two'), 3)
  assert.equal(denied.pre.decision, 'deny')
  engine.setStep(1, 4)
  const reject = engine.preStepReject()
  assert.ok(reject, 'the G1 halt fires on the next pre-step')
  assert.equal(reject.rule, 'g1')
  assert.equal(reject.details?.kind, 'halt-turn-on-deny')
})

test('G1 halt does not fire on repeated edit tools: the edit is refused so the model can correct it', () => {
  const engine = makeEngine({
    ...QUIET,
    g1: { enabled: true, consecutiveWarn: 2, consecutiveDeny: 2, windowMinCount: 99, haltTurnOnDeny: true },
  })
  const args = { file_path: 'bowling.py', content: 'class BowlingGame: ...' }
  const ok = editResult('bowling.py', 'class BowlingGame: ...')
  const first = runCall(engine, 'write', args, ok, 1)
  assert.equal(first.pre.decision, 'allow')
  const second = runCall(engine, 'write', args, ok, 2)
  assert.equal(second.pre.decision, 'deny')
  assert.equal(second.pre.events[0].rule, 'g1')
  assert.equal(second.pre.events[0].details?.kind, 'consecutive')
  engine.setStep(1, 3)
  assert.equal(engine.preStepReject(), null, 'a repeated write must not end the turn')
})
