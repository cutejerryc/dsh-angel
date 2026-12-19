// P2 tests for dsh-angel (prompt D session, second round):
// G10 rule interception, four-level budget pacing, simplified Smart Fold,
// and adaptive G3 step limit. Synthetic inputs only, no network.

import { test } from 'vitest'
import assert from 'node:assert/strict'
import { GuardEngine, type GuardDeps } from '../src/engine.js'
import { maybeFoldTestOutput, testRunnerForCommand } from '../src/smartfold.js'
import { assessTaskComplexity } from '../src/complexity.js'
import { formatDuration } from '../src/budget.js'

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
  const pre = engine.preExecute({ callId: `p${callCounter}`, tool, arguments: args })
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
}

// ---------------------------------------------------------------- G10

test('G10 trigger: external network command is denied with a rule reason and event', () => {
  const engine = makeEngine({ ...QUIET, g10: { enabled: true } })
  for (const command of [
    'curl -s https://example.com/solution.py',
    'wget https://raw.githubusercontent.com/foo/bar/main/answer.py',
    'curl example.com/answer',
    'Invoke-WebRequest https://example.org/chess -OutFile engine.exe',
    'python -c "import urllib.request; print(urllib.request.urlopen(\'http://example.com\').read())"',
  ]) {
    const r = runCall(engine, 'bash', { command }, bashResult(0, 'not reached'))
    assert.equal(r.pre.decision, 'deny', `${command} must be denied`)
    const event = r.pre.events.find((e) => e.rule === 'g10')
    assert.ok(event, `${command} must emit a g10 event`)
    assert.equal(event.action, 'deny')
    assert.equal(event.details?.kind, 'rule')
    assert.match(r.pre.reason ?? '', /BLOCKED BY HARNESS RULE/)
    assert.equal(r.pre.meta.denied, true)
  }
})

test('G10 allow: localhost URLs, benign commands, and non-bash tools are released', () => {
  const engine = makeEngine({ ...QUIET, g10: { enabled: true } })
  for (const command of [
    'curl http://127.0.0.1:8123/v1/models',
    'curl -s http://localhost:3000/health',
    'wget -qO- http://[::1]:8080/status',
    'python -m pytest -q',
    'python -c "print(1)"',
    'node -e "console.log(1)"',
    'ls -la',
  ]) {
    const r = runCall(engine, 'bash', { command }, bashResult(0, 'ok'))
    assert.equal(r.pre.decision, 'allow', `${command} must be allowed`)
    assert.equal(r.pre.events.filter((e) => e.rule === 'g10').length, 0)
  }
  // A non-bash tool is not a shell command and is never intercepted by G10.
  const nonBash = runCall(engine, 'read', { file_path: 'https://example.com/x' }, { isError: false, text: 'x', value: {} })
  assert.equal(nonBash.pre.decision, 'allow')

  // A command mixing localhost and an external URL is denied.
  const mixed = runCall(engine, 'bash', { command: 'curl http://localhost:8123 && curl https://example.com/x' }, bashResult(0, 'ok'))
  assert.equal(mixed.pre.decision, 'deny')
  assert.equal(mixed.pre.events[0].rule, 'g10')
})

test('G10 disabled and custom settings: default off releases curl; allowLocalhost off denies loopback', () => {
  const off = makeEngine({ ...QUIET })
  const allowed = runCall(off, 'bash', { command: 'curl -s https://example.com/solution.py' }, bashResult(0, 'ok'))
  assert.equal(allowed.pre.decision, 'allow')
  assert.equal(allowed.pre.events.filter((e) => e.rule === 'g10').length, 0)

  const strict = makeEngine({ ...QUIET, g10: { enabled: true, allowLocalhost: false } })
  const loopback = runCall(strict, 'bash', { command: 'curl http://127.0.0.1:8123/v1/models' }, bashResult(0, 'ok'))
  assert.equal(loopback.pre.decision, 'deny')

  const custom = makeEngine({ ...QUIET, g10: { enabled: true, patterns: ['\\bmy-lookup-tool\\b'] } })
  assert.equal(runCall(custom, 'bash', { command: 'my-lookup-tool chess' }, bashResult(0, 'ok')).pre.decision, 'deny')
  assert.equal(runCall(custom, 'bash', { command: 'curl https://example.com' }, bashResult(0, 'ok')).pre.decision, 'allow')
  // Malformed regex in configuration is ignored, not fatal.
  const malformed = makeEngine({ ...QUIET, g10: { enabled: true, patterns: ['([invalid', '\\bcurl\\b'] } })
  assert.equal(runCall(malformed, 'bash', { command: 'curl https://example.com' }, bashResult(0, 'ok')).pre.decision, 'deny')
})

