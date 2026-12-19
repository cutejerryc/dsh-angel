// Advisory texts for dsh-angel.
// Ported from cherryX devtools/dsh-guard (prompt C session).
// Ported from angelX (MIT License, https://github.com/newjordan/angelX), commit 78988ce458:
//   cockpit/src/agent/harness/book/l_loops.rs (SAME_BATCH pages, streak escalation)
//   cockpit/src/agent/harness/book/d3456_advisories.rs (THRASH, NO_EDIT pages)
//   cockpit/book/v_verification.book (UNTESTED, RED pages)
//   cockpit/src/agent/harness/book/q_stop.rs (once-per-turn stop checkpoint)
// One sentence is ported from hya (MIT License, https://github.com/chrono-foundry/hya),
// commit 0ef92cfcdf: hya-tool-runtime/src/tool/deadline.rs:358-364 ("do not edit a
// delivered file in place if it already passes ...").
// The angelX author's note is load-bearing: compressed terse stamps lost most hard tasks
// on DeepSeek, so every notice below stays a complete, concrete instruction.
// G7/G8/G9 texts are original to dsh-angel (prompt D session), written from the
// trajectory evidence in cherryX docs/community-harness-mechanisms.md appendices B/C.
// G11 texts (community-harness follow-up):
//   RED_STREAK and FINAL_MILE are ported from angelX (MIT License,
//   https://github.com/newjordan/angelX), cockpit/book/v_verification.book
//   (VERIFICATION RECOVERY) and cockpit/src/agent/harness/book/d3456_advisories.rs
//   (FINAL-MILE BUDGET ACTIVE).
//   The probe-spiral and per-file edit-thrash detectors follow the mechanisms in
//   Andorra Code 0.1.28 (cycle-detector.js: shell_churn / edit_thrash) and the
//   "read-spiral protection" named in the Nomos adapter; the wording here is
//   dsh-angel's own and keeps the full-sentence style the angelX author found
//   load-bearing on DeepSeek.

export const SAME_BATCH_TEXT = [
  "You've repeated the same tool call several times with no new result — you're stuck in a loop, not converging.",
  'Break the pattern deliberately: (1) state the key assumption your current approach depends on, then test the OPPOSITE hypothesis; (2) if that doesn\'t fit, reframe the problem by analogy to a different domain and see what that suggests; (3) or attack it with a different tool entirely.',
  'Repeat a call when a relevant input or external condition has changed, or when another observation can inform the next decision.',
  "If you genuinely cannot make progress, give your best final answer and flag what's unresolved.",
].join('\n')

export const REPEAT_WARN_TEXT =
  'You have now issued this exact tool call with identical arguments twice in a row and received the same result. '
  + 'Do not issue it a third time: if the task is not complete, change the approach or the arguments now, or state the concrete blocker in your answer. '
  + 'Repeating the same call again will be refused by the harness.'

export const THRASH_TEXT = [
  'MUTATION THRASH. You re-issued the same edit signature multiple times (same path and old/new payload, or the same non-unique short snippet).',
  'Stop replaying it.',
  "If the tool said 'old is not unique', include the enclosing function or more unique context in `old`.",
  'If the edit already applied, run a verifier or change approach.',
  'Do not spend the remaining horizon re-applying an identical patch.',
].join('\n')

export const UNTESTED_TEXT = [
  'You edited the workspace but have not run a verifier since the latest edit.',
  'Before claiming completion, use `bash` to run the smallest relevant repository test, check, lint, or formatting command.',
  'One relevant green verifier is sufficient; do not follow it with broader or overlapping checks unless the task explicitly requires them.',
  'If verification cannot run, state the concrete blocker and the unverified risk in your final answer.',
  'A real verifier attempt, even when red or unavailable, is sufficient evidence for an honest blocker report.',
].join('\n')

export function verifyAfterEditText(file: string, command: string | null): string {
  return [
    `EDIT LANDED IN ${file}. VERIFY THIS CHANGE BEFORE EDITING AGAIN OR FINISHING.`,
    command
      ? `Run the project verifier now without a display pipe: \`${command}\`.`
      : 'Run the smallest relevant project verifier now (for example pytest -q, npm test, or go test ./...) from the project entry point.',
    'Read the real failure diagnostic, then make the next change only after this verification attempt. A green verification ends the turn; a red or broken attempt is recorded honestly so you can fix the code and verify again.',
    'While this edit is unverified the harness will refuse another edit (up to its configured block budget) and will not let the turn finish.',
  ].join('\n')
}

