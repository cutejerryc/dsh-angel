// G7/G8/G9 tests for dsh-angel (prompt D session). Synthetic call sequences, no network.

import { test } from 'vitest'
import assert from 'node:assert/strict'
import { GuardEngine, type GuardDeps } from '../src/engine.js'
import { parseDeliverables } from '../src/deliverables.js'
import { classifyVerificationCommand, buildSampleTokens } from '../src/differential.js'
import { SELF_CHECK_CAVEAT, RED_TEXT, stopCheckpointText } from '../src/messages.js'

function makeEngine(overrides: Record<string, unknown> = {}, deps: GuardDeps = {}): GuardEngine {
  const engine = new GuardEngine({ ...overrides } as any, deps)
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

const OFF = {
  g1: { enabled: false },
  g2: { enabled: false },
  g3: { enabled: false },
  g6: { enabled: false },
  g8: { enabled: false },
}

const TASK_TEXT = [
  'Use the above instructions to modify the supplied files: transpose.py',
  "The tests in transpose_test.py are correct; do not change them.",
  'Run the tests with `python -m pytest -q` and finish only after they pass.',
].join('\n')

// ---------------------------------------------------------------- G7

test('G7 trigger: successful edit + only task-sample verification steers once at turn stop', () => {
  const engine = makeEngine({ ...OFF, g4: { enabled: false } })
  engine.onTaskText(TASK_TEXT)
  runCall(engine, 'edit', { file_path: 'transpose.py', old_string: 'a', new_string: 'b' }, editResult('transpose.py', 'b'), 1)
  runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(1, '1 failed, 11 passed'), 2)
  const green = runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(0, '12 passed'), 3)
  assert.equal(green.res.conclude, true, 'G5 green still concludes at the tool boundary')

  const stop = engine.onTurnStopping(1)
  assert.ok(stop.steerText)
  assert.match(stop.steerText, /DIFFERENTIAL VERIFICATION REQUIRED/)
  assert.match(stop.steerText, /at least 2 new inputs/)
  assert.match(stop.steerText, /independent/)
  assert.ok(stop.facts.includes('differential-required'))
  const event = stop.events.find((e) => e.rule === 'g7')
  assert.ok(event)
  assert.equal(event.action, 'steer')
  assert.equal(event.details?.kind, 'differential-required')
  assert.equal(event.details?.verificationCalls, 2)

  // Once per turn.
  const again = engine.onTurnStopping(1)
  assert.equal(again.events.filter((e) => e.rule === 'g7').length, 0)

  // A new turn can trigger once again while the condition still holds.
  engine.setStep(2, 1)
  const nextTurn = engine.onTurnStopping(2)
  assert.equal(nextTurn.events.filter((e) => e.rule === 'g7').length, 1)
})

test('G7 allow (false-positive release): a verification using inputs outside the task text is accepted', () => {
  const engine = makeEngine({ ...OFF, g4: { enabled: false } })
  engine.onTaskText(TASK_TEXT)
  runCall(engine, 'edit', { file_path: 'transpose.py', old_string: 'a', new_string: 'b' }, editResult('transpose.py', 'b'), 1)
  runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(1, '1 failed'), 2)
  runCall(engine, 'bash', { command: 'npx vitest run edge_cases.test.js' }, bashResult(0, 'ok, 5 passed'), 3)
  assert.equal(engine.snapshot().independentVerificationCount, 1)
  const stop = engine.onTurnStopping(1)
  assert.equal(stop.events.filter((e) => e.rule === 'g7').length, 0)
  assert.equal(stop.steerText, undefined)
})