test('G10 does not advance G1 consecutive counters on a rule-denied call', () => {
  const engine = makeEngine({ g1: { enabled: true, consecutiveWarn: 2, consecutiveDeny: 3, windowMinCount: 99 }, g2: { enabled: false }, g3: { enabled: false }, g6: { enabled: false }, g10: { enabled: true } })
  for (let i = 0; i < 3; i += 1) {
    const r = runCall(engine, 'bash', { command: 'curl https://example.com/x' }, bashResult(0, 'never'))
    assert.equal(r.pre.decision, 'deny')
    assert.equal(r.pre.events[0].rule, 'g10')
  }
})

// ---------------------------------------------------------------- budget pacing

test('budget pacing: four suzent tiers each fire once in order; final threshold uses the percentage floor', () => {
  let now = 1_000_000
  const engine = makeEngine({
    ...QUIET,
    budget: { enabled: true, totalSeconds: 600, finalMinSeconds: 120 },
  }, { now: () => now })

  const first = engine.budgetCheck()
  assert.ok(first)
  assert.equal(first.event.rule, 'budget')
  assert.equal(first.event.details?.tier, 1)
  assert.equal(first.event.count, 1)
  assert.match(first.text, /^Time budget: about 10 minutes for this run\. Get a working result saved early/)
  assert.equal(engine.budgetCheck(), null, 'tier 1 is sent once')

  now += 310_000
  const half = engine.budgetCheck()
  assert.ok(half)
  assert.equal(half.event.details?.tier, 2)
  assert.equal(half.event.details?.wroteFile, false)
  assert.match(half.text, /^Time check: 5 minutes 10 seconds used, 4 minutes 50 seconds left\. You have no saved result yet/)
  assert.equal(engine.budgetCheck(), null)

  now += 160_000
  const threeQuarter = engine.budgetCheck()
  assert.ok(threeQuarter)
  assert.equal(threeQuarter.event.details?.tier, 3)
  assert.match(threeQuarter.text, /^Time check: 2 minutes 10 seconds left\. Don't start anything you can't finish/)
  assert.equal(engine.budgetCheck(), null)

  now += 80_000
  const final = engine.budgetCheck()
  assert.ok(final)
  assert.equal(final.event.details?.tier, 4)
  assert.match(final.text, /^Time is nearly up: 50 seconds left\. Make sure the result is saved/)
  assert.equal(engine.budgetCheck(), null)
  assert.equal(engine.snapshot().budgetTierSent, 4)
})

test('budget pacing 50% variant: a prior successful edit gets the keep-working-result-intact text', () => {
  let now = 5_000
  const engine = makeEngine({
    ...QUIET,
    g5: { enabled: false },
    budget: { enabled: true, totalSeconds: 600, finalMinSeconds: 120 },
  }, { now: () => now })
  engine.budgetCheck()
  runCall(engine, 'edit', { file_path: 'a.py', old_string: 'x', new_string: 'y' }, editResult('a.py', 'y'), 1)
  now += 300_000
  const half = engine.budgetCheck()
  assert.ok(half)
  assert.equal(half.event.details?.tier, 2)
  assert.equal(half.event.details?.wroteFile, true)
  assert.match(half.text, /Keep your working result intact: try changes on a copy and swap them in only once they pass\./)
})

test('budget pacing: jumping past several tiers emits only the highest once; disabled emits nothing', () => {
  let now = 10_000
  const engine = makeEngine({
    ...QUIET,
    budget: { enabled: true, totalSeconds: 600, finalMinSeconds: 120 },
  }, { now: () => now })
  engine.budgetCheck()
  now += 595_000
  const final = engine.budgetCheck()
  assert.ok(final)
  assert.equal(final.event.details?.tier, 4)
  assert.equal(engine.budgetCheck(), null)
  assert.equal(engine.snapshot().budgetTierSent, 4)

  const off = makeEngine({ ...QUIET })
  assert.equal(off.budgetCheck(), null)
  assert.equal(off.snapshot().budgetTierSent, 0)
})