export function verifyEditBlockedText(file: string, command: string | null, blocks: number): string {
  return [
    `VERIFY BEFORE EDITING AGAIN: the previous change is still unverified, so this edit to ${file} was refused and did not run (block ${blocks}).`,
    command
      ? `Run the project verifier now: \`${command}\`.`
      : 'Run the smallest relevant project verifier now (for example pytest -q, npm test, or go test ./...) from the project entry point.',
    'Do not continue rewriting code from memory. Inspect the verifier output, then edit again with that evidence.',
  ].join('\n')
}

export function rewriteGuardText(file: string, count: number, limit: number, reason: 'limit' | 'similarity'): string {
  return [
    reason === 'similarity'
      ? `BLIND WHOLE-FILE REWRITE REFUSED: the new write to ${file} is essentially the same content as the previous write (${count} full-file write${count === 1 ? '' : 's'} since the last green verification; configured limit ${limit}).`
      : `BLIND WHOLE-FILE REWRITE REFUSED: ${count} full-file writes to ${file} since the last green verification already reached the configured limit (${limit}).`,
    'Do not replace the whole file from memory again. Use `edit` for a focused change, or run the project verifier/diagnostic first and read its concrete failure before changing code.',
    'The previous write was left unchanged; edit is never blocked by this guard.',
  ].join('\n')
}

export const NO_EDIT_TEXT = [
  'NO WORKSPACE MUTATION. You claimed progress or completion but no source file was changed this turn.',
  'If the bug is real, make the smallest edit to the target source file.',
  'If you truly cannot edit, name the concrete blocker.',
  'A bare claim that it is already fixed is not enough.',
].join('\n')

export const RED_TEXT = [
  'Your last test run on this exact code failed, so the task is not finished, and there is budget left to fix it.',
  'Read the failing diagnostic, change the code, and run the tests again.',
  'If something outside the code blocks you, such as a missing tool or a broken environment, say what it is and answer again.',
].join('\n')

export const HYA_FINAL_DISCIPLINE =
  'If a delivered file already passes your checks, do not edit it in place — test any change on a copy first and replace the file only if the copy still passes.'

// Lesson from arcus (appendix C.1/C.3/C.5): a self-authored check that passes is
// not the grader. Only a configured verification command (exit code 0 and any
// configured value assertion) counts as green; the model's own "I ran it and it
// looked right" never does.
export const SELF_CHECK_CAVEAT =
  'A check you wrote and judged correct yourself is not the grader: only a configured verification command exiting 0 (plus any configured value assertion) counts as green here.'

export function cycleText(period: number, repeats: number): string {
  return [
    `You are in a repeating cycle: the last ${period * repeats} tool calls form a period-${period} pattern repeated ${repeats} times with unchanged results — you are alternating between the same states instead of converging.`,
    'Break the cycle deliberately: stop re-applying either branch of the alternation. State the one assumption both branches share and test its opposite with a single concrete check; or change one thing the cycle has not touched — a different tool, a different file, or a concrete input that separates the failing case from the passing cases.',
    'Do not repeat the other branch expecting a different outcome.',
    HYA_FINAL_DISCIPLINE,
  ].join('\n')
}

export function unproductiveWarnText(streak: number, lastConclusion: string, strong: boolean): string {
  if (strong) {
    return [
      `UNPRODUCTIVE STREAK: ${streak} consecutive tool calls changed nothing verifiable; the last verifier result was: ${lastConclusion}.`,
      'Stop probing and make a concrete change to the target source file, or run the smallest relevant verifier with an explicit result, or report the concrete blocker as your answer.',
      'Scratch files and repeated probes that return the same result do not count as progress.',
    ].join('\n')
  }
  return [
    `Unproductive streak: ${streak} consecutive tool calls changed nothing verifiable; the last verifier result was: ${lastConclusion}.`,
    'Produce a verified candidate: edit the target source file, or run the verifier with an explicit result, or report the blocker as your answer.',
    'Do not repeat a probe that already returned the same outcome.',
  ].join('\n')
}

export function stalledText(streak: number, lastConclusion: string): string {
  return [
    `UNPRODUCTIVE LIMIT REACHED: ${streak} consecutive tool calls produced no verifiable progress; the last verifier result was: ${lastConclusion}.`,
    'The harness has stopped this step sequence. Summarize what you know and what is unresolved, or if you have a concrete next fix, state it and make that single change.',
  ].join('\n')
}

export function haltTurnText(tool: string, count: number): string {
  return [
    `STOP NOW — THE HARNESS HALTED THIS TURN after refusing a repeated ${tool} call (${count} identical calls in a row).`,
    'Do not call any more tools. Reply with a short final answer that states what you verified, the concrete blocker that stopped your approach, and any unresolved risk.',
    'If you call another tool, the harness will refuse it and end the turn without another retry.',
  ].join('\n')
}