test('G7 allow: inline self-made-code verification and no-edit / no-verification sessions do not steer', () => {
  // Inline code with its own literals counts as independent.
  const inline = makeEngine({ ...OFF, g4: { enabled: false } })
  inline.onTaskText(TASK_TEXT)
  runCall(inline, 'edit', { file_path: 'transpose.py', old_string: 'a', new_string: 'b' }, editResult('transpose.py', 'b'), 1)
  runCall(inline, 'bash', { command: 'python -c "from transpose import transpose; assert transpose(\'ab\\ncd\') == \'ca\\ndb\'"' }, bashResult(0, 'ok'), 2)
  assert.equal(inline.snapshot().independentVerificationCount, 0, 'python -c is not a G5 verification pattern')
  // No recorded verification call => G7 stays silent (G4/G6 own the untested case).
  assert.equal(inline.onTurnStopping(1).events.filter((e) => e.rule === 'g7').length, 0)

  // No successful edit: nothing to differentially verify.
  const noEdit = makeEngine({ ...OFF, g4: { enabled: false } })
  noEdit.onTaskText(TASK_TEXT)
  runCall(noEdit, 'bash', { command: 'python -m pytest -q' }, bashResult(1, '1 failed'), 1)
  runCall(noEdit, 'bash', { command: 'python -m pytest -q' }, bashResult(0, '12 passed'), 2)
  assert.equal(noEdit.onTurnStopping(1).events.filter((e) => e.rule === 'g7').length, 0)
})

test('G7 classification heuristics: task files are samples, new paths or inline programs are independent', () => {
  const samples = buildSampleTokens(TASK_TEXT)
  assert.ok(samples.includes('transpose_test.py'))
  assert.equal(classifyVerificationCommand('python -m pytest -q', samples), 'sample')
  assert.equal(classifyVerificationCommand('python -m pytest transpose_test.py', samples), 'sample')
  assert.equal(classifyVerificationCommand('python -m pytest custom_inputs_test.py', samples), 'independent')
  assert.equal(classifyVerificationCommand('node --test random.test.js', samples), 'independent')
  assert.equal(classifyVerificationCommand('node -e "console.log(1)"', samples), 'independent')
})

test('G7 disabled: no differential steer even when all conditions hold', () => {
  const engine = makeEngine({ ...OFF, g4: { enabled: false }, g7: { enabled: false } })
  engine.onTaskText(TASK_TEXT)
  runCall(engine, 'edit', { file_path: 'transpose.py', old_string: 'a', new_string: 'b' }, editResult('transpose.py', 'b'), 1)
  runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(1, '1 failed'), 2)
  runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(0, '12 passed'), 3)
  const stop = engine.onTurnStopping(1)
  assert.equal(stop.events.filter((e) => e.rule === 'g7').length, 0)
  assert.equal(stop.steerText, undefined)
})

// ---------------------------------------------------------------- G8

test('G8 parsing: absolute paths, "a file called", "output to", and supplied files', () => {
  const text = [
    'Write the report to /app/out/report.json and save it to C:\\work\\result.csv.',
    'Create a file called summary.md with the findings.',
    'Output to results.txt when finished.',
    'Output to stdout is fine for logs.',
    'Please modify the supplied files: src/lib.rs tests/main.py',
  ].join('\n')
  const parsed = parseDeliverables(text)
  for (const expected of ['/app/out/report.json', 'C:\\work\\result.csv', 'summary.md', 'results.txt', 'src/lib.rs', 'tests/main.py']) {
    assert.ok(parsed.includes(expected), `expected ${expected} in ${JSON.stringify(parsed)}`)
  }
  assert.ok(!parsed.some((p) => /stdout/i.test(p)))
  // System paths never become deliverables.
  assert.deepEqual(parseDeliverables('Use /usr/bin/python and /etc/hosts.'), [])
})

