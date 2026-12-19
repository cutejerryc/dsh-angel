// Regression tests for the G5 masked-exit and G11 diagnostic-probe fixes
// (2026-12-19, after the dsh-angel-g12 run).

import { test } from 'vitest'
import assert from 'node:assert/strict'
import { GuardEngine } from '../src/engine.js'
import { looksLikeProjectDiagnostic, verificationStatusMasked } from '../src/engine.js'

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

let callCounter = 0
function runCall(engine: GuardEngine, tool: string, args: unknown, result: any, step: number) {
  callCounter += 1
  engine.setStep(1, step)
  const pre = engine.preExecute({ callId: `fx${callCounter}`, tool, arguments: args })
  if (pre.decision === 'deny') return { pre, res: null as any }
  const res = engine.onResult(pre.meta, result, { denied: false, executable: true })
  return { pre, res }
}

test('G5 masked-exit helper: pipe, || and trailing ; cmd are masked; cd && verifier is not', () => {
  assert.equal(verificationStatusMasked('npx jest diff.test.js 2>&1 | tail -8; rm -f ./diff.test.js'), true)
  assert.equal(verificationStatusMasked('python -m pytest -q | head -20'), true)
  assert.equal(verificationStatusMasked('npm test || true'), true)
  assert.equal(verificationStatusMasked('npm test; echo done'), true)
  assert.equal(verificationStatusMasked('cd app && python -m pytest -q'), false)
  assert.equal(verificationStatusMasked('python -m pytest -q 2>&1'), false)
  assert.equal(verificationStatusMasked("python -c \"print('a | b')\" && npm test"), false)
})

test('G5 masked-exit regression: empty output from a broken && chain is never green', () => {
  const engine = makeEngine({ g5: { enabled: true, requirePriorFailure: true } })
  const cmd = 'sed -i "s/a/b/" /tmp/x && grep -n b /tmp/x && npx jest diff.test.js 2>&1 | tail -8; rm -f ./diff.test.js'
  const call = runCall(engine, 'bash', { command: cmd }, bashResult(0, '(no output)'), 1)
  assert.equal(call.res.conclude, false)
  assert.equal(engine.snapshot().lastVerificationOutcome, 'none')
  assert.ok(call.res.events.some((e) => e.rule === 'g5' && e.action === 'check-broken'
    && String(e.details?.reason).includes('masked')))
})

test('G5 masked-exit allowance: a kept explicit pass summary still counts as green', () => {
  const engine = makeEngine({ g5: { enabled: true, requirePriorFailure: true } })
  const cmd = 'npm test 2>&1 | tail -12'
  runCall(engine, 'bash', { command: cmd }, bashResult(1, 'Tests: 1 failed, 26 passed'), 1)
  const passed = runCall(engine, 'bash', { command: cmd }, bashResult(0, 'Tests: 27 passed, 27 total'), 2)
  assert.equal(passed.res.conclude, true)
  assert.equal(engine.snapshot().lastVerificationOutcome, 'passed')
})

test('G11 diagnostic probes: novel project-import probe output resets the probe budget; repeated output still counts', () => {
  assert.equal(looksLikeProjectDiagnostic('python -c "from pov import Tree; print(1)"'), true)
  assert.equal(looksLikeProjectDiagnostic('node -e "const x = require(\'./bowling.js\'); console.log(x)"'), true)
  assert.equal(looksLikeProjectDiagnostic('python -c "print(1)"'), false)
  assert.equal(looksLikeProjectDiagnostic('cat pov.py'), false)

  const fresh = makeEngine({
    g1: { enabled: true, consecutiveWarn: 2, consecutiveDeny: 2 },
    g11: { enabled: true, probeStreak: 3, denyProbes: true },
  })
  for (let i = 0; i < 5; i += 1) {
    const r = runCall(fresh, 'bash', { command: `python -c "from pov import Tree; print(${i})"` }, bashResult(0, `out-${i}`), i + 1)
    assert.equal(r.pre.decision, 'allow', `diagnostic probe ${i} must not be refused`)
  }
  assert.equal(fresh.snapshot().probeStreak, 0)

  const stuck = makeEngine({
    g1: { enabled: true, consecutiveWarn: 2, consecutiveDeny: 2 },
    g11: { enabled: true, probeStreak: 3, denyProbes: true },
  })
  // Same output every time: only the first is novel, so the budget still fills.
  for (let i = 0; i < 4; i += 1) {
    const r = runCall(stuck, 'bash', { command: `python -c "from pov import Tree; print(${i})"` }, bashResult(0, 'same-output'), i + 1)
    assert.equal(r.pre.decision, 'allow')
  }
  // A project diagnostic must run before its output novelty can be known.
  // Its repeated result still increments the budget; the next ordinary probe
  // is refused at pre-execute.
  const retry = runCall(stuck, 'bash', { command: 'python -c "from pov import Tree; print(99)"' }, bashResult(0, 'same-output'), 5)
  assert.equal(retry.pre.decision, 'allow')
  assert.equal(stuck.snapshot().probeStreak, 4)
  const deniedOrdinary = runCall(stuck, 'bash', { command: 'cat other.py' }, bashResult(0, 'same-output'), 6)
  assert.equal(deniedOrdinary.pre.decision, 'deny')
})

test('G11 spent-budget diagnostic release: a project-import/heredoc diagnostic is still allowed at pre-execute', () => {
  const engine = makeEngine({ g11: { enabled: true, probeStreak: 2, denyProbes: true } })
  assert.equal(runCall(engine, 'bash', { command: 'cat a.py' }, bashResult(0, 'same'), 1).pre.decision, 'allow')
  assert.equal(runCall(engine, 'bash', { command: 'cat b.py' }, bashResult(0, 'same'), 2).pre.decision, 'allow')
  assert.equal(engine.snapshot().probeStreak, 2)
  const deniedProbe = runCall(engine, 'bash', { command: 'cat c.py' }, bashResult(0, 'same'), 3)
  assert.equal(deniedProbe.pre.decision, 'deny', 'ordinary shell probes stay refused when the budget is spent')

  const heredoc = "cat > /tmp/diff_probe.py <<'EOF'\nfrom app import solve\nprint(solve(2))\nEOF\npython /tmp/diff_probe.py"
  const diagnostic = runCall(engine, 'bash', { command: heredoc }, bashResult(0, 'new output 42'), 4)
  assert.equal(diagnostic.pre.decision, 'allow')
  assert.equal(engine.snapshot().probeStreak, 0, 'novel diagnostic output resets the budget in onResult')
  const repeat = runCall(engine, 'bash', { command: 'python -c "from app import solve; print(solve(3))"' }, bashResult(0, 'new output 42'), 5)
  assert.equal(repeat.pre.decision, 'allow')
  assert.equal(engine.snapshot().probeStreak, 1, 'repeated diagnostic output counts again')
})