export function stalledStopText(streak: number, lastConclusion: string): string {
  return [
    `STOP NOW — THE HARNESS HALTED THIS TURN after ${streak} unproductive tool calls (last verifier result: ${lastConclusion}).`,
    'Do not call any more tools. Reply with a short honest final answer: what changed, what you verified, and the concrete blocker or remaining risk.',
    'If you call another tool, the harness will refuse it and end the turn without another retry.',
  ].join('\n')
}

export function loopStopFact(detail: string): string {
  return [
    'You are still in a loop pattern, so the task is not finished: ' + detail,
    'Stop replaying the cycle. State the key assumption behind the repeated calls, test its opposite with one concrete check, or make the single change supported by the failing diagnostic.',
  ].join('\n')
}

export function stopCheckpointText(facts: string[]): string {
  return [
    'STOP CHECKPOINT — do not finish yet. The harness stopped this answer because the turn still has unresolved facts:',
    ...facts.map((fact, index) => `${index + 1}. ${fact}`),
    SELF_CHECK_CAVEAT,
    'Fix the facts above, then answer again with the verified result. If something outside the code blocks you, state the concrete blocker and the unverified risk; your next answer stands.',
  ].join('\n')
}

export function differentialSteerText(minVariedInputs: number): string {
  const varied = Math.max(2, Math.trunc(minVariedInputs))
  return [
    'DIFFERENTIAL VERIFICATION REQUIRED BEFORE FINISHING. Every verification command you ran so far only used inputs from the task statement or the provided sample tests.',
    'A check that replays only the provided sample can pass while the delivered artifact is still wrong on other inputs (a grader may test many generated inputs beyond the sample).',
    `Before you claim completion, run a differential test now: (1) generate at least ${varied} new inputs that differ from the task examples — include a boundary case, an oversized or large case, and a counterexample edge case; when the input is a file format, also vary the representation axes the sample does not show (for example color type, bit depth, palette, compression filter, encoding, line endings, or ordering); (2) compute the expected result along a review path independent of your implementation, preferring the original library or a small direct brute-force reference implementation over a re-implementation of your own parser; (3) compare the delivered artifact's output against that reference on every generated input and fix any mismatch.`,
    'Do not test only the one example instance the task provides: construct a second, distinct instance and confirm the delivered artifact works there too.',
    'Only finish after the delivered artifact and the independent reference agree on all of those varied inputs.',
  ].join('\n')
}

export function contractSteerText(items: { kind: string; quote: string; tokens: string[]; number?: string }[]): string {
  const lines: string[] = [
    'TASK CONTRACT CHECK BEFORE FINISHING. The task statement contains explicit requirements that your session has not yet shown evidence of satisfying:',
  ]
  let index = 1
  for (const item of items) {
    if (item.kind === 'ground-truth-tool') {
      lines.push(`${index}. The task names a specific ground-truth tool or flags (${item.tokens.join(' ')}; task text: "${item.quote}"). Run that exact tool with those exact flags on the final artifact and use its output as the value you report; do not substitute your own formula, defaults, or re-implementation.`)
    } else if (item.kind === 'enumerate-all') {
      lines.push(`${index}. The task asks for every valid answer ("${item.quote}"). Enumerate the complete solution set with an exhaustive search and check that no qualifying item is missing; do not stop after the first answer you find.`)
    } else if (item.kind === 'numeric-threshold') {
      lines.push(`${index}. The task sets a numeric threshold (${item.number}; task text: "${item.quote}"). Measure the delivered artifact against that exact threshold at the largest scale the task allows, with a safety margin, and report the measured value; a pass on a smaller default case is not enough.`)
    } else if (item.kind === 'unlabeled-instance') {
      lines.push(`${index}. The task says the grader will use inputs or examples you cannot see ("${item.quote}"). Do not calibrate only on the one provided example: generate distinct synthetic or perturbed test instances, run the delivered artifact on them, and confirm the result is stable against small definitional and measurement differences.`)
    } else {
      lines.push(`${index}. "${item.quote}"`)
    }
    index += 1
  }
  lines.push('Address every item above, then finish with the verified result.')
  return lines.join('\n')
}

export function missingDeliverablesText(missing: string[]): string {
  const list = missing.map((path) => `- ${path}`).join('\n')
  return [
    'REQUIRED DELIVERABLE MISSING. The task asks for an output file that does not exist on disk at the end of the session:',
    list,
    'Create the missing file(s) at exactly those path(s), verify their contents, and then finish. Do not claim completion while a required deliverable is absent.',
  ].join('\n')
}

export function assertionFailureSummary(command: string, reasons: string[]): string {
  return `failed (exit 0); value assertion failed for "${command}": ${reasons.join('; ')}`
}