test('G8 trigger: missing deliverable steers at turn stop and lists what is missing', () => {
  const engine = makeEngine(
    { ...OFF, g4: { enabled: false }, g7: { enabled: false }, g8: { enabled: true, maxSteersPerTurn: 2 } },
    { baseDir: 'E:/ws/task', exists: () => false },
  )
  engine.onTaskText('Write the output to /app/result.json. Use the above instructions to modify the supplied files: solver.py')
  assert.deepEqual(engine.snapshot().deliverables, ['solver.py', '/app/result.json'])
  const stop = engine.onTurnStopping(1)
  assert.ok(stop.steerText)
  assert.match(stop.steerText, /REQUIRED DELIVERABLE MISSING/)
  assert.match(stop.steerText, /solver\.py/)
  assert.match(stop.steerText, /\/app\/result\.json/)
  const event = stop.events.find((e) => e.rule === 'g8')
  assert.ok(event)
  assert.equal(event.action, 'steer')
  assert.deepEqual(event.details?.missing, ['solver.py', '/app/result.json'])
  // maxSteersPerTurn caps repeated reminders in one turn.
  engine.onTurnStopping(1)
  const third = engine.onTurnStopping(1)
  assert.equal(third.events.filter((e) => e.rule === 'g8').length, 0)
})

test('G8 allow: existing deliverables, sessions without a parsed list, and disabled gate do not steer', () => {
  const present = makeEngine(
    { ...OFF, g4: { enabled: false }, g7: { enabled: false }, g8: { enabled: true } },
    { baseDir: 'E:/ws/task', exists: () => true },
  )
  present.onTaskText('Use the above instructions to modify the supplied files: solver.py')
  assert.equal(present.onTurnStopping(1).events.filter((e) => e.rule === 'g8').length, 0)

  const none = makeEngine({ ...OFF, g4: { enabled: false }, g7: { enabled: false }, g8: { enabled: true } }, { exists: () => false })
  none.onTaskText('Fix the bug and explain your reasoning.')
  assert.equal(none.onTurnStopping(1).events.filter((e) => e.rule === 'g8').length, 0)

  const disabled = makeEngine(
    { ...OFF, g4: { enabled: false }, g7: { enabled: false }, g8: { enabled: false } },
    { exists: () => false },
  )
  disabled.onTaskText('Write the output to /app/result.json.')
  assert.equal(disabled.onTurnStopping(1).events.filter((e) => e.rule === 'g8').length, 0)
})

test('G8 gate: a green verification does not conclude while a required deliverable is missing', () => {
  const engine = makeEngine(
    { ...OFF, g7: { enabled: false }, g8: { enabled: true } },
    { baseDir: 'E:/ws/task', exists: (p: string) => !p.endsWith('result.json') },
  )
  engine.onTaskText('Write the output to /app/result.json.')
  runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(1, '1 failed'), 1)
  const green = runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(0, '12 passed'), 2)
  assert.equal(green.res.conclude, false, 'G5 must not conclude through a missing deliverable')
  const gate = green.res.events.find((e) => e.rule === 'g8' && e.action === 'gate')
  assert.ok(gate)
  assert.equal(gate.details?.kind, 'blocks-conclude')
  assert.deepEqual(gate.details?.missing, ['/app/result.json'])
  assert.equal(green.res.events.some((e) => e.rule === 'g5' && e.action === 'conclude'), false)

  const stop = engine.onTurnStopping(1)
  assert.ok(stop.steerText?.includes('/app/result.json'))
  assert.ok(stop.events.some((e) => e.rule === 'g8' && e.action === 'steer'))
})

test('G8 gate off: the same green verification concludes normally', () => {
  const engine = makeEngine(
    { ...OFF, g7: { enabled: false }, g8: { enabled: false } },
    { exists: () => false },
  )
  engine.onTaskText('Write the output to /app/result.json.')
  runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(1, '1 failed'), 1)
  const green = runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(0, '12 passed'), 2)
  assert.equal(green.res.conclude, true)
  assert.equal(green.res.concludeReason, 'green')
})

// ---------------------------------------------------------------- G9

