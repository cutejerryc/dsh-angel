// Ported from cherryX devtools/dsh-guard (prompt C session).
// G7/G8/G9 additions are from dsh-angel (prompt D session):
//   G7 differential verification steer, G8 deliverable gate, G9 value assertions.
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { DEFAULT_STATE_CHANGE_PATTERNS, resolveConfig } from './config.js';
import { assessTaskComplexity } from './complexity.js';
import { budgetFinalText, budgetHalfNoResultText, budgetHalfWrittenText, budgetStartText, budgetThreeQuarterText, } from './budget.js';
import { parseDeliverables } from './deliverables.js';
import { buildSampleTokens, classifyVerificationCommand } from './differential.js';
import { NO_EDIT_TEXT, RED_TEXT, REPEAT_WARN_TEXT, SAME_BATCH_TEXT, THRASH_TEXT, UNTESTED_TEXT, assertionFailureSummary, cycleText, differentialSteerText, g10DenyText, loopStopFact, missingDeliverablesText, stalledText, stopCheckpointText, unproductiveWarnText, } from './messages.js';
import { canonicalArguments, canonicalCall, compilePatterns, matchesAnyPattern, sha256, stripAnsi, } from './util.js';
const MUTATING_TOOLS = new Set(['edit', 'write', 'apply_patch', 'multi_edit', 'str_replace']);
function isEditTool(tool) {
    return MUTATING_TOOLS.has(tool);
}
function commandOf(args) {
    return typeof args?.command === 'string' ? args.command : '';
}
export function parseFailureSignatures(text) {
    const clean = stripAnsi(text);
    const names = new Set();
    for (const rawLine of clean.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line)
            continue;
        let match = null;
        if ((match = line.match(/^FAILED\s+([^\s]+)/)))
            names.add(match[1].replace(/::$/, ''));
        else if ((match = line.match(/^FAIL:\s+([^\s(]+)/)))
            names.add(match[1]);
        else if ((match = line.match(/^--- FAIL:\s+([^\s]+)/)))
            names.add(match[1]);
        else if ((match = line.match(/^test\s+([^\s]+)\s+\.\.\.\s+FAILED/)))
            names.add(match[1]);
        else if ((match = line.match(/^not ok\s+\d+\s*-\s*(.+)$/)))
            names.add(match[1].trim());
        else if ((match = line.match(/^[●✕✗×]\s+(.+?)(?:\s+\(\d+(?:\.\d+)?\s*m?s\))?$/)))
            names.add(match[1].trim());
        else if ((match = line.match(/^_{3,}\s+(.+?)\s+_{3,}$/)))
            names.add(match[1].trim());
    }
    return [...names].filter((name) => name.length > 0 && name.length < 240);
}
const FAILURE_INDICATOR = /\b[1-9]\d*\s+(?:failed|failing)\b|(?:^|\n)\s*(?:FAILED\s|FAIL:|FAIL\s|not ok\s+\d+|--- FAIL:)|[●✕✗×]\s+/;
const ANSI_HAS_FAILURE = /\b[1-9]\d*\s+(?:failed|failing)\b|(?:^|\n)\s*(?:FAILED\s|FAIL:|FAIL\s|not ok\s+\d+|--- FAIL:)/;
export function hasFailureIndicators(text) {
    const clean = stripAnsi(text);
    return FAILURE_INDICATOR.test(clean) || ANSI_HAS_FAILURE.test(clean);
}
// Object reprs include heap addresses like `0x00000127830D7310` that change on
// every run; they must not make an otherwise identical result look new.
const VOLATILE_ADDRESS = /0x[0-9a-fA-F]{6,16}\b/g;
export function normalizeResultForFingerprint(text) {
    return text.replace(VOLATILE_ADDRESS, '0xADDR');
}
function summarizeTest(text, outcome, exitCode) {
    const clean = stripAnsi(text);
    const counts = [];
    for (const match of clean.matchAll(/(\d+)\s+(passed|failed|failing|skipped|errors?)/gi)) {
        counts.push(`${match[1]} ${match[2].toLowerCase()}`);
    }
    if (counts.length > 0)
        return `${outcome} (exit ${exitCode}); ${counts.slice(-8).join(', ')}`;
    const failures = parseFailureSignatures(clean).slice(0, 3);
    if (failures.length > 0)
        return `${outcome} (exit ${exitCode}); failing: ${failures.join(', ')}`;
    return `${outcome} (exit ${exitCode})`;
}
export class GuardEngine {
    cfg;
    verificationPatterns;
    stateChangePatterns;
    exists;
    readTextFile;
    baseDir;
    now;
    g10Patterns;
    stepLimit;
    complexityScore = 0;
    complexityReasons = [];
    sessionStartMs = null;
    budgetTierSent = 0;
    turn = 0;
    step = 0;
    seq = 0;
    consecutive = { count: 0 };
    history = [];
    cycleObs = [];
    cycleLastNoticeSeq = -1;
    cycleLastKey = '';
    cycleLastDetectedSeq = 0;
    fileFingerprints = new Map();
    verifierRuns = new Set();
    commands = new Map();
    seenFailures = new Set();
    seenStateChanges = new Set();
    editCounts = new Map();
    editedThisTurn = false;
    editedSinceTest = false;
    nonVerificationSinceEdit = 0;
    lastVerificationOutcome = 'none';
    lastVerificationSummary = 'not run yet';
    lastCheckNote = 'not run yet';
    redStreak = 0;
    unproductiveStreak = 0;
    maxUnproductiveStreak = 0;
    stalled = false;
    stalledNoticeSent = false;
    stalledOnDenied = false;
    lastDenySeq = 0;
    lastDenySignature = '';
    steeredTurn = 0;
    concludedTurnReason = null;
    lastStalledEventSeq = -1;
    // Session-level state for G7/G8 (persists across turns).
    taskText = '';
    sampleTokens = [];
    deliverables = [];
    deliverablesParsed = false;
    editedSuccessfully = false;
    verificationCount = 0;
    independentVerificationCount = 0;
    g7SteeredTurn = 0;
    g8SteerTurn = 0;
    g8SteersThisTurn = 0;
    g1HaltPending = false;
    g1HaltCount = 0;
    g1HaltTool = '';
    g1HaltSigHash = '';
    constructor(input, deps = {}) {
        this.cfg = resolveConfig(input);
        this.verificationPatterns = compilePatterns(this.cfg.g5.patterns);
        this.stateChangePatterns = compilePatterns(DEFAULT_STATE_CHANGE_PATTERNS);
        this.baseDir = deps.baseDir ?? process.cwd();
        this.now = deps.now ?? (() => Date.now());
        this.stepLimit = this.cfg.g3.stepLimit;
        this.g10Patterns = [];
        for (const source of this.cfg.g10.patterns) {
            try {
                this.g10Patterns.push({ source, re: new RegExp(source, 'i') });
            }
            catch {
                // A malformed user pattern is ignored rather than crashing the turn.
            }
        }
        this.exists = deps.exists ?? ((path) => existsSync(path));
        this.readTextFile = deps.readTextFile ?? ((path) => {
            try {
                return readFileSync(path, 'utf8');
            }
            catch {
                return null;
            }
        });
    }
    get currentTurn() {
        return this.turn;
    }
    get currentStep() {
        return this.step;
    }
    snapshot() {
        return {
            turn: this.turn,
            step: this.step,
            seq: this.seq,
            consecutive: { ...this.consecutive },
            unproductiveStreak: this.unproductiveStreak,
            maxUnproductiveStreak: this.maxUnproductiveStreak,
            lastVerificationOutcome: this.lastVerificationOutcome,
            lastVerificationSummary: this.lastVerificationSummary,
            editedThisTurn: this.editedThisTurn,
            editedSinceTest: this.editedSinceTest,
            nonVerificationSinceEdit: this.nonVerificationSinceEdit,
            stalled: this.stalled,
            concludedTurnReason: this.concludedTurnReason,
            steeredTurn: this.steeredTurn,
            deliverables: [...this.deliverables],
            taskTextCaptured: this.taskText.length > 0,
            editedSuccessfully: this.editedSuccessfully,
            verificationCount: this.verificationCount,
            independentVerificationCount: this.independentVerificationCount,
            g7SteeredTurn: this.g7SteeredTurn,
            stepLimit: this.stepLimit,
            baseStepLimit: this.cfg.g3.stepLimit,
            complexityScore: this.complexityScore,
            complexityReasons: [...this.complexityReasons],
            budgetTierSent: this.budgetTierSent,
        };
    }
    setStep(turn, step) {
        if (turn !== this.turn) {
            const isNewTurn = turn > 0;
            if (isNewTurn) {
                this.editedThisTurn = false;
                this.editedSinceTest = false;
                this.nonVerificationSinceEdit = 0;
                this.steeredTurn = 0;
                this.concludedTurnReason = null;
                this.unproductiveStreak = 0;
                this.stalled = false;
                this.stalledNoticeSent = false;
                this.stalledOnDenied = false;
                this.consecutive = { count: 0 };
                this.cycleObs = [];
                this.cycleLastNoticeSeq = -1;
                this.cycleLastKey = '';
                this.cycleLastDetectedSeq = 0;
                this.lastDenySeq = 0;
                this.lastDenySignature = '';
                this.g8SteerTurn = 0;
                this.g8SteersThisTurn = 0;
                this.g1HaltPending = false;
            }
            this.turn = turn;
        }
        this.step = step;
    }
    /** Capture the first user message: G8 deliverable list, G7 task sample tokens, adaptive G3 step limit. */
    onTaskText(text) {
        if (this.deliverablesParsed)
            return [];
        this.deliverablesParsed = true;
        this.taskText = text ?? '';
        this.sampleTokens = buildSampleTokens(this.taskText);
        this.deliverables = parseDeliverables(this.taskText);
        const events = [];
        if (this.cfg.g3.enabled && this.cfg.g3.adaptive.enabled) {
            const assessment = assessTaskComplexity(this.taskText, this.deliverables, this.cfg.g3.stepLimit, this.cfg.g3.adaptive);
            this.stepLimit = assessment.stepLimit;
            this.complexityScore = assessment.score;
            this.complexityReasons = assessment.reasons;
            events.push({
                rule: 'g3',
                action: 'config',
                tool: '',
                sigHash: '',
                count: assessment.score,
                turn: this.turn,
                step: this.step,
                details: {
                    kind: 'adaptive-step-limit',
                    baseStepLimit: this.cfg.g3.stepLimit,
                    effectiveStepLimit: assessment.stepLimit,
                    complexityScore: assessment.score,
                    reasons: assessment.reasons,
                },
            });
        }
        return events;
    }
    onUserMessage() {
        this.consecutive = { count: 0 };
        this.cycleObs = [];
        this.cycleLastNoticeSeq = -1;
        this.cycleLastKey = '';
        this.cycleLastDetectedSeq = 0;
        this.stalled = false;
        this.stalledNoticeSent = false;
        this.stalledOnDenied = false;
        this.unproductiveStreak = 0;
        this.lastDenySeq = 0;
        this.lastDenySignature = '';
        this.g1HaltPending = false;
    }
    missingDeliverables() {
        if (!this.cfg.g8.enabled)
            return [];
        return this.deliverables.filter((path) => !this.fileExists(path));
    }
    matchG10(command) {
        if (!command)
            return null;
        let matched = null;
        for (const { source, re } of this.g10Patterns) {
            re.lastIndex = 0;
            if (re.test(command)) {
                matched = source;
                break;
            }
        }
        if (matched === null)
            return null;
        if (this.cfg.g10.allowLocalhost && isLocalOnlyCommand(command))
            return null;
        return matched;
    }
    /** suzent-style four-level budget pacing; each tier is emitted at most once. */
    budgetCheck() {
        if (!this.cfg.budget.enabled)
            return null;
        const now = this.now();
        if (this.sessionStartMs === null)
            this.sessionStartMs = now;
        const totalSeconds = Math.max(1, this.cfg.budget.totalSeconds);
        const totalMs = totalSeconds * 1000;
        const elapsedMs = Math.max(0, now - this.sessionStartMs);
        const remainingMs = Math.max(0, totalMs - elapsedMs);
        const fraction = elapsedMs / totalMs;
        const finalThresholdMs = Math.max(totalMs * 0.10, Math.max(0, this.cfg.budget.finalMinSeconds) * 1000);
        let tier = 1;
        if (remainingMs <= finalThresholdMs)
            tier = 4;
        else if (fraction >= 0.75)
            tier = 3;
        else if (fraction >= 0.5)
            tier = 2;
        if (tier <= this.budgetTierSent)
            return null;
        this.budgetTierSent = tier;
        const elapsedSeconds = Math.floor(elapsedMs / 1000);
        const remainingSeconds = Math.ceil(remainingMs / 1000);
        let text;
        if (tier === 1)
            text = budgetStartText(totalSeconds);
        else if (tier === 2) {
            text = this.editedSuccessfully
                ? budgetHalfWrittenText(elapsedSeconds, remainingSeconds)
                : budgetHalfNoResultText(elapsedSeconds, remainingSeconds);
        }
        else if (tier === 3)
            text = budgetThreeQuarterText(remainingSeconds);
        else
            text = budgetFinalText(remainingSeconds);
        return {
            text,
            event: {
                rule: 'budget',
                action: 'notice',
                tool: '',
                sigHash: '',
                count: tier,
                turn: this.turn,
                step: this.step,
                details: {
                    kind: 'budget-tier',
                    tier,
                    elapsedSeconds,
                    remainingSeconds,
                    totalSeconds,
                    wroteFile: this.editedSuccessfully,
                },
            },
        };
    }
    resolvePath(path) {
        return isAbsolute(path) ? path : resolve(this.baseDir, path);
    }
    fileExists(path) {
        try {
            return this.exists(this.resolvePath(path));
        }
        catch {
            return false;
        }
    }
    // Called from agent/pre-step. A denied call cannot carry `concludesTurn`
    // (error results never do), so a stalled turn whose last call was refused
    // ends here instead of letting the model keep issuing refused calls.
    preStepReject() {
        if (this.concludedTurnReason !== null)
            return null;
        if (this.cfg.g1.enabled && this.cfg.g1.haltTurnOnDeny && this.g1HaltPending) {
            this.g1HaltPending = false;
            return {
                rule: 'g1',
                action: 'conclude',
                tool: this.g1HaltTool,
                sigHash: this.g1HaltSigHash,
                count: this.g1HaltCount,
                turn: this.turn,
                step: this.step,
                details: { kind: 'halt-turn-on-deny', step: this.step, deniedTool: this.g1HaltTool },
            };
        }
        if (!this.cfg.g3.enabled)
            return null;
        if (!this.stalled || !this.stalledOnDenied)
            return null;
        this.stalledOnDenied = false;
        return {
            rule: 'g3',
            action: 'conclude',
            tool: '',
            sigHash: '',
            count: this.unproductiveStreak,
            turn: this.turn,
            step: this.step,
            details: { kind: 'stalled-reject', step: this.step, lastVerifier: this.lastVerificationSummary },
        };
    }
    preExecute(input) {
        this.seq += 1;
        const signature = canonicalCall(input.tool, input.arguments);
        const sigHash = sha256(signature);
        const meta = {
            callId: input.callId,
            tool: input.tool,
            arguments: input.arguments,
            signature,
            sigHash,
            seq: this.seq,
            turn: this.turn,
            step: this.step,
            denied: false,
            g1Warn: false,
            g1WarnCount: 0,
        };
        const events = [];
        if (this.cfg.g10.enabled && input.tool === 'bash') {
            const command = commandOf(input.arguments);
            const matched = this.matchG10(command);
            if (matched !== null) {
                meta.denied = true;
                events.push({
                    rule: 'g10',
                    action: 'deny',
                    tool: input.tool,
                    sigHash,
                    count: 1,
                    turn: meta.turn,
                    step: meta.step,
                    details: { kind: 'rule', pattern: matched, command: command.slice(0, 300) },
                });
                return { decision: 'deny', reason: g10DenyText(matched), meta, events };
            }
        }
        if (this.consecutive.sigHash === sigHash)
            this.consecutive.count += 1;
        else
            this.consecutive = { sigHash, count: 1 };
        const count = this.consecutive.count;
        if (!this.cfg.g1.enabled)
            return { decision: 'allow', meta, events };
        if (count >= this.cfg.g1.consecutiveDeny) {
            meta.denied = true;
            this.lastDenySeq = meta.seq;
            this.lastDenySignature = sigHash;
            if (this.cfg.g1.haltTurnOnDeny) {
                this.g1HaltPending = true;
                this.g1HaltCount = count;
                this.g1HaltTool = input.tool;
                this.g1HaltSigHash = sigHash;
            }
            events.push({
                rule: 'g1',
                action: 'deny',
                tool: input.tool,
                sigHash,
                count,
                turn: meta.turn,
                step: meta.step,
                details: { kind: 'consecutive' },
            });
            return {
                decision: 'deny',
                reason: `${SAME_BATCH_TEXT}\n\nThis exact call has now been issued ${count} times in a row with identical arguments. It was refused and did not run.`,
                meta,
                events,
            };
        }
        if (count === this.cfg.g1.consecutiveWarn) {
            meta.g1Warn = true;
            meta.g1WarnCount = count;
        }
        const windowEntries = this.history.slice(-this.cfg.g1.windowSize);
        const prior = windowEntries.filter((entry) => entry.sigHash === sigHash);
        if (prior.length > 0 && prior.length + 1 >= this.cfg.g1.windowMinCount) {
            const hashes = new Set(prior.map((entry) => entry.resultHash));
            if (hashes.size === 1) {
                meta.denied = true;
                this.lastDenySeq = meta.seq;
                this.lastDenySignature = sigHash;
                const seenCount = prior.length + 1;
                if (this.cfg.g1.haltTurnOnDeny) {
                    this.g1HaltPending = true;
                    this.g1HaltCount = seenCount;
                    this.g1HaltTool = input.tool;
                    this.g1HaltSigHash = sigHash;
                }
                events.push({
                    rule: 'g1',
                    action: 'deny',
                    tool: input.tool,
                    sigHash,
                    count: seenCount,
                    turn: meta.turn,
                    step: meta.step,
                    details: { kind: 'window', windowSize: this.cfg.g1.windowSize, priorCount: prior.length },
                });
                return {
                    decision: 'deny',
                    reason: `This exact tool call with identical arguments already ran ${prior.length} times in the last ${this.cfg.g1.windowSize} calls and returned the same result each time; it was refused and did not run.\n\n${SAME_BATCH_TEXT}`,
                    meta,
                    events,
                };
            }
        }
        return { decision: 'allow', meta, events };
    }
    onResult(meta, result, options = {}) {
        const denied = options.denied === true;
        const executable = options.executable ?? !denied;
        const notices = [];
        const events = [];
        const text = stripAnsi(result.text ?? '');
        const exitCode = typeof result.value?.exitCode === 'number' ? result.value.exitCode : null;
        const resultFingerprint = sha256(JSON.stringify({
            isError: result.isError,
            text: normalizeResultForFingerprint(text),
            exitCode: exitCode ?? (result.errorMessage ?? ''),
        }));
        const tool = meta.tool;
        const args = meta.arguments;
        const editTool = isEditTool(tool);
        const command = tool === 'bash' ? commandOf(args) : '';
        const verificationCall = tool === 'bash' && command.length > 0
            && matchesAnyPattern(command, this.verificationPatterns);
        const stateChangeCall = tool === 'bash' && command.length > 0
            && matchesAnyPattern(command, this.stateChangePatterns);
        this.history.push({
            seq: meta.seq,
            sigHash: meta.sigHash,
            resultHash: resultFingerprint,
            tool,
            isEdit: editTool,
            isVerification: verificationCall,
            isError: result.isError,
        });
        if (this.history.length > 96)
            this.history.splice(0, this.history.length - 96);
        if (meta.g1Warn && this.cfg.g1.enabled && !denied) {
            notices.push({
                rule: 'g1',
                action: 'notice',
                tool,
                sigHash: meta.sigHash,
                count: meta.g1WarnCount,
                turn: meta.turn,
                step: meta.step,
                details: { kind: 'consecutive-warn' },
                text: REPEAT_WARN_TEXT,
            });
        }
        if (this.cfg.g2.enabled && !denied) {
            this.observeCycle(meta, tool, resultFingerprint, editTool, verificationCall, notices);
        }
        let progress = false;
        let greenConclude = false;
        let stalledConclude = false;
        if (editTool) {
            const editPath = String(result.value?.path ?? args?.file_path ?? args?.path ?? '');
            const editSig = this.editSignature(tool, args, editPath);
            const editSigHash = sha256(editSig);
            const editCount = (this.editCounts.get(editSigHash) ?? 0) + 1;
            this.editCounts.set(editSigHash, editCount);
            if (this.cfg.g6.enabled && editCount === this.cfg.g6.thrashThreshold) {
                notices.push({
                    rule: 'g6',
                    action: 'notice',
                    tool,
                    sigHash: meta.sigHash,
                    count: editCount,
                    turn: meta.turn,
                    step: meta.step,
                    details: { kind: 'thrash', editSigHash },
                    text: THRASH_TEXT,
                });
            }
            if (!result.isError && !denied) {
                this.editedThisTurn = true;
                this.editedSinceTest = true;
                this.nonVerificationSinceEdit = 0;
                this.editedSuccessfully = true;
                const after = typeof result.value?.after === 'string' ? result.value.after : undefined;
                const fingerprint = after !== undefined
                    ? sha256(after)
                    : sha256(canonicalArguments(args));
                const key = editPath || '(unknown-path)';
                const previous = this.fileFingerprints.get(key);
                if (previous !== fingerprint) {
                    this.fileFingerprints.set(key, fingerprint);
                    progress = true;
                    this.verifierRuns.clear();
                }
            }
        }
        if (verificationCall && !denied) {
            this.verificationCount += 1;
            if (classifyVerificationCommand(command, this.sampleTokens) === 'independent') {
                this.independentVerificationCount += 1;
            }
            const cmdKey = command.trim().replace(/\s+/g, ' ');
            const cmd = this.commands.get(cmdKey) ?? { runs: 0, sawFailure: false };
            const previousFailed = cmd.sawFailure;
            let outcome;
            let brokenReason = '';
            if (result.isError) {
                outcome = 'broken';
                brokenReason = result.errorMessage ?? 'tool execution error';
            }
            else if (result.value?.timedOut === true || result.value?.aborted === true || result.value?.signal != null) {
                outcome = 'broken';
                brokenReason = result.value?.timedOut ? 'timed out' : result.value?.aborted ? 'aborted' : `signal ${String(result.value?.signal)}`;
            }
            else if (result.value?.kind !== undefined && result.value.kind !== 'foreground') {
                outcome = 'broken';
                brokenReason = `non-foreground result (${String(result.value.kind)})`;
            }
            else if (exitCode === null) {
                outcome = 'broken';
                brokenReason = 'missing exit code';
            }
            else if (exitCode !== 0 && exitCode !== 1) {
                outcome = 'broken';
                brokenReason = `exit code ${exitCode}`;
            }
            else if (exitCode === 1) {
                outcome = 'failed';
            }
            else {
                outcome = hasFailureIndicators(text) ? 'failed' : 'passed';
            }
            // G9: value assertions only decide green when exit code is 0 and no
            // failure indicators were seen. A failed assertion turns the run into a
            // red fact visible to G4.
            let assertionReasons = [];
            let assertionsChecked = 0;
            if (outcome === 'passed' && this.cfg.g5.enabled && this.cfg.g5.assertions.length > 0) {
                const stdoutText = typeof result.stdout === 'string' ? result.stdout : text;
                const evaluated = this.evaluateAssertions(command, cmdKey, stdoutText, tool, meta, events);
                assertionsChecked = evaluated.checked;
                assertionReasons = evaluated.reasons;
                if (assertionReasons.length > 0)
                    outcome = 'failed';
            }
            if (outcome === 'broken') {
                if (this.cfg.g5.enabled) {
                    events.push({
                        rule: 'g5',
                        action: 'check-broken',
                        tool,
                        sigHash: meta.sigHash,
                        count: 1,
                        turn: meta.turn,
                        step: meta.step,
                        details: { command: cmdKey, exitCode, reason: brokenReason },
                    });
                }
                cmd.lastOutcome = 'broken';
                cmd.lastExitCode = exitCode;
                cmd.lastSummary = `broken check (${brokenReason})`;
                this.commands.set(cmdKey, cmd);
                this.lastCheckNote = `broken check (${brokenReason})`;
            }
            else {
                const firstRun = !this.verifierRuns.has(cmdKey);
                this.verifierRuns.add(cmdKey);
                cmd.runs += 1;
                cmd.lastOutcome = outcome;
                cmd.lastExitCode = exitCode;
                const summary = outcome === 'failed' && assertionReasons.length > 0
                    ? assertionFailureSummary(cmdKey, assertionReasons)
                    : summarizeTest(text, outcome, exitCode);
                cmd.lastSummary = summary;
                this.commands.set(cmdKey, cmd);
                this.lastCheckNote = summary;
                if (outcome === 'failed') {
                    cmd.sawFailure = true;
                    const failures = parseFailureSignatures(text);
                    let newFailure = false;
                    for (const failure of failures) {
                        if (!this.seenFailures.has(failure)) {
                            this.seenFailures.add(failure);
                            newFailure = true;
                        }
                    }
                    this.lastVerificationOutcome = 'failed';
                    this.lastVerificationSummary = summary;
                    this.redStreak += 1;
                    this.editedSinceTest = false;
                    this.nonVerificationSinceEdit = 0;
                    if (firstRun || newFailure)
                        progress = true;
                }
                else {
                    this.lastVerificationOutcome = 'passed';
                    this.lastVerificationSummary = summary;
                    this.redStreak = 0;
                    this.editedSinceTest = false;
                    this.nonVerificationSinceEdit = 0;
                    if (firstRun)
                        progress = true;
                    if (this.cfg.g5.enabled && (previousFailed || !this.cfg.g5.requirePriorFailure)) {
                        const missing = this.missingDeliverables();
                        if (missing.length > 0) {
                            events.push({
                                rule: 'g8',
                                action: 'gate',
                                tool,
                                sigHash: meta.sigHash,
                                count: missing.length,
                                turn: meta.turn,
                                step: meta.step,
                                details: { kind: 'blocks-conclude', command: cmdKey, missing },
                            });
                        }
                        else {
                            greenConclude = true;
                            this.concludedTurnReason = 'green';
                            events.push({
                                rule: 'g5',
                                action: 'conclude',
                                tool,
                                sigHash: meta.sigHash,
                                count: cmd.runs,
                                turn: meta.turn,
                                step: meta.step,
                                details: {
                                    command: cmdKey,
                                    exitCode: 0,
                                    priorFailure: previousFailed,
                                    ...(assertionsChecked > 0 ? { assertionsChecked } : {}),
                                },
                            });
                        }
                    }
                    this.cycleLastDetectedSeq = 0;
                    this.lastDenySeq = 0;
                    this.stalled = false;
                    this.stalledNoticeSent = false;
                }
            }
        }
        if (stateChangeCall && !denied && !result.isError && exitCode === 0) {
            const cmdKey = command.trim().replace(/\s+/g, ' ');
            if (!this.seenStateChanges.has(cmdKey)) {
                this.seenStateChanges.add(cmdKey);
                progress = true;
            }
        }
        if (verificationCall && !denied) {
            this.nonVerificationSinceEdit = 0;
        }
        else if (!editTool && !denied) {
            if (this.editedSinceTest) {
                this.nonVerificationSinceEdit += 1;
                if (this.cfg.g6.enabled
                    && (this.nonVerificationSinceEdit === this.cfg.g6.untestedAfter
                        || (this.nonVerificationSinceEdit > this.cfg.g6.untestedAfter
                            && this.nonVerificationSinceEdit % this.cfg.g6.untestedAfter === 0))) {
                    notices.push({
                        rule: 'g6',
                        action: 'notice',
                        tool,
                        sigHash: meta.sigHash,
                        count: this.nonVerificationSinceEdit,
                        turn: meta.turn,
                        step: meta.step,
                        details: { kind: 'untested' },
                        text: UNTESTED_TEXT,
                    });
                }
            }
        }
        else if (!editTool && denied && !verificationCall) {
            // A denied non-verification call still counts toward an untested streak.
            if (this.editedSinceTest)
                this.nonVerificationSinceEdit += 1;
        }
        if (progress) {
            this.unproductiveStreak = 0;
            this.stalled = false;
            this.stalledNoticeSent = false;
            this.stalledOnDenied = false;
        }
        else {
            this.unproductiveStreak += 1;
            this.maxUnproductiveStreak = Math.max(this.maxUnproductiveStreak, this.unproductiveStreak);
        }
        if (this.cfg.g3.enabled && !greenConclude) {
            const overStepLimit = meta.step >= this.stepLimit;
            if (this.unproductiveStreak >= this.stepLimit || overStepLimit) {
                if (!this.stalled) {
                    this.stalled = true;
                    this.lastStalledEventSeq = meta.seq;
                }
                if (executable && !stalledConclude) {
                    stalledConclude = true;
                    this.stalledOnDenied = false;
                    this.concludedTurnReason = 'stalled';
                    events.push({
                        rule: 'g3',
                        action: 'conclude',
                        tool,
                        sigHash: meta.sigHash,
                        count: this.unproductiveStreak,
                        turn: meta.turn,
                        step: meta.step,
                        details: { kind: 'stalled-limit', step: meta.step, stepLimit: this.stepLimit, lastVerifier: this.lastVerificationSummary },
                    });
                }
                else if (!executable) {
                    this.stalledOnDenied = true;
                    if (!this.stalledNoticeSent) {
                        this.stalledNoticeSent = true;
                        notices.push({
                            rule: 'g3',
                            action: 'notice',
                            tool,
                            sigHash: meta.sigHash,
                            count: this.unproductiveStreak,
                            turn: meta.turn,
                            step: meta.step,
                            details: { kind: 'stalled', step: meta.step },
                            text: stalledText(this.unproductiveStreak, this.lastVerificationSummary),
                        });
                    }
                }
            }
            else if (this.unproductiveStreak >= this.cfg.g3.strongAfter
                && this.unproductiveStreak % this.cfg.g3.strongAfter === 0) {
                notices.push({
                    rule: 'g3',
                    action: 'notice',
                    tool,
                    sigHash: meta.sigHash,
                    count: this.unproductiveStreak,
                    turn: meta.turn,
                    step: meta.step,
                    details: { kind: 'strong', lastVerifier: this.lastVerificationSummary },
                    text: unproductiveWarnText(this.unproductiveStreak, this.lastVerificationSummary, true),
                });
            }
            else if (this.unproductiveStreak >= this.cfg.g3.warnAfter
                && this.unproductiveStreak % this.cfg.g3.warnAfter === 0) {
                notices.push({
                    rule: 'g3',
                    action: 'notice',
                    tool,
                    sigHash: meta.sigHash,
                    count: this.unproductiveStreak,
                    turn: meta.turn,
                    step: meta.step,
                    details: { kind: 'warn', lastVerifier: this.lastVerificationSummary },
                    text: unproductiveWarnText(this.unproductiveStreak, this.lastVerificationSummary, false),
                });
            }
        }
        const conclude = greenConclude || stalledConclude;
        if (conclude) {
            // A concluding turn receives no further model call; do not inject or log
            // notices the model would never see. The stalled fact travels via
            // agent/turn-stopping (G4) instead.
            return { notices: [], events, conclude: true, concludeReason: greenConclude ? 'green' : 'stalled' };
        }
        return { notices, events, conclude: false };
    }
    evaluateAssertions(command, cmdKey, stdoutText, tool, meta, events) {
        const reasons = [];
        let checked = 0;
        this.cfg.g5.assertions.forEach((assertion, index) => {
            if (assertion.command) {
                let selector;
                try {
                    selector = new RegExp(assertion.command, 'i');
                }
                catch {
                    return;
                }
                if (!selector.test(command))
                    return;
            }
            if (assertion.pattern === undefined && assertion.equals === undefined)
                return;
            checked += 1;
            let actual;
            let sourceLabel = 'stdout';
            if (assertion.file) {
                actual = this.readTextFile(this.resolvePath(assertion.file));
                sourceLabel = assertion.file;
            }
            else {
                actual = stdoutText;
            }
            let failure = '';
            if (actual === null) {
                failure = `file ${assertion.file ?? '(unknown)'} missing or unreadable`;
            }
            else {
                if (assertion.equals !== undefined && actual.trim() !== assertion.equals.trim()) {
                    failure = 'equals mismatch';
                }
                if (!failure && assertion.pattern !== undefined) {
                    let re = null;
                    try {
                        re = new RegExp(assertion.pattern);
                    }
                    catch {
                        re = null;
                    }
                    if (re === null)
                        failure = `invalid pattern ${assertion.pattern}`;
                    else if (!re.test(actual))
                        failure = `pattern not found: ${assertion.pattern}`;
                }
            }
            if (failure) {
                reasons.push(`${sourceLabel}: ${failure}`);
                const details = {
                    kind: 'assertion-failed',
                    command: cmdKey,
                    source: sourceLabel,
                    reason: failure,
                    exitCode: 0,
                    assertionIndex: index,
                };
                if (assertion.file !== undefined)
                    details.file = assertion.file;
                if (assertion.pattern !== undefined)
                    details.pattern = assertion.pattern;
                if (assertion.equals !== undefined)
                    details.equals = assertion.equals;
                events.push({
                    rule: 'g9',
                    action: 'assert-fail',
                    tool,
                    sigHash: meta.sigHash,
                    count: index + 1,
                    turn: meta.turn,
                    step: meta.step,
                    details,
                });
            }
        });
        return { checked, reasons };
    }
    onTurnStopping(turn) {
        if (!this.cfg.g4.enabled && !this.cfg.g7.enabled && !this.cfg.g8.enabled) {
            return { facts: [], events: [] };
        }
        const events = [];
        const sections = [];
        const factKinds = [];
        if (this.cfg.g8.enabled && this.deliverables.length > 0) {
            if (this.g8SteerTurn !== turn) {
                this.g8SteerTurn = turn;
                this.g8SteersThisTurn = 0;
            }
            const missing = this.missingDeliverables();
            if (missing.length > 0 && this.g8SteersThisTurn < Math.max(1, this.cfg.g8.maxSteersPerTurn)) {
                this.g8SteersThisTurn += 1;
                sections.push(missingDeliverablesText(missing));
                factKinds.push('missing-deliverables');
                events.push({
                    rule: 'g8',
                    action: 'steer',
                    tool: '',
                    sigHash: '',
                    count: missing.length,
                    turn,
                    step: this.step,
                    details: { kind: 'missing-deliverables', missing, steerIndex: this.g8SteersThisTurn },
                });
            }
        }
        if (this.cfg.g7.enabled && this.g7SteeredTurn !== turn && this.shouldRequireDifferential()) {
            this.g7SteeredTurn = turn;
            sections.push(differentialSteerText(this.cfg.g7.minVariedInputs));
            factKinds.push('differential-required');
            events.push({
                rule: 'g7',
                action: 'steer',
                tool: '',
                sigHash: '',
                count: this.verificationCount,
                turn,
                step: this.step,
                details: {
                    kind: 'differential-required',
                    minVariedInputs: Math.max(2, Math.trunc(this.cfg.g7.minVariedInputs)),
                    verificationCalls: this.verificationCount,
                },
            });
        }
        if (this.cfg.g4.enabled && this.steeredTurn !== turn && this.concludedTurnReason !== 'green') {
            const facts = [];
            const kinds = [];
            if (this.cfg.g4.checkLastTestFailed && this.lastVerificationOutcome === 'failed') {
                facts.push(`${RED_TEXT} Last test result: ${this.lastVerificationSummary}.`);
                kinds.push('last-test-failed');
            }
            if (this.cfg.g4.checkEditedUntested && this.editedSinceTest) {
                facts.push(UNTESTED_TEXT);
                kinds.push('edited-untested');
            }
            if (this.cfg.g4.checkNoEdit && !this.editedThisTurn) {
                facts.push(NO_EDIT_TEXT);
                kinds.push('no-edit');
            }
            if (this.cfg.g4.checkLooping && this.isLooping()) {
                const detail = this.stalled
                    ? stalledText(this.unproductiveStreak, this.lastVerificationSummary)
                    : `the recent calls still show a repeating pattern (unproductive streak ${this.unproductiveStreak}; last verifier: ${this.lastVerificationSummary}).`;
                facts.push(loopStopFact(detail));
                kinds.push(this.stalled ? 'stalled' : 'looping');
            }
            if (facts.length > 0) {
                this.steeredTurn = turn;
                sections.push(stopCheckpointText(facts));
                factKinds.push(...kinds);
                events.push({
                    rule: 'g4',
                    action: 'steer',
                    tool: '',
                    sigHash: '',
                    count: facts.length,
                    turn,
                    step: this.step,
                    details: { facts: kinds },
                });
            }
        }
        if (events.length === 0)
            return { facts: [], events: [] };
        if (this.concludedTurnReason === 'green')
            this.concludedTurnReason = null;
        return {
            steerText: sections.join('\n\n'),
            facts: factKinds,
            event: events[0],
            events,
        };
    }
    shouldRequireDifferential() {
        if (!this.editedSuccessfully)
            return false;
        if (this.taskText.trim().length === 0)
            return false;
        if (this.verificationCount === 0)
            return false;
        if (this.independentVerificationCount > 0)
            return false;
        return true;
    }
    isLooping() {
        if (this.stalled)
            return true;
        if (this.cfg.g3.enabled && this.unproductiveStreak >= this.cfg.g3.warnAfter)
            return true;
        if (this.cycleLastDetectedSeq > 0 && this.seq - this.cycleLastDetectedSeq <= 6)
            return true;
        if (this.lastDenySeq > 0 && this.seq - this.lastDenySeq <= 4)
            return true;
        return false;
    }
    editSignature(tool, args, path) {
        if (tool === 'edit') {
            return `${tool}|${path}|${String(args?.old_string ?? '')}|${String(args?.new_string ?? '')}`;
        }
        if (tool === 'write') {
            return `${tool}|${path}||${String(args?.content ?? '')}`;
        }
        if (tool === 'apply_patch') {
            return `${tool}|${path}||${String(args?.patch ?? args?.input ?? '')}`;
        }
        return `${tool}|${path}||${canonicalArguments(args)}`;
    }
    observeCycle(meta, tool, resultHash, edit, verification, notices) {
        const observation = {
            key: `${meta.sigHash}|${resultHash}`,
            sigHash: meta.sigHash,
            resultHash,
            tool,
            isEdit: edit,
            isVerification: verification,
            seq: meta.seq,
        };
        this.cycleObs.push(observation);
        const keep = Math.max(24, this.cfg.g2.windowSize * 2);
        if (this.cycleObs.length > keep)
            this.cycleObs.splice(0, this.cycleObs.length - keep);
        const slice = this.cycleObs.slice(-this.cfg.g2.windowSize);
        const periods = [...this.cfg.g2.periods].filter((p) => Number.isInteger(p) && p >= 2).sort((a, b) => a - b);
        let detected;
        for (const period of periods) {
            const needed = period * this.cfg.g2.repeats;
            if (slice.length < needed)
                continue;
            const suffix = slice.slice(-needed);
            let stable = true;
            for (let i = 0; i < suffix.length; i += 1) {
                if (suffix[i].key !== suffix[i % period].key) {
                    stable = false;
                    break;
                }
            }
            if (stable) {
                detected = { period, entries: suffix.slice(-period) };
                break;
            }
        }
        if (!detected) {
            this.cycleLastNoticeSeq = -1;
            this.cycleLastKey = '';
            return;
        }
        this.cycleLastDetectedSeq = meta.seq;
        const untestedCycle = detected.entries.every((entry) => entry.isEdit)
            && !detected.entries.some((entry) => entry.isVerification);
        const key = `${detected.period}:${untestedCycle}`;
        if (this.cycleLastNoticeSeq >= 0
            && key === this.cycleLastKey
            && meta.seq - this.cycleLastNoticeSeq < this.cfg.g2.reshow) {
            return;
        }
        this.cycleLastNoticeSeq = meta.seq;
        this.cycleLastKey = key;
        notices.push({
            rule: 'g2',
            action: 'notice',
            tool,
            sigHash: meta.sigHash,
            count: this.cfg.g2.repeats,
            turn: meta.turn,
            step: meta.step,
            details: { kind: 'cycle', period: detected.period, repeats: this.cfg.g2.repeats },
            text: cycleText(detected.period, this.cfg.g2.repeats),
        });
        if (untestedCycle) {
            notices.push({
                rule: 'g2',
                action: 'notice',
                tool,
                sigHash: meta.sigHash,
                count: this.cfg.g2.repeats,
                turn: meta.turn,
                step: meta.step,
                details: { kind: 'cycle-untested', period: detected.period, repeats: this.cfg.g2.repeats },
                text: UNTESTED_TEXT,
            });
        }
    }
}
function isLocalhostUrl(raw) {
    try {
        const url = new URL(raw);
        if (url.protocol === 'file:')
            return true;
        const host = url.hostname.toLowerCase();
        return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]' || host === '0.0.0.0';
    }
    catch {
        return false;
    }
}
function isLocalOnlyCommand(command) {
    const urls = command.match(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>|;)]+/gi) ?? [];
    if (urls.length > 0)
        return urls.every(isLocalhostUrl);
    return /\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0)\b|\[::1\]/i.test(command);
}
