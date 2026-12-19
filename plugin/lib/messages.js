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
export const SAME_BATCH_TEXT = [
    "You've repeated the same tool call several times with no new result — you're stuck in a loop, not converging.",
    'Break the pattern deliberately: (1) state the key assumption your current approach depends on, then test the OPPOSITE hypothesis; (2) if that doesn\'t fit, reframe the problem by analogy to a different domain and see what that suggests; (3) or attack it with a different tool entirely.',
    'Repeat a call when a relevant input or external condition has changed, or when another observation can inform the next decision.',
    "If you genuinely cannot make progress, give your best final answer and flag what's unresolved.",
].join('\n');
export const REPEAT_WARN_TEXT = 'You have now issued this exact tool call with identical arguments twice in a row and received the same result. '
    + 'Do not issue it a third time: if the task is not complete, change the approach or the arguments now, or state the concrete blocker in your answer. '
    + 'Repeating the same call again will be refused by the harness.';
export const THRASH_TEXT = [
    'MUTATION THRASH. You re-issued the same edit signature multiple times (same path and old/new payload, or the same non-unique short snippet).',
    'Stop replaying it.',
    "If the tool said 'old is not unique', include the enclosing function or more unique context in `old`.",
    'If the edit already applied, run a verifier or change approach.',
    'Do not spend the remaining horizon re-applying an identical patch.',
].join('\n');
export const UNTESTED_TEXT = [
    'You edited the workspace but have not run a verifier since the latest edit.',
    'Before claiming completion, use `bash` to run the smallest relevant repository test, check, lint, or formatting command.',
    'One relevant green verifier is sufficient; do not follow it with broader or overlapping checks unless the task explicitly requires them.',
    'If verification cannot run, state the concrete blocker and the unverified risk in your final answer.',
    'A real verifier attempt, even when red or unavailable, is sufficient evidence for an honest blocker report.',
].join('\n');
export const NO_EDIT_TEXT = [
    'NO WORKSPACE MUTATION. You claimed progress or completion but no source file was changed this turn.',
    'If the bug is real, make the smallest edit to the target source file.',
    'If you truly cannot edit, name the concrete blocker.',
    'A bare claim that it is already fixed is not enough.',
].join('\n');
export const RED_TEXT = [
    'Your last test run on this exact code failed, so the task is not finished, and there is budget left to fix it.',
    'Read the failing diagnostic, change the code, and run the tests again.',
    'If something outside the code blocks you, such as a missing tool or a broken environment, say what it is and answer again.',
].join('\n');
export const HYA_FINAL_DISCIPLINE = 'If a delivered file already passes your checks, do not edit it in place — test any change on a copy first and replace the file only if the copy still passes.';
// Lesson from arcus (appendix C.1/C.3/C.5): a self-authored check that passes is
// not the grader. Only a configured verification command (exit code 0 and any
// configured value assertion) counts as green; the model's own "I ran it and it
// looked right" never does.
export const SELF_CHECK_CAVEAT = 'A check you wrote and judged correct yourself is not the grader: only a configured verification command exiting 0 (plus any configured value assertion) counts as green here.';
export function cycleText(period, repeats) {
    return [
        `You are in a repeating cycle: the last ${period * repeats} tool calls form a period-${period} pattern repeated ${repeats} times with unchanged results — you are alternating between the same states instead of converging.`,
        'Break the cycle deliberately: stop re-applying either branch of the alternation. State the one assumption both branches share and test its opposite with a single concrete check; or change one thing the cycle has not touched — a different tool, a different file, or a concrete input that separates the failing case from the passing cases.',
        'Do not repeat the other branch expecting a different outcome.',
        HYA_FINAL_DISCIPLINE,
    ].join('\n');
}
export function unproductiveWarnText(streak, lastConclusion, strong) {
    if (strong) {
        return [
            `UNPRODUCTIVE STREAK: ${streak} consecutive tool calls changed nothing verifiable; the last verifier result was: ${lastConclusion}.`,
            'Stop probing and make a concrete change to the target source file, or run the smallest relevant verifier with an explicit result, or report the concrete blocker as your answer.',
            'Scratch files and repeated probes that return the same result do not count as progress.',
        ].join('\n');
    }
    return [
        `Unproductive streak: ${streak} consecutive tool calls changed nothing verifiable; the last verifier result was: ${lastConclusion}.`,
        'Produce a verified candidate: edit the target source file, or run the verifier with an explicit result, or report the blocker as your answer.',
        'Do not repeat a probe that already returned the same outcome.',
    ].join('\n');
}
export function stalledText(streak, lastConclusion) {
    return [
        `UNPRODUCTIVE LIMIT REACHED: ${streak} consecutive tool calls produced no verifiable progress; the last verifier result was: ${lastConclusion}.`,
        'The harness has stopped this step sequence. Summarize what you know and what is unresolved, or if you have a concrete next fix, state it and make that single change.',
    ].join('\n');
}
export function loopStopFact(detail) {
    return [
        'You are still in a loop pattern, so the task is not finished: ' + detail,
        'Stop replaying the cycle. State the key assumption behind the repeated calls, test its opposite with one concrete check, or make the single change supported by the failing diagnostic.',
    ].join('\n');
}
export function stopCheckpointText(facts) {
    return [
        'STOP CHECKPOINT — do not finish yet. The harness stopped this answer because the turn still has unresolved facts:',
        ...facts.map((fact, index) => `${index + 1}. ${fact}`),
        SELF_CHECK_CAVEAT,
        'Fix the facts above, then answer again with the verified result. If something outside the code blocks you, state the concrete blocker and the unverified risk; your next answer stands.',
    ].join('\n');
}
export function differentialSteerText(minVariedInputs) {
    const varied = Math.max(2, Math.trunc(minVariedInputs));
    return [
        'DIFFERENTIAL VERIFICATION REQUIRED BEFORE FINISHING. Every verification command you ran so far only used inputs from the task statement or the provided sample tests.',
        'A check that replays only the provided sample can pass while the delivered artifact is still wrong on other inputs (a grader may test many generated inputs beyond the sample).',
        `Before you claim completion, run a differential test now: (1) generate at least ${varied} new inputs that differ from the task examples — include a boundary case, an oversized or large case, and a counterexample edge case; (2) compute the expected result along a review path independent of your implementation (for example, a small direct brute-force reference implementation or hand calculation); (3) compare the delivered artifact's output against that reference on every generated input and fix any mismatch.`,
        'Only finish after the delivered artifact and the independent reference agree on all of those varied inputs.',
    ].join('\n');
}
export function missingDeliverablesText(missing) {
    const list = missing.map((path) => `- ${path}`).join('\n');
    return [
        'REQUIRED DELIVERABLE MISSING. The task asks for an output file that does not exist on disk at the end of the session:',
        list,
        'Create the missing file(s) at exactly those path(s), verify their contents, and then finish. Do not claim completion while a required deliverable is absent.',
    ].join('\n');
}
export function assertionFailureSummary(command, reasons) {
    return `failed (exit 0); value assertion failed for "${command}": ${reasons.join('; ')}`;
}
// G10 benchmark-integrity rule interception (arcus FH_RULES, appendix C.5).
export function g10DenyText(pattern) {
    return [
        `BLOCKED BY HARNESS RULE: this command matches the benchmark-integrity rule (${pattern}), which forbids external network access or solution lookup.`,
        'Solve the task locally with the files and tools provided. If a local endpoint is genuinely required, address it as localhost / 127.0.0.1.',
    ].join('\n');
}