test('G9 pass: exit 0 plus a matching stdout pattern assertion concludes green', () => {
  const engine = makeEngine({
    ...OFF,
    g5: { assertions: [{ command: 'pytest', pattern: '\\d+ passed' }] },
  })
  runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(1, '1 failed, 2 passed'), 1)
  const green = runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(0, '3 passed'), 2)
  assert.equal(green.res.conclude, true)
  const event = green.res.events.find((e) => e.rule === 'g5' && e.action === 'conclude')
  assert.ok(event)
  assert.equal(event.details?.assertionsChecked, 1)
})

test('G9 fail: exit 0 with a failed assertion is red, never green, and visible to G4', () => {
  const engine = makeEngine({
    g1: { enabled: false }, g2: { enabled: false }, g3: { enabled: false }, g6: { enabled: false },
    g5: { assertions: [{ command: 'pytest', pattern: '\\d+ passed' }] },
  })
  runCall(engine, 'edit', { file_path: 'a.py', old_string: 'x', new_string: 'y' }, editResult('a.py', 'y'), 1)
  runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(1, '1 failed'), 2)
  const bad = runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(0, 'no tests ran'), 3)
  assert.equal(bad.res.conclude, false)
  const fail = bad.res.events.find((e) => e.rule === 'g9' && e.action === 'assert-fail')
  assert.ok(fail)
  assert.equal(fail.details?.kind, 'assertion-failed')
  assert.equal(fail.details?.exitCode, 0)
  assert.match(String(fail.details?.reason), /pattern not found/)
  assert.equal(engine.snapshot().lastVerificationOutcome, 'failed')
  assert.match(String(engine.snapshot().lastVerificationSummary), /value assertion failed/)

  const stop = engine.onTurnStopping(1)
  assert.ok(stop.steerText)
  assert.ok(stop.steerText.includes(RED_TEXT))
  assert.ok(stop.facts.includes('last-test-failed'))
  assert.ok(stop.steerText.includes(SELF_CHECK_CAVEAT), 'G4 text carries the self-check-is-not-the-grader caveat')

  // Fixing the output makes the assertion pass and concludes green (prior failure recorded).
  const fixed = runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(0, '3 passed'), 4)
  assert.equal(fixed.res.conclude, true)
})

test('G9 file assertion: equals matches file content; missing file is a red assertion failure', () => {
  const files = new Map<string, string>([['out.txt', 'e2e4g2g4\n']])
  const deps: GuardDeps = {
    baseDir: 'E:/ws/task',
    exists: () => true,
    readTextFile: (p: string) => (p.endsWith('out.txt') ? files.get('out.txt') ?? null : null),
  }
  const engine = makeEngine({
    ...OFF,
    g8: { enabled: false },
    g5: { assertions: [{ file: 'out.txt', equals: 'e2e4g2g4' }] },
  }, deps)
  runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(1, '1 failed'), 1)
  const green = runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(0, '3 passed'), 2)
  assert.equal(green.res.conclude, true, 'file assertion equals passes despite trailing newline')

  // Missing file path: assertion fails even with exit 0.
  const missingFile = makeEngine({
    ...OFF,
    g5: { assertions: [{ file: 'missing.txt', equals: 'OK' }] },
  }, { baseDir: 'E:/ws/task', exists: () => true, readTextFile: () => null })
  runCall(missingFile, 'bash', { command: 'python -m pytest -q' }, bashResult(1, '1 failed'), 1)
  const res = runCall(missingFile, 'bash', { command: 'python -m pytest -q' }, bashResult(0, '3 passed'), 2)
  assert.equal(res.res.conclude, false)
  const fail = res.res.events.find((e) => e.rule === 'g9' && e.action === 'assert-fail')
  assert.ok(fail)
  assert.match(String(fail.details?.reason), /missing or unreadable/)
  assert.equal(missingFile.snapshot().lastVerificationOutcome, 'failed')

  // Mismatched content fails the equals assertion.
  const mismatch = makeEngine({
    ...OFF,
    g5: { assertions: [{ file: 'out.txt', equals: 'different' }] },
  }, deps)
  runCall(mismatch, 'bash', { command: 'python -m pytest -q' }, bashResult(1, '1 failed'), 1)
  const wrong = runCall(mismatch, 'bash', { command: 'python -m pytest -q' }, bashResult(0, '3 passed'), 2)
  assert.equal(wrong.res.conclude, false)
  assert.ok(wrong.res.events.some((e) => e.rule === 'g9' && e.action === 'assert-fail'))
})