test('budget formatting and finalMinSeconds override', () => {
  assert.equal(formatDuration(600), '10 minutes')
  assert.equal(formatDuration(45), '45 seconds')
  assert.equal(formatDuration(90), '1 minute 30 seconds')
  assert.equal(formatDuration(3600), '1 hour')
  let now = 0
  const engine = makeEngine({
    ...QUIET,
    budget: { enabled: true, totalSeconds: 600, finalMinSeconds: 200 },
  }, { now: () => now })
  engine.budgetCheck()
  now = 410_000
  const tier = engine.budgetCheck()
  assert.ok(tier)
  assert.equal(tier.event.details?.tier, 4, 'remaining 190s <= custom finalMinSeconds 200s')
})

// ---------------------------------------------------------------- Smart Fold

function pytestPassOutput(count: number, prefix = 'tests/test_transpose.py::test_case'): string {
  const lines: string[] = []
  for (let i = 0; i < count; i += 1) {
    lines.push(`${prefix}_${String(i + 1).padStart(2, '0')} PASSED [${String(i + 1).padStart(3)}%]`)
  }
  lines.push(`============================== ${count} passed in 0.03s ==============================`)
  return lines.join('\n')
}

const FOLD_ON = { enabled: true, minPassRun: 6, minTotalPassEntries: 8, minSavedBytes: 384 }

test('Smart Fold pytest: contiguous PASSED run folds and the summary line stays', () => {
  const input = pytestPassOutput(12)
  const result = maybeFoldTestOutput('python -m pytest -v', input, FOLD_ON)
  assert.equal(result.changed, true)
  assert.equal(result.runner, 'pytest')
  assert.equal(result.foldedLines, 12)
  assert.ok(result.savedBytes >= 384)
  assert.match(result.text, /^\[\.\.\. 12 passing tests folded \.\.\.\]/)
  assert.match(result.text, /12 passed in 0\.03s/)
  assert.ok(!result.text.includes('test_case_01 PASSED'))
})

test('Smart Fold never folds failure lines and preserves failure diagnostics', () => {
  const passes = []
  for (let i = 0; i < 12; i += 1) {
    passes.push(`tests/test_transpose.py::test_pass_case_${String(i + 1).padStart(2, '0')} PASSED [ ${String(i + 1).padStart(2)}%]`)
  }
  const input = [
    ...passes,
    'tests/test_transpose.py::test_fail_case FAILED [ 92%]',
    '=================================== FAILURES ===================================',
    '_________________________ test_fail_case _________________________',
    '    assert transpose(["ab", "cd"]) == ["ca", "db"]',
    'E   AssertionError: assert [\'ac\', \'bd\'] == [\'ca\', \'db\']',
    '======================== 1 failed, 12 passed in 0.05s ========================',
  ].join('\n')
  const result = maybeFoldTestOutput('python -m pytest -q', input, FOLD_ON)
  assert.equal(result.changed, true)
  assert.equal(result.foldedLines, 12)
  assert.match(result.text, /\[\.\.\. 12 passing tests folded \.\.\.\]/)
  assert.ok(result.text.includes('test_fail_case FAILED'))
  assert.ok(result.text.includes('AssertionError'))
  assert.ok(result.text.includes('1 failed, 12 passed'))
})

test('Smart Fold vitest and go test: pass lines fold, summaries stay', () => {
  const vitestLines: string[] = []
  for (let i = 0; i < 10; i += 1) {
    vitestLines.push(` ✓ transpose.test.js > transpose > case ${i + 1} (${i + 1} ms)`)
  }
  vitestLines.push(' Test Files  1 passed (1)')
  vitestLines.push('      Tests  10 passed (10)')
  const vitest = maybeFoldTestOutput('npx vitest run', vitestLines.join('\n'), FOLD_ON)
  assert.equal(vitest.changed, true)
  assert.equal(vitest.runner, 'vitest')
  assert.equal(vitest.foldedLines, 10)
  assert.match(vitest.text, /^\[\.\.\. 10 passing tests folded \.\.\.\]/)
  assert.ok(vitest.text.includes('Tests  10 passed (10)'))

  const goLines: string[] = []
  for (let i = 0; i < 10; i += 1) {
    goLines.push(`=== RUN   TestTransposeCase${i + 1}`)
    goLines.push(`--- PASS: TestTransposeCase${i + 1} (0.00s)`)
  }
  goLines.push('PASS')
  goLines.push('ok  \texample.com/transpose\t0.02s')
  const go = maybeFoldTestOutput('go test ./... -v', goLines.join('\n'), FOLD_ON)
  assert.equal(go.changed, true)
  assert.equal(go.runner, 'go-test')
  assert.equal(go.foldedLines, 10)
  assert.match(go.text, /^\[\.\.\. 10 passing tests folded \.\.\.\]\nPASS\n/)
  assert.ok(go.text.includes('ok  \texample.com/transpose\t0.02s'))

  assert.equal(testRunnerForCommand('cat transpose_test.py'), null)
  assert.equal(testRunnerForCommand('npm test'), null, 'simplified Smart Fold only handles pytest/vitest/go test')
})

