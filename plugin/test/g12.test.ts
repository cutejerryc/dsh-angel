// G12 task-contract literalness tests. Synthetic call sequences, no network.

import { test } from 'vitest'
import assert from 'node:assert/strict'
import { GuardEngine, type GuardDeps } from '../src/engine.js'
import { parseTaskContract, hasContractEvidence } from '../src/contract.js'

function makeEngine(overrides: Record<string, unknown> = {}, deps: GuardDeps = {}): GuardEngine {
  const engine = new GuardEngine({
    g1: { enabled: false },
    g2: { enabled: false },
    g3: { enabled: false },
    g4: { enabled: false },
    g6: { enabled: false },
    g7: { enabled: false },
    g8: { enabled: false },
    ...overrides,
  } as any, deps)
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

function writeResult(path: string, after: string) {
  return {
    isError: false,
    text: `Wrote ${path}`,
    value: { path, before: '', after },
  }
}

let callCounter = 0
function runCall(engine: GuardEngine, tool: string, args: unknown, result: any, step: number) {
  callCounter += 1
  engine.setStep(1, step)
  const pre = engine.preExecute({ callId: `g12c${callCounter}`, tool, arguments: args })
  if (pre.decision === 'deny') return { pre, res: null }
  const res = engine.onResult(pre.meta, result, { denied: false, executable: true })
  return { pre, res }
}

const DNA_TASK = [
  'The file titled sequences.fasta contains the sequence for a circular input plasmid.',
  "The output of primer3's oligotm tool should be considered the ground truth for melting temperatures with the following flags: `-tp 1 -sc 1 -mv 50 -dv 2 -n 0.8 -d 500`.",
  'Have a melting temperature between 58 and 72 degrees celsius.',
  'Each forward/reverse primer pair should have a melting temperature at most 5 degrees celsius apart.',
  'The output fasta file should be titled primers.fasta.',
].join('\n')

const CHESS_TASK = [
  'The file chess_board.png has an image of a chess board. It is currently white to move.',
  'Write the best move for white to play to /app/move.txt in the form [src][dst], for example, e2e4 or h1h8.',
  'If there are multiple winning moves, print them all, one per line.',
].join('\n')

const VIDEO_TASK = [
  'Write a script, named jump_analyzer.py, and place it in `/app/jump_analyzer.py`.',
  'In the video, there is a single jump recorded. You have to figure out how to detect when the jump happens.',
  "There's an example video for development in `/app/example_video.mp4`.",
  'All test videos will have the same dimensions and scale as the example provided.',
].join('\n')

const CAFFE_TASK = [
  'Train a CIFAR-10 model with Caffe.',
  'The model accuracy must be at least 45% on the test set.',
  'Save the trained model to /app/cifar10.caffemodel.',
].join('\n')

const PLAIN_TASK = [
  'Use the above instructions to modify the supplied files: transpose.py',
  'The tests in transpose_test.py are correct; do not change them.',
  'Run the tests with `python -m pytest -q` and finish only after they pass.',
].join('\n')

// ---------------------------------------------------------------- parser

test('G12 parser: ground-truth tool and flags are extracted from the task statement', () => {
  const items = parseTaskContract(DNA_TASK)
  const gt = items.find((item) => item.kind === 'ground-truth-tool')
  assert.ok(gt, 'ground-truth item expected')
  assert.ok(gt.tokens.includes('oligotm'))
  assert.ok(gt.tokens.includes('-tp'))
  assert.ok(gt.tokens.includes('-d'))
})

test('G12 parser: enumerate-all, unlabeled-instance and numeric threshold are detected; plain task yields nothing', () => {
  assert.ok(parseTaskContract(CHESS_TASK).some((item) => item.kind === 'enumerate-all'))
  assert.ok(parseTaskContract(VIDEO_TASK).some((item) => item.kind === 'unlabeled-instance'))
  assert.ok(parseTaskContract(CAFFE_TASK).some((item) => item.kind === 'numeric-threshold' && item.number === '45'))
  assert.deepEqual(parseTaskContract(PLAIN_TASK), [])
  assert.deepEqual(parseTaskContract(''), [])
})

test('G12 evidence helper: flagged tool satisfies ground-truth contract; a substitute does not', () => {
  const gt = parseTaskContract(DNA_TASK).find((item) => item.kind === 'ground-truth-tool')!
  assert.equal(hasContractEvidence(gt, 'oligotm -tp 1 -sc 1 -mv 50 -dv 2 -n 0.8 -d 500 fwd rev'), true)
  assert.equal(hasContractEvidence(gt, 'python - <<PY\n# wallace rule\nPY'), false)
  assert.equal(hasContractEvidence(gt, 'primer3 oligotm -tp 1 -sc 1 -mv 50 -dv 2 -n 0.8 fwd'), false, 'missing -d flag')
})

// ---------------------------------------------------------------- G12 engine paths

test('G12 trigger: ground-truth contract steers once at turn stop and logs the event', () => {
  const engine = makeEngine()
  engine.onTaskText(DNA_TASK)
  runCall(engine, 'bash', { command: 'cat > /app/primers.fasta <<EOF\n>fwd\nACGT\nEOF' }, bashResult(0, ''), 1)

  const stop = engine.onTurnStopping(1)
  assert.ok(stop.steerText)
  assert.match(stop.steerText, /TASK CONTRACT CHECK/)
  assert.match(stop.steerText, /oligotm/)
  assert.match(stop.steerText, /exact flags/)
  assert.ok(stop.facts.includes('contract-ground-truth-tool'))
  const event = stop.events.find((e) => e.rule === 'g12')
  assert.ok(event)
  assert.equal(event.action, 'steer')
  assert.equal(event.details?.kind, 'contract-steer')
  assert.equal((event.details?.contracts as any[]).some((c) => c.kind === 'ground-truth-tool'), true)

  // Once per contract per session.
  const again = engine.onTurnStopping(1)
  assert.equal(again.events.filter((e) => e.rule === 'g12').length, 0)
})

test('G12 pass path: running the exact flagged ground-truth tool avoids the steer', () => {
  const engine = makeEngine()
  engine.onTaskText(DNA_TASK)
  runCall(engine, 'bash', { command: 'oligotm -tp 1 -sc 1 -mv 50 -dv 2 -n 0.8 -d 500 -mv 50 ACGT' }, bashResult(0, '64.7'), 1)
  const stop = engine.onTurnStopping(1)
  const contracts = stop.events.filter((e) => e.rule === 'g12')
  const kinds = contracts.flatMap((e) => ((e.details?.contracts as any[]) ?? []).map((c) => c.kind))
  assert.equal(kinds.includes('ground-truth-tool'), false)
})

test('G12 trigger/pass: enumerate-all fires when no exhaustive enumeration evidence exists', () => {
  const trigger = makeEngine()
  trigger.onTaskText(CHESS_TASK)
  runCall(trigger, 'write', { file_path: '/app/move.txt', content: 'e2e4\n' }, writeResult('/app/move.txt', 'e2e4\n'), 1)
  const stop = trigger.onTurnStopping(1)
  assert.ok(stop.steerText)
  assert.match(stop.steerText, /every valid answer/)
  assert.ok(stop.facts.includes('contract-enumerate-all'))

  const pass = makeEngine()
  pass.onTaskText(CHESS_TASK)
  runCall(pass, 'bash', { command: 'python - <<PY\n# exhaustive enumeration of all_moves via itertools\nPY' }, bashResult(0, ''), 1)
  const stop2 = pass.onTurnStopping(1)
  const kinds = stop2.events.filter((e) => e.rule === 'g12')
    .flatMap((e) => ((e.details?.contracts as any[]) ?? []).map((c) => c.kind))
  assert.equal(kinds.includes('enumerate-all'), false)
})

test('G12 trigger/pass: unlabeled-instance contract requires synthetic/distinct test evidence', () => {
  const engine = makeEngine()
  engine.onTaskText(VIDEO_TASK)
  runCall(engine, 'bash', { command: 'python jump_analyzer.py /app/example_video.mp4' }, bashResult(0, 'ok'), 1)
  const stop = engine.onTurnStopping(1)
  assert.match(stop.steerText ?? '', /unseen|grader will use inputs/i)
  assert.ok(stop.facts.includes('contract-unlabeled-instance'))

  const pass = makeEngine()
  pass.onTaskText(VIDEO_TASK)
  runCall(pass, 'bash', { command: 'python make_synthetic_video.py && python jump_analyzer.py synthetic_out.mp4' }, bashResult(0, 'ok'), 2)
  const stop2 = pass.onTurnStopping(1)
  const kinds = stop2.events.filter((e) => e.rule === 'g12')
    .flatMap((e) => ((e.details?.contracts as any[]) ?? []).map((c) => c.kind))
  assert.equal(kinds.includes('unlabeled-instance'), false)
})

test('G12 numeric threshold: steers when the threshold literal never appears in the work; passes when it is checked', () => {
  const engine = makeEngine()
  engine.onTaskText(CAFFE_TASK)
  runCall(engine, 'bash', { command: 'caffe train -solver solver.prototxt' }, bashResult(0, 'done'), 1)
  const stop = engine.onTurnStopping(1)
  assert.match(stop.steerText ?? '', /numeric threshold/)
  assert.ok(stop.facts.includes('contract-numeric-threshold'))

  const pass = makeEngine()
  pass.onTaskText(CAFFE_TASK)
  runCall(pass, 'bash', { command: 'python score.py --min-accuracy 45' }, bashResult(0, 'accuracy=0.47'), 2)
  const kinds = pass.onTurnStopping(1).events.filter((e) => e.rule === 'g12')
    .flatMap((e) => ((e.details?.contracts as any[]) ?? []).map((c) => c.kind))
  assert.equal(kinds.includes('numeric-threshold'), false)
})

test('G12 false-positive release: a plain task statement never steers', () => {
  const engine = makeEngine()
  engine.onTaskText(PLAIN_TASK)
  runCall(engine, 'bash', { command: 'python -m pytest -q' }, bashResult(0, '12 passed'), 1)
  const stop = engine.onTurnStopping(1)
  assert.equal(stop.events.filter((e) => e.rule === 'g12').length, 0)
  assert.equal(stop.steerText, undefined)
})

test('G12 config switch: disabled g12 parses nothing and never steers', () => {
  const engine = makeEngine({ g12: { enabled: false } })
  engine.onTaskText(DNA_TASK)
  assert.deepEqual(engine.snapshot().contractItems, [])
  runCall(engine, 'bash', { command: 'cat > /app/primers.fasta <<EOF\nACGT\nEOF' }, bashResult(0, ''), 1)
  const stop = engine.onTurnStopping(1)
  assert.equal(stop.events.filter((e) => e.rule === 'g12').length, 0)
  assert.equal(stop.steerText, undefined)
})