test('G9 assertion selection + disabled paths: non-matching command skips assertion; G5 off ignores assertions', () => {
  const selected = makeEngine({
    ...OFF,
    g5: { assertions: [{ command: 'pytest', equals: 'never-matches' }] },
  })
  runCall(selected, 'bash', { command: 'npm test' }, bashResult(1, '1 failed'), 1)
  const ok = runCall(selected, 'bash', { command: 'npm test' }, bashResult(0, '27 passed'), 2)
  assert.equal(ok.res.conclude, true, 'assertion only applies to commands matching its selector')

  const off = makeEngine({
    ...OFF,
    g5: { enabled: false, assertions: [{ pattern: 'never-matches' }] },
  })
  runCall(off, 'bash', { command: 'python -m pytest -q' }, bashResult(1, '1 failed'), 1)
  const res = runCall(off, 'bash', { command: 'python -m pytest -q' }, bashResult(0, '3 passed'), 2)
  assert.equal(res.res.conclude, false, 'G5 disabled means no conclude')
  assert.equal(res.res.events.some((e) => e.rule === 'g9'), false)
  assert.equal(off.snapshot().lastVerificationOutcome, 'passed', 'assertions are not evaluated when G5 is off')
})

test('Self-authored checks are not the grader: unconfigured passing commands never turn green', () => {
  const engine = makeEngine({ ...OFF })
  runCall(engine, 'bash', { command: 'python verify.py' }, bashResult(1, 'bad'), 1)
  const pass = runCall(engine, 'bash', { command: 'python verify.py' }, bashResult(0, 'looks good'), 2)
  assert.equal(pass.res.conclude, false)
  assert.equal(engine.snapshot().lastVerificationOutcome, 'none')
  assert.ok(stopCheckpointText(['x']).includes(SELF_CHECK_CAVEAT))

  // Exit code 1 never turns green even when assertions would match.
  const failed = makeEngine({ ...OFF, g5: { assertions: [{ pattern: 'passed' }] } })
  runCall(failed, 'bash', { command: 'python -m pytest -q' }, bashResult(1, '1 failed'), 1)
  const again = runCall(failed, 'bash', { command: 'python -m pytest -q' }, bashResult(1, '0 passed, 1 failed'), 2)
  assert.equal(again.res.conclude, false)
  assert.equal(again.res.events.some((e) => e.rule === 'g9'), false)
})

test('G1 haltTurnOnDeny: the next pre-step rejects the turn after a denied repeat (once)', () => {
  const engine = makeEngine({
    ...OFF,
    g2: { enabled: false }, g3: { enabled: false }, g6: { enabled: false }, g4: { enabled: false },
    g1: { enabled: true, consecutiveWarn: 2, consecutiveDeny: 2, windowMinCount: 99, haltTurnOnDeny: true },
  })
  const args = { command: 'node -e "while(true){}"' }
  const first = runCall(engine, 'bash', args, bashResult(0, 'ok'), 1)
  assert.equal(first.pre.decision, 'allow')
  const second = runCall(engine, 'bash', args, bashResult(0, 'ok'), 2)
  assert.equal(second.pre.decision, 'deny')
  assert.equal(second.pre.events[0].rule, 'g1')
  const reject = engine.preStepReject()
  assert.ok(reject)
  assert.equal(reject.rule, 'g1')
  assert.equal(reject.action, 'conclude')
  assert.equal(reject.details?.kind, 'halt-turn-on-deny')
  assert.equal(engine.preStepReject(), null, 'halt reject fires once')
})