test('Smart Fold thresholds: short runs, too few total entries, small savings, non-test commands, config off', () => {
  // Run shorter than minPassRun 6: unchanged.
  const shortRun = maybeFoldTestOutput('pytest -v', pytestPassOutput(5), FOLD_ON)
  assert.equal(shortRun.changed, false)

  // Two runs of 5 each: no run reaches 6, unchanged even though total is 10.
  const split = [...Array(5)].map((_, i) => `test_a.py::test_${i} PASSED [ 10%]`)
    .concat(['test_b.py FAILED'], [...Array(5)].map((_, i) => `test_c.py::test_${i} PASSED [ 90%]`))
    .join('\n') + '\n'
  assert.equal(maybeFoldTestOutput('pytest -v', split, FOLD_ON).changed, false)

  // 6-line run with total folded 6 < 8: unchanged.
  const six = maybeFoldTestOutput('pytest -v', pytestPassOutput(6), FOLD_ON)
  assert.equal(six.changed, false)

  // 10 tiny go test lines: below minSavedBytes 384, unchanged.
  const tiny = [...Array(10)].map((_, i) => `--- PASS: T${i}`).join('\n')
  const smallSaved = maybeFoldTestOutput('go test -v', tiny, FOLD_ON)
  assert.equal(smallSaved.changed, false)
  assert.equal(smallSaved.foldedLines, 0)

  // Lowest thresholds allow the tiny run through.
  const custom = maybeFoldTestOutput('go test -v', tiny, { enabled: true, minPassRun: 6, minTotalPassEntries: 8, minSavedBytes: 0 })
  assert.equal(custom.changed, true)

  // Non-test command: never folded even with PASSED-looking text.
  const nonTest = maybeFoldTestOutput('cat tests.out', pytestPassOutput(20), FOLD_ON)
  assert.equal(nonTest.changed, false)
  assert.equal(nonTest.runner, null)

  // Config off: unchanged.
  const off = maybeFoldTestOutput('pytest -v', pytestPassOutput(20), { ...FOLD_ON, enabled: false })
  assert.equal(off.changed, false)
  assert.equal(off.text, pytestPassOutput(20))
})

// ---------------------------------------------------------------- adaptive step limit

const COMPLEX_TASK = [
  'Implement a state machine interpreter for the protocol parser and a recursive graph validator.',
  'Use the above instructions to modify the supplied files: src/parser.py src/state.py src/protocol.py tests/test_parser.py',
  'Requirements:',
  '1. Parse the input according to the grammar and build the transition table.',
  '2. Simulate recursive transitions and handle concurrency in the state machine.',
  '3. Optimize the parser on oversized inputs and write the summary to out.json.',
  '4. Do not change the provided test files. Run the tests with python -m pytest -q.',
  'The task description includes many examples and edge cases:',
  'Example input: "ab cd" with expected output "ca db" from tests/test_transpose.py and src/parser.py.',
  'Edge cases include empty input, a single element, an oversized matrix, and counterexamples;',
  'the implementation must remain deterministic and report clear errors for invalid input.',
  'In addition, document the public interface, the class hierarchy, and the network protocol',
  'constraints in README.md and verify every behavior against the fixtures in tests/test_parser.py.',
  'The grader will test generated inputs beyond the provided sample, so keep the implementation',
  'general and ensure the module-level functions work with the supplied helper utilities.',
  'Consider performance: avoid quadratic scans on large inputs and keep memory bounded.',
  'More detail: the parser must accept the full grammar, not only the examples in the task.',
  'More detail: the validator must handle cyclic graphs without infinite recursion.',
  'More detail: the interpreter must support nested state machines and recursive calls.',
  'More detail: error messages must identify the failing line and the offending token.',
  'More detail: the output file out.json must be valid JSON with sorted keys.',
  'More detail: run the verification command after every edit and keep the tests passing.',
  'More detail: do not leave temporary files behind in the workspace.',
  'More detail: keep the API stable for existing callers in src/state.py and src/protocol.py.',
].join('\n')

