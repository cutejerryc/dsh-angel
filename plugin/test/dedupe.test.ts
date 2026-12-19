// P2 alternative accepted by the prompt: tail-only same-result receipting for
// read-only tools. The full first copy stays in history, only new duplicated
// tail results are replaced with a short receipt.

import { test } from 'vitest'
import assert from 'node:assert/strict'
import { GuardEngine } from '../src/engine.js'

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

const counter = { n: 0 }
function readCall(engine: GuardEngine, tool: string, args: unknown, text: string, step: number) {
  counter.n += 1
  engine.setStep(1, step)
  const pre = engine.preExecute({ callId: `dedupe-${counter.n}`, tool, arguments: args })
  assert.equal(pre.decision, 'allow')
  return engine.onResult(pre.meta, { isError: false, text, value: {} }, { denied: false, executable: true })
}

const BODY = 'line of read-only output\n'.repeat(20)

test('dedupe trigger: the third identical read-only >=200B result becomes a receipt; earlier copies stay intact', () => {
  const engine = makeEngine({ contextDedupe: { enabled: true, minBytes: 200, minRepeats: 3 } })
  const first = readCall(engine, 'read', { file_path: 'a.py' }, BODY, 1)
  const second = readCall(engine, 'read', { file_path: 'a.py' }, BODY, 2)
  const third = readCall(engine, 'read', { file_path: 'a.py' }, BODY, 3)
  assert.equal(first.dedupe, undefined)
  assert.equal(second.dedupe, undefined)
  assert.ok(third.dedupe)
  assert.match(third.dedupe?.text ?? '', /Same read-only result as call #1/)
  assert.match(third.dedupe?.text ?? '', /not new evidence/)
  assert.ok((third.dedupe?.savedBytes ?? 0) > 0)
  const ev = third.events.find((e) => e.rule === 'dedupe')
  assert.ok(ev)
  assert.equal(ev?.action, 'fold')
  assert.equal(ev?.details?.kind, 'duplicate-read-result')
  assert.equal(ev?.details?.occurrences, 3)
  assert.equal(ev?.details?.firstSeq, 1)

  const fourth = readCall(engine, 'read', { file_path: 'a.py' }, BODY, 4)
  assert.ok(fourth.dedupe)
  assert.match(fourth.dedupe?.text ?? '', /seen 4x/)
})

test('dedupe false-positive release: small results, changed content, errors and non-read-only tools are kept', () => {
  const engine = makeEngine({ contextDedupe: { enabled: true, minBytes: 200, minRepeats: 3 } })
  for (let i = 1; i <= 4; i += 1) assert.equal(readCall(engine, 'read', { file_path: 'small' }, 'tiny', i).dedupe, undefined)
  readCall(engine, 'read', { file_path: 'a' }, BODY, 5)
  readCall(engine, 'read', { file_path: 'a' }, BODY, 6)
  const changed = readCall(engine, 'read', { file_path: 'a' }, BODY + 'one more line\n', 7)
  assert.equal(changed.dedupe, undefined)
  const third = readCall(engine, 'read', { file_path: 'a' }, BODY, 8)
  assert.ok(third.dedupe, 'the unchanged content bucket still reaches its third occurrence')

  const bashEngine = makeEngine({ contextDedupe: { enabled: true, minBytes: 200, minRepeats: 3 } })
  for (let i = 1; i <= 4; i += 1) {
    const res = readCall(bashEngine, 'bash', { command: 'echo hello' }, BODY, i)
    assert.equal(res.dedupe, undefined)
  }

  const errorEngine = makeEngine({ contextDedupe: { enabled: true, minBytes: 200, minRepeats: 3 } })
  for (let i = 1; i <= 4; i += 1) {
    errorEngine.setStep(1, i)
    const pre = errorEngine.preExecute({ callId: `err-${i}`, tool: 'read', arguments: { file_path: 'missing' } })
    const res = errorEngine.onResult(pre.meta, { isError: true, text: BODY, value: {} }, { denied: false, executable: true })
    assert.equal(res.dedupe, undefined)
  }
})

test('dedupe config switch: disabled leaves repeated read-only results untouched', () => {
  const engine = makeEngine({ contextDedupe: { enabled: false, minBytes: 200, minRepeats: 3 } })
  for (let i = 1; i <= 4; i += 1) assert.equal(readCall(engine, 'read', { file_path: 'a' }, BODY, i).dedupe, undefined)
})

test('dedupe minRepeats threshold is configurable', () => {
  const engine = makeEngine({ contextDedupe: { enabled: true, minBytes: 200, minRepeats: 2 } })
  assert.equal(readCall(engine, 'grep', { pattern: 'x' }, BODY, 1).dedupe, undefined)
  const second = readCall(engine, 'grep', { pattern: 'x' }, BODY, 2)
  assert.ok(second.dedupe)
  assert.match(second.dedupe?.text ?? '', /grep, step 1/)
})