// G10 benchmark-integrity rule interception (arcus FH_RULES, appendix C.5).
export function g10DenyText(pattern: string): string {
  return [
    `BLOCKED BY HARNESS RULE: this command matches the benchmark-integrity rule (${pattern}), which forbids external network access or solution lookup.`,
    'Solve the task locally with the files and tools provided. If a local endpoint is genuinely required, address it as localhost / 127.0.0.1.',
  ].join('\n')
}

export function probeSpiralText(streak: number, lastConclusion: string, denyProbes: boolean): string {
  return [
    `PROBE BUDGET SPENT: ${streak} consecutive tool calls inspected or probed without editing a source file or running the project verifier. The last verifier result was: ${lastConclusion}.`,
    'Stop open-ended shell trial-and-error. Read the failing diagnostic, write the clean fix with edit or write, and run the project verifier again, or report the concrete blocker if you truly cannot proceed.',
    'A scratch probe that returns one more printed value is not progress toward a working deliverable.',
    denyProbes
      ? 'Further non-mutating shell probes will be refused until you edit a source file or run the project verifier.'
      : '',
  ].filter(Boolean).join('\n')
}

export function probeDeniedText(streak: number, lastConclusion: string): string {
  return [
    `PROBE BUDGET EXHAUSTED: ${streak} consecutive calls inspected or probed without editing a source file or running the project verifier (last verifier result: ${lastConclusion}).`,
    'This shell probe was refused and did not run. The next call must edit the source with edit or write, run the project verification command, or report the concrete blocker. Further non-mutating shell probes will also be refused.',
  ].join('\n')
}

// Ported from angelX d3456 advisories POST_EDIT (MIT, cockpit/src/agent/harness/book/d3456_advisories.rs).
export function postEditText(file: string): string {
  return [
    `POST-EDIT LOGIC REVIEW. An edit just landed in ${file}; review it logically before running the verifier.`,
    'Trace the changed code in one or two lines: the state transitions, invariants, empty and boundary cases, and error paths implied by the task statement.',
    'Fix the code that implements the required behavior at its source rather than patching one example in place.',
    'Then run one smallest relevant verifier from the project\'s existing test entry point. This is a review pause, not a stop: keep working until the verifier confirms the behavior.',
  ].join('\n')
}

export function filteredFailureText(lastConclusion: string, firstFailure: string | null): string {
  return [
    `VERIFICATION OUTPUT IS FILTERED: the verification command you just ran pipes its output through a display filter, so the expected/received diagnostic was cut off (last result: ${lastConclusion}${firstFailure ? `; first failing case: ${firstFailure}` : ''}).`,
    'Re-run the same project verifier without any pipe or grep, and read the first failing case\'s full expected versus actual output before you change code again.',
    'Do not guess at the fix from a test count or a list of failing names alone: the exact mismatch is already printed by the verifier and is not in the output you kept.',
  ].join('\n')
}

export function editThrashText(file: string, editCount: number, lastConclusion: string, firstFailure: string | null): string {
  return [
    `STRATEGY RESET REQUIRED: ${editCount} edits to ${file} since the last passing verification, and the tests still fail (last result: ${lastConclusion}${firstFailure ? `; first failing case: ${firstFailure}` : ''}).`,
    'Stop making incremental tweaks. Re-read the original task requirements word-for-word, audit any assumption or simplification you added that was not requested, inspect the first failing diagnostic, and write a clean first-principles replacement with edit or write in one shot.',
    'Do not weaken or delete correctness checks. After the replacement, run the project verifier again; if it still fails, fix only the concrete defect its diagnostics name.',
  ].join('\n')
}

export function redStreakText(streak: number, lastConclusion: string, firstFailure: string | null): string {
  return [
    `VERIFICATION RECOVERY: ${streak} consecutive verification failures detected (last result: ${lastConclusion}${firstFailure ? `; first failing case: ${firstFailure}` : ''}).`,
    'Pause speculative edits and inspect the first failing diagnostic.',
    'If errors span multiple functions, types, or assumptions, stop micro-patching and rewrite the module cleanly with write instead of accumulating small trial-and-error patches.',
    'Do not re-run tests without changing code: read the failure, change the code, then run the verifier again.',
  ].join('\n')
}

export function finalMileText(step: number, stepLimit: number, editedThisTurn: boolean): string {
  return [
    `FINAL-MILE BUDGET ACTIVE. The workspace ${editedThisTurn ? 'has changed and the turn is' : 'has not been edited yet and the turn is'} near its horizon (step ${step} of ${stepLimit}).`,
    'Stop broad inspection. Run the smallest relevant verifier now; if it fails, make only the concrete fix supported by its diagnostics, verify again, then return an honest final answer.',
    'Do not spend the remaining calls re-reading known context or probing.',
  ].join('\n')
}