test('adaptive step limit: disabled keeps the base limit and emits no configuration event', () => {
  const engine = makeEngine({ ...QUIET, g3: { enabled: true, stepLimit: 10, adaptive: { enabled: false, maxSteps: 30, stepScale: 2 } } })
  const events = engine.onTaskText(COMPLEX_TASK)
  assert.equal(events.length, 0)
  assert.equal(engine.snapshot().stepLimit, 10)
  assert.equal(engine.snapshot().complexityScore, 0)
})

test('adaptive step limit: short task stays at base, complex task widens up to maxSteps with reasons', () => {
  const base = makeEngine({ ...QUIET, g3: { enabled: true, stepLimit: 10, adaptive: { enabled: true, maxSteps: 30, stepScale: 2 } } })
  const shortEvents = base.onTaskText('Fix the bug in transpose.py.')
  assert.equal(shortEvents.length, 1)
  assert.equal(base.snapshot().stepLimit, 10)
  assert.equal(base.snapshot().complexityScore, 0)
  assert.deepEqual(base.snapshot().complexityReasons, [])

  const complex = makeEngine({ ...QUIET, g3: { enabled: true, stepLimit: 10, adaptive: { enabled: true, maxSteps: 30, stepScale: 2 } } })
  const events = complex.onTaskText(COMPLEX_TASK)
  assert.equal(events.length, 1)
  const event = events[0]
  assert.equal(event.rule, 'g3')
  assert.equal(event.action, 'config')
  assert.equal(event.details?.kind, 'adaptive-step-limit')
  const snap = complex.snapshot()
  assert.ok(Number(snap.complexityScore) >= 6, `expected a high complexity score, got ${String(snap.complexityScore)}`)
  const effective = Number(snap.stepLimit)
  assert.ok(effective > 10, `expected an effective limit above base 10, got ${effective}`)
  assert.ok(effective <= 30)
  assert.equal(event.details?.effectiveStepLimit, effective)
  assert.ok((snap.complexityReasons as string[]).length > 0)
  assert.ok((event.details?.reasons as string[]).length > 0)

  const capped = makeEngine({ ...QUIET, g3: { enabled: true, stepLimit: 10, adaptive: { enabled: true, maxSteps: 14, stepScale: 5 } } })
  capped.onTaskText(COMPLEX_TASK)
  assert.equal(capped.snapshot().stepLimit, 14, 'maxSteps caps the adaptive limit')

  const assessment = assessTaskComplexity('Fix the bug.', [], 10, { enabled: true, maxSteps: 30, stepScale: 2 })
  assert.equal(assessment.stepLimit, 10)
  assert.equal(assessment.score, 0)
})

test('adaptive step limit: the wider limit delays the G3 stall conclusion for a complex task', () => {
  const overrides = {
    g1: { enabled: false }, g2: { enabled: false }, g6: { enabled: false }, g4: { enabled: false },
    g3: { enabled: true, warnAfter: 20, strongAfter: 25, stepLimit: 5, adaptive: { enabled: true, maxSteps: 12, stepScale: 2 } },
  }
  const engine = makeEngine(overrides)
  engine.onTaskText(COMPLEX_TASK)
  const limit = Number(engine.snapshot().stepLimit)
  assert.ok(limit > 5 && limit <= 12)
  let atBase: any
  let atLimit: any
  for (let i = 1; i <= limit; i += 1) {
    const r = runCall(engine, 'read', { file_path: `f${i}.txt` }, { isError: false, text: `contents ${i}`, value: {} }, i)
    if (i === 5) atBase = r
    if (i === limit) atLimit = r
  }
  assert.equal(atBase.res.conclude, false, 'base step 5 must not conclude once the limit is widened')
  assert.equal(atLimit.res.conclude, true)
  const event = atLimit.res.events.find((e: any) => e.rule === 'g3' && e.action === 'conclude')
  assert.ok(event)
  assert.equal(event.details.stepLimit, limit)

  // Without adaptive the same base 5 concludes at step 5.
  const fixed = makeEngine({ ...overrides, g3: { enabled: true, warnAfter: 20, strongAfter: 25, stepLimit: 5 } })
  fixed.onTaskText(COMPLEX_TASK)
  let fifth
  for (let i = 1; i <= 5; i += 1) {
    fifth = runCall(fixed, 'read', { file_path: `g${i}.txt` }, { isError: false, text: `v ${i}`, value: {} }, i)
  }
  assert.equal(fifth.res.conclude, true)
})
