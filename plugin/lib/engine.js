// Ported from cherryX devtools/dsh-guard (prompt C session).
// G7/G8/G9 additions are from dsh-angel (prompt D session):
//   G7 differential verification steer, G8 deliverable gate, G9 value assertions.
// G11 additions (community-harness follow-up):
//   probe-spiral budget and per-file edit thrash (Andorra Code 0.1.28 cycle-detector
//   shell_churn / edit_thrash; Nomos read-spiral protection), RED_STREAK,
//   FINAL_MILE and POST_EDIT advisories (angelX, MIT), verification verdict
//   parsing and replayable-command normalization (Andorra Code checks.js).
// Probe-spiral stays advisory by default: angelX's advisory book records that a
// DeepSeek polyglot build solved 26/26 with voiced advice only, while builds
// that turned the same nudges into stops/denials lost hard tasks to probe loops.
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { DEFAULT_STATE_CHANGE_PATTERNS, resolveConfig } from './config.js';
import { assessTaskComplexity } from './complexity.js';
import { budgetFinalText, budgetHalfNoResultText, budgetHalfWrittenText, budgetStartText, budgetThreeQuarterText, } from './budget.js';
import { parseDeliverables } from './deliverables.js';
import { buildSampleTokens, classifyVerificationCommand } from './differential.js';
import { contractKey, hasContractEvidence, parseTaskContract } from './contract.js';
import { NO_EDIT_TEXT, RED_TEXT, REPEAT_WARN_TEXT, SAME_BATCH_TEXT, THRASH_TEXT, UNTESTED_TEXT, assertionFailureSummary, contractSteerText, cycleText, differentialSteerText, editThrashText, filteredFailureText, finalMileText, g10DenyText, haltTurnText, loopStopFact, missingDeliverablesText, postEditText, probeDeniedText, probeSpiralText, redStreakText, rewriteGuardText, stalledText, stalledStopText, stopCheckpointText, unproductiveWarnText, verifyAfterEditText, verifyEditBlockedText, } from './messages.js';
import { canonicalArguments, canonicalCall, compilePatterns, matchesAnyPattern, sha256, stripAnsi, } from './util.js';
const MUTATING_TOOLS = new Set(['edit', 'write', 'apply_patch', 'multi_edit', 'str_replace']);
function isEditTool(tool) {
    return MUTATING_TOOLS.has(tool);
}
function commandOf(args) {
    return typeof args?.command === 'string' ? args.command : '';
}
// Adopted from Andorra Code checks.js (replayableTestRun / stripOutputFilter):
// pipe stages that only trim or display output do not change which test run a
// command represents, so prior-failure accounting groups them together.
export function normalizeVerificationCommand(command) {
    let next = command.trim();
    for (let i = 0; i < 5; i += 1) {
        const before = next;
        next = next
            .replace(/^cd\s+[^\s;&]+\s*&&\s*/i, '')
            .replace(/\s*2>&1\s*$/i, '')
            .replace(/\s*\|\s*(?:tail|head)(?:\s+-n\s*\d+|\s+-\d+|\s+-c\s+\d+)?\s*$/i, '')
            .replace(/\s*\|\s*(?:cat|sed\s+-n\s+(?:'[^']*'|"[^"]*"|[0-9,$]+))\s*$/i, '')
            .replace(/\s*\|\s*(?:e?grep|rg)\b.*$/i, '')
            .replace(/\s*2>&1\s*$/i, '')
            .trim();
        if (next === before)
            break;
    }
    return next.replace(/\s+/g, ' ');
}
// Runner family, used so a green run still counts as "after a prior failure"
// when the display pipeline around the same runner changed (e.g. tail -30 vs
// tail -12). Andorra Code's checks.js replays the runner command itself.
export function verificationFamily(command) {
    const segments = normalizeVerificationCommand(command).toLowerCase().split(/[;&]+|\|\|?/).map((part) => part.trim());
    const runner = (part) => {
        if (/\bpytest\b/.test(part) || /python\d*\s+-m\s+pytest/.test(part))
            return 'pytest';
        if (/\bunittest\b/.test(part) || /python\d*\s+-m\s+unittest/.test(part))
            return 'unittest';
        if (/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|t)\b/.test(part))
            return 'npm-test';
        if (/\b(?:vitest)\b/.test(part))
            return 'vitest';
        if (/\b(?:jest)\b/.test(part))
            return 'jest';
        if (/\b(?:mocha|ava)\b/.test(part))
            return 'mocha';
        if (/\bnode\s+--test\b|\b--test\b/.test(part))
            return 'node-test';
        if (/\bgo\s+test\b/.test(part))
            return 'go-test';
        if (/\bcargo\s+(?:test|nextest)\b/.test(part))
            return 'cargo-test';
        if (/\bctest\b/.test(part))
            return 'ctest';
        if (/\bmake\s+(?:test|check)\b/.test(part))
            return 'make-test';
        if (/\b(?:dotnet|mix|dart|zig\s+build)\s+test\b/.test(part))
            return 'other-test';
        return null;
    };
    for (const segment of segments) {
        const family = runner(segment);
        if (family)
            return family;
    }
    return normalizeVerificationCommand(command).toLowerCase();
}
// A verification command whose output is piped through head/tail/grep/sed
// discards the expected/received diff the model needs to diagnose a failure.
// Andorra Code checks.js treats the same pipe stages as display-only filters
// (stripOutputFilter); the advisory below asks for the unfiltered output.
export function hasDisplayFilter(command) {
    const c = command.trim();
    if (!c)
        return false;
    return /\|\s*(?:tail|head|cat|more|less|sort|uniq|cut|tr|wc|awk|sed\s+-n|(?:e?grep|rg)\b)/i.test(c);
}
// A pipe, `||` or trailing `; cmd` after the verifier takes the exit status
// from the verifier, so an exit code of 0 does not prove the tests passed
// (e.g. `npx jest x | tail -8; rm -f x`). Such a run only counts as green
// when a configured G9 value assertion passed on its output.
export function verificationStatusMasked(command) {
    const masked = maskQuotedSpans(stripHeredocBodies(command));
    // A newline starts a new shell command just like `;`: `pytest -q\nrm tmp`
    // takes its exit status from `rm`, not from pytest. Ignore blank/comment
    // lines and trailing newlines so a plain single verifier is not flagged.
    const withoutComments = masked.split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !line.startsWith('#'))
        .join('\n');
    if (/[\n;]\s*[^\s#]/.test(withoutComments))
        return true;
    if (/\|\|/.test(masked))
        return true;
    if (/(?<!\|)\|(?!\|)/.test(masked))
        return true;
    const withoutRedirects = masked.replace(/\d*>&\d+/g, ' ');
    if (/(?<!&)&(?![&])/.test(withoutRedirects))
        return true;
    return false;
}
// A masked-exit run (pipe / trailing `; cmd`) is still accepted when the kept
// output contains an explicit non-zero passing summary line; "(no output)"
// from a failed `&&` chain must never count as green.
export function hasExplicitPassSummary(text) {
    if (!text)
        return false;
    if (/(?:^|\s)([1-9]\d*)\s+(?:passed|passing)\b/i.test(text))
        return true;
    if (/(?:^|\s)([1-9]\d*)\s+pass\b/i.test(text))
        return true;
    if (/^\s*ok\s+\S+/m.test(text))
        return true;
    return false;
}
// Code-execution probes that import the module under test and return a result
// never seen before are diagnostics, not a read spiral (py-pov step12 was
// refused mid-investigation). Non-import shell probes still spend the budget.
export function looksLikeProjectDiagnostic(command) {
    if (!/\b(?:python3?|node|deno|bun|ruby|perl)\b/i.test(command))
        return false;
    if (/\bfrom\s+[A-Za-z_][\w.]*\s+import\b/.test(command))
        return true;
    if (/\bimport\s+[A-Za-z_][\w.]*\b/.test(command))
        return true;
    if (/\bimport\s+[^\n]*\bfrom\s+['"]\.{0,2}\//.test(command))
        return true;
    if (/\brequire\s*\(\s*['"]\.{0,2}\//.test(command))
        return true;
    return false;
}
// Heredoc bodies (`cat > /tmp/x.mjs <<'EOF' ... EOF`) are data, not shell
// syntax; scanning them as shell made JS arrow functions (`=>`) look like
// redirects and hid a probe loop behind a false "mutating shell" verdict.
export function stripHeredocBodies(command) {
    const lines = command.split(/\r?\n/);
    const out = [];
    let delimiter = null;
    for (const line of lines) {
        if (delimiter !== null) {
            if (line.trim() === delimiter)
                delimiter = null;
            continue;
        }
        out.push(line);
        const match = line.match(/<<-?(?!<)\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/);
        if (match)
            delimiter = match[2];
    }
    return out.join('\n');
}
function maskQuotedSpans(command) {
    return command.replace(/'(?:[^']|'\\'')*'|"(?:[^"\\]|\\.)*"/g, (span) => ' '.repeat(span.length));
}
// Shell commands that edit workspace files count as productive work rather
// than probes (sed -i, tee, redirects to non-scratch targets, patch).
export function looksMutatingShell(command) {
    const raw = stripHeredocBodies(command).trim();
    if (!raw)
        return false;
    const c = maskQuotedSpans(raw);
    if (/\bsed\s+(?:-[A-Za-z]*i\b|--in-place)|\bperl\s+-[A-Za-z]*i/.test(c)) {
        const sedTargets = raw.match(/\bsed\s+(?:-[A-Za-z]*i\b|--in-place)[^\n;|&]*/gi) ?? [];
        return sedTargets.some((part) => {
            const tokens = part.trim().split(/\s+/);
            const target = tokens[tokens.length - 1] ?? '';
            return !/^(?:\/tmp\/|\/var\/tmp\/)/i.test(target);
        });
    }
    if (/\bpatch\b|\btee\s+(?!\/dev\/null)/.test(c))
        return true;
    const redirect = /(?<![=<>-])(?:>>?)(?!=)|\bout-file\b|\bset-content\b|\badd-content\b/gi;
    let match;
    while ((match = redirect.exec(c)) !== null) {
        const rest = raw.slice(match.index + match[0].length).split(/[\n;|&]/)[0] ?? '';
        const first = rest.trim().split(/\s+/)[0] ?? '';
        const target = first.replace(/^["']|["']$/g, '');
        if (!target || target.startsWith('-') || target === '/dev/null' || target === 'nul' || target === '$null')
            continue;
        if (/^(?:\/tmp\/|\/var\/tmp\/|\$TMP|%TEMP%|%TMP%|[A-Za-z]:\\.*\\[Tt]emp\\)/i.test(target))
            continue;
        return true;
    }
    return false;
}
// Andorra Code checks.js hasEmptyTestRunSummary: an exit-0 run that executed
// zero tests is not a green verification.
export function looksLikeEmptyTestRun(text) {
    const clean = stripAnsi(text);
    if (/\b[1-9]\d*\s+passed\b/i.test(clean))
        return false;
    return /(?:^|\n)\s*(?:no tests ran|no tests? (?:found|collected)|collected 0 items|Ran 0 tests?|\[no test files\]|Tests:\s+0 passed|test result: ok\. 0 passed|0 passed[^\n]*0 failed)/i.test(clean);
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
function normalizedRewriteText(text) {
    return text.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trim();
}
function multisetJaccard(left, right) {
    if (left.length === 0 && right.length === 0)
        return 1;
    if (left.length === 0 || right.length === 0)
        return 0;
    const counts = new Map();
    for (const item of left)
        counts.set(item, (counts.get(item) ?? 0) + 1);
    let intersection = 0;
    for (const item of right) {
        const count = counts.get(item) ?? 0;
        if (count > 0) {
            intersection += 1;
            counts.set(item, count - 1);
        }
    }
    return intersection / (left.length + right.length - intersection);
}
function shingleJaccard(left, right, width = 4) {
    const a = left.slice(0, 20000);
    const b = right.slice(0, 20000);
    if (a.length < width || b.length < width)
        return a === b ? 1 : 0;
    const shingles = (text) => {
        const out = new Set();
        for (let i = 0; i <= text.length - width; i += 1)
            out.add(text.slice(i, i + width));
        return out;
    };
    const sa = shingles(a);
    const sb = shingles(b);
    let intersection = 0;
    for (const item of sa)
        if (sb.has(item))
            intersection += 1;
    const union = sa.size + sb.size - intersection;
    return union === 0 ? 1 : intersection / union;
}
/**
 * P3 rewrite similarity: line multiset Jaccard catches a large file rewritten
 * with a tiny diff; character 4-gram Jaccard still catches tiny one-line files.
 */
export function rewriteSimilarity(previous, next) {
    const a = normalizedRewriteText(previous);
    const b = normalizedRewriteText(next);
    if (a === b)
        return 1;
    if (!a || !b)
        return 0;
    const aLines = a.split('\n').map((line) => line.trim()).filter(Boolean);
    const bLines = b.split('\n').map((line) => line.trim()).filter(Boolean);
    return Math.max(multisetJaccard(aLines, bLines), shingleJaccard(a, b));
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
    // G11 state
    probeStreak = 0;
    probeResultHashes = new Set();
    editsSinceVerification = new Map();
    editThrashAlerted = new Map();
    familySawFailure = new Map();
    lastFailureFirst = null;
    finalMileSent = false;
    filteredFailureAdvised = new Set();
    postEditSent = false;
    // P1 write-then-verify gate and P3 blind whole-file rewrite guard.
    verificationPending = false;
    verifyGateBlocks = 0;
    verifySteerTurn = 0;
    lastVerificationCommand = null;
    lastEditedFile = '';
    writeCountsSinceGreen = new Map();
    lastWriteContent = new Map();
    writeVerifiedSinceLastWrite = new Set();
    // P2 tail-only duplicate read-only result receipting.
    readResultBuckets = new Map();
    readResultEntryCount = 0;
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
    contractItems = [];
    contractSteered = new Set();
    observedContractText = '';
    g12SteerTurn = 0;
    g12SteersThisTurn = 0;
    g1HaltPending = false;
    g1HaltCount = 0;
    g1HaltTool = '';
    g1HaltSigHash = '';
    softHaltSent = false;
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
            contractItems: this.contractItems.map((item) => ({ kind: item.kind, tokens: [...item.tokens], quote: item.quote })),
            contractSteered: [...this.contractSteered],
            stepLimit: this.stepLimit,
            baseStepLimit: this.cfg.g3.stepLimit,
            complexityScore: this.complexityScore,
            complexityReasons: [...this.complexityReasons],
            budgetTierSent: this.budgetTierSent,
            probeStreak: this.probeStreak,
            editsSinceVerification: Object.fromEntries(this.editsSinceVerification),
            finalMileSent: this.finalMileSent,
            verificationPending: this.verificationPending,
            verifyGateBlocks: this.verifyGateBlocks,
            lastVerificationCommand: this.lastVerificationCommand,
            writeCountsSinceGreen: Object.fromEntries(this.writeCountsSinceGreen),
            writeVerifiedSinceLastWrite: [...this.writeVerifiedSinceLastWrite],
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
                this.g12SteerTurn = 0;
                this.g12SteersThisTurn = 0;
                this.g1HaltPending = false;
                this.probeStreak = 0;
                this.finalMileSent = false;
                this.filteredFailureAdvised.clear();
                this.postEditSent = false;
                this.verificationPending = false;
                this.verifyGateBlocks = 0;
                this.verifySteerTurn = 0;
                this.lastEditedFile = '';
                this.softHaltSent = false;
            }
            this.turn = turn;
        }
        if (step !== this.step && this.concludedTurnReason === 'stalled')
            this.concludedTurnReason = null;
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
        this.contractItems = this.cfg.g12.enabled ? parseTaskContract(this.taskText) : [];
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
        this.probeStreak = 0;
        this.probeResultHashes.clear();
        this.filteredFailureAdvised.clear();
        this.postEditSent = false;
        this.verificationPending = false;
        this.verifyGateBlocks = 0;
        this.verifySteerTurn = 0;
        this.softHaltSent = false;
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
        // A G1 halt must still fire after a stalled G3 conclusion: when a steer
        // pulls the model into another step, repeated refused calls would otherwise
        // loop without the turn ending.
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
        if (this.concludedTurnReason !== null)
            return null;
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
    /**
     * P4: turn-ending events are delivered as a normal assistant-step instruction
     * first instead of returning `{kind:'reject'}` from `agent/pre-step`.
     * DSH treats reject as a blocked turn and headless exits 1; a steer lets the
     * model emit its final answer normally (exit 0). If the model ignores the
     * first STOP instruction, the next pending halt is a hard reject and the
     * adapter classifies the explicit `turn_end: blocked` reason separately from
     * a process failure.
     */
    preStepStop() {
        const event = this.preStepReject();
        if (!event)
            return null;
        const hard = this.softHaltSent;
        this.softHaltSent = true;
        const details = { ...(event.details ?? {}), stopMode: hard ? 'reject' : 'steer' };
        const nextEvent = { ...event, details };
        if (hard)
            return { event: nextEvent, hard: true };
        if (event.rule === 'g1') {
            return {
                event: nextEvent,
                text: haltTurnText(event.tool || 'tool', event.count),
            };
        }
        return {
            event: nextEvent,
            text: stalledStopText(event.count, this.lastVerificationSummary),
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
        const probeCommand = commandOf(input.arguments);
        if (this.cfg.g11.enabled && this.cfg.g11.denyProbes
            && this.probeStreak >= Math.max(1, Math.trunc(this.cfg.g11.probeStreak))
            && input.tool === 'bash'
            && !matchesAnyPattern(probeCommand, this.verificationPatterns)
            && !looksMutatingShell(probeCommand)
            // A project-code diagnostic that imports the module under test is how the
            // model gets new information; whether its output is novel can only be
            // known after it runs. Do not refuse it at pre-execute solely because the
            // probe budget is spent: onResult resets the budget for novel output and
            // keeps counting it for repeated output (G1/G3 still bound repetition).
            && !looksLikeProjectDiagnostic(probeCommand)) {
            meta.denied = true;
            const command = probeCommand;
            events.push({
                rule: 'g11',
                action: 'deny',
                tool: input.tool,
                sigHash,
                count: this.probeStreak,
                turn: meta.turn,
                step: meta.step,
                details: { kind: 'probe-denied', probeStreak: this.probeStreak, command: command.slice(0, 300), lastVerifier: this.lastVerificationSummary },
            });
            return { decision: 'deny', reason: probeDeniedText(this.probeStreak, this.lastVerificationSummary), meta, events };
        }
        if (this.consecutive.sigHash === sigHash)
            this.consecutive.count += 1;
        else
            this.consecutive = { sigHash, count: 1 };
        const count = this.consecutive.count;
        if (!this.cfg.g1.enabled)
            return this.applyEditGates(input, meta, sigHash, events);
        if (count >= this.cfg.g1.consecutiveDeny) {
            meta.denied = true;
            this.lastDenySeq = meta.seq;
            this.lastDenySignature = sigHash;
            // A repeat of an identical call that already produced an error gets a
            // targeted refusal (Andorra ToolFailureTracker: "Do not repeat the same
            // arguments — inspect the error") and does not halt the turn: the model
            // may simply be fumbling invalid edit arguments and can recover.
            const lastAllowedSame = [...this.history].reverse().find((entry) => entry.sigHash === sigHash && !entry.denied);
            const repeatedError = lastAllowedSame?.isError === true;
            // Edits are never turned into a halt: a repeated edit is refused with the
            // thrash guidance so the model can still try a corrected change (the
            // py-pig-latin/py-pov failure mode ended turns that were still editing).
            if (this.cfg.g1.haltTurnOnDeny && !repeatedError && !isEditTool(input.tool)) {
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
                details: { kind: repeatedError ? 'consecutive-error' : 'consecutive' },
            });
            const reason = repeatedError
                ? 'This exact tool call already failed with identical arguments; repeating it was refused and did not run.\n\nRead the error message, change the arguments or the approach, and do not send the same failing call again (for edit: old_string and new_string must differ and old_string must match exactly once).'
                : `${SAME_BATCH_TEXT}\n\nThis exact call has now been issued ${count} times in a row with identical arguments. It was refused and did not run.`;
            return { decision: 'deny', reason, meta, events };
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
                if (this.cfg.g1.haltTurnOnDeny && !isEditTool(input.tool)) {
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
        return this.applyEditGates(input, meta, sigHash, events);
    }
    editPathOf(args) {
        for (const key of ['file_path', 'path', 'file']) {
            if (typeof args?.[key] === 'string' && args[key].trim().length > 0)
                return args[key];
        }
        return '';
    }
    editContentOf(args) {
        return typeof args?.content === 'string' ? args.content : null;
    }
    suggestedVerificationCommand() {
        if (this.lastVerificationCommand)
            return this.lastVerificationCommand;
        const candidates = [
            ['pyproject.toml', 'pytest -q'],
            ['pytest.ini', 'pytest -q'],
            ['tox.ini', 'pytest -q'],
            ['setup.cfg', 'pytest -q'],
            ['package.json', 'npm test'],
            ['go.mod', 'go test ./...'],
            ['Cargo.toml', 'cargo test'],
        ];
        for (const [file, command] of candidates) {
            if (this.fileExists(file))
                return command;
        }
        return null;
    }
    observeReadOnlyResult(meta, tool, text, events) {
        if (!this.cfg.contextDedupe.enabled)
            return undefined;
        if (!new Set(['read', 'read_file', 'glob', 'grep']).has(tool))
            return undefined;
        const bytes = Buffer.byteLength(text, 'utf8');
        const minBytes = Math.max(0, Math.trunc(this.cfg.contextDedupe.minBytes));
        const maxBytes = Math.max(minBytes, Math.trunc(this.cfg.contextDedupe.maxBytes));
        if (bytes < minBytes || bytes > maxBytes)
            return undefined;
        const minRepeats = Math.max(2, Math.trunc(this.cfg.contextDedupe.minRepeats));
        const maxEntries = Math.max(1, Math.trunc(this.cfg.contextDedupe.maxEntries));
        const hash = sha256(text);
        const bucket = this.readResultBuckets.get(hash) ?? [];
        let entry = bucket.find((candidate) => candidate.content === text);
        if (!entry) {
            if (this.readResultEntryCount >= maxEntries)
                return undefined;
            entry = {
                hash,
                content: text,
                count: 1,
                firstSeq: meta.seq,
                firstTool: tool,
                firstStep: meta.step,
            };
            bucket.push(entry);
            this.readResultBuckets.set(hash, bucket);
            this.readResultEntryCount += 1;
            return undefined;
        }
        entry.count += 1;
        if (entry.count < minRepeats)
            return undefined;
        const receipt = `[dsh-angel dedupe] Same read-only result as call #${entry.firstSeq} (${entry.firstTool}, step ${entry.firstStep}); sha256=${hash.slice(0, 16)}; seen ${entry.count}x; ${bytes}B. First full copy remains above; not new evidence.`;
        const receiptBytes = Buffer.byteLength(receipt, 'utf8');
        const savedBytes = bytes - receiptBytes;
        if (savedBytes <= 0)
            return undefined;
        events.push({
            rule: 'dedupe',
            action: 'fold',
            tool,
            sigHash: meta.sigHash,
            count: entry.count,
            turn: meta.turn,
            step: meta.step,
            details: {
                kind: 'duplicate-read-result',
                firstSeq: entry.firstSeq,
                firstTool: entry.firstTool,
                firstStep: entry.firstStep,
                resultHash: hash,
                occurrences: entry.count,
                bytes,
                receiptBytes,
                savedBytes,
            },
        });
        return { text: receipt, savedBytes };
    }
    /**
     * P1/P3 gates run only after G1 had its chance to refuse an identical call,
     * so a G1 denial is never double-counted as a gate denial. Both gates are
     * advisory-configurable, leave `edit` available, and never mutate the
     * denied call's write history.
     */
    applyEditGates(input, meta, sigHash, events) {
        if (this.cfg.g5.enabled && this.cfg.g5.verifyAfterEdit && isEditTool(meta.tool) && this.verificationPending) {
            const maxBlocks = Math.max(1, Math.trunc(this.cfg.g5.verifyGateMaxBlocks));
            if (this.verifyGateBlocks < maxBlocks) {
                this.verifyGateBlocks += 1;
                meta.denied = true;
                this.lastDenySeq = meta.seq;
                this.lastDenySignature = sigHash;
                const file = this.editPathOf(input.arguments) || this.lastEditedFile || '(edited file)';
                const command = this.suggestedVerificationCommand();
                events.push({
                    rule: 'g5',
                    action: 'deny',
                    tool: meta.tool,
                    sigHash,
                    count: this.verifyGateBlocks,
                    turn: meta.turn,
                    step: meta.step,
                    details: {
                        kind: 'verify-before-edit',
                        file,
                        blocks: this.verifyGateBlocks,
                        maxBlocks,
                        lastEditedFile: this.lastEditedFile,
                        suggestedCommand: command,
                    },
                });
                return {
                    decision: 'deny',
                    reason: verifyEditBlockedText(file, command, this.verifyGateBlocks),
                    meta,
                    events,
                };
            }
        }
        if (meta.tool === 'write' && this.cfg.g11.enabled && this.cfg.g11.rewriteGuard) {
            const rawPath = this.editPathOf(input.arguments);
            const content = this.editContentOf(input.arguments);
            if (rawPath && content !== null) {
                const key = this.resolvePath(rawPath);
                const count = this.writeCountsSinceGreen.get(key) ?? 0;
                const previous = this.lastWriteContent.get(key);
                const similarity = previous === undefined ? 0 : rewriteSimilarity(previous, content);
                const threshold = Math.min(1, Math.max(0, this.cfg.g11.rewriteSimilarity));
                const limit = Math.max(1, Math.trunc(this.cfg.g11.rewriteLimit));
                const verified = this.writeVerifiedSinceLastWrite.has(key);
                let reason = null;
                if (count > 0 && previous !== undefined && similarity >= threshold)
                    reason = 'similarity';
                else if (count >= limit && !verified)
                    reason = 'limit';
                if (reason !== null) {
                    meta.denied = true;
                    this.lastDenySeq = meta.seq;
                    this.lastDenySignature = sigHash;
                    events.push({
                        rule: 'g11',
                        action: 'deny',
                        tool: meta.tool,
                        sigHash,
                        count,
                        turn: meta.turn,
                        step: meta.step,
                        details: {
                            kind: reason === 'similarity' ? 'rewrite-similar' : 'rewrite-limit',
                            file: rawPath,
                            writeCount: count,
                            rewriteLimit: limit,
                            similarity: Number(similarity.toFixed(4)),
                            rewriteSimilarity: threshold,
                            verifiedSinceLastWrite: verified,
                        },
                    });
                    return {
                        decision: 'deny',
                        reason: rewriteGuardText(rawPath, count, limit, reason),
                        meta,
                        events,
                    };
                }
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
        if (!denied && this.cfg.g12.enabled && this.contractItems.length > 0) {
            const parts = [];
            if (command.length > 0)
                parts.push(command);
            if (editTool) {
                for (const key of ['content', 'new_string', 'patch', 'input', 'file_text']) {
                    const value = args?.[key];
                    if (typeof value === 'string')
                        parts.push(value);
                }
            }
            if (parts.length > 0) {
                const addition = parts.join('\n');
                const room = 200000 - this.observedContractText.length;
                if (room > 0)
                    this.observedContractText += '\n' + addition.slice(0, room);
            }
        }
        this.history.push({
            seq: meta.seq,
            sigHash: meta.sigHash,
            resultHash: resultFingerprint,
            tool,
            isEdit: editTool,
            isVerification: verificationCall,
            isError: result.isError,
            denied,
        });
        if (this.history.length > 96)
            this.history.splice(0, this.history.length - 96);
        let dedupe;
        if (!denied && !result.isError) {
            dedupe = this.observeReadOnlyResult(meta, tool, text, events);
        }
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
            this.probeStreak = 0;
            if (!result.isError && !denied) {
                this.editedThisTurn = true;
                this.editedSinceTest = true;
                this.nonVerificationSinceEdit = 0;
                this.editedSuccessfully = true;
                this.probeResultHashes.clear();
                this.filteredFailureAdvised.clear();
                this.verificationPending = true;
                this.verifyGateBlocks = 0;
                this.lastEditedFile = editPath || '(unknown-path)';
                if (this.cfg.g11.enabled && this.cfg.g11.postEdit && !this.postEditSent
                    && !(this.cfg.g5.enabled && this.cfg.g5.verifyAfterEdit)) {
                    this.postEditSent = true;
                    notices.push({
                        rule: 'g11',
                        action: 'notice',
                        tool,
                        sigHash: meta.sigHash,
                        count: 1,
                        turn: meta.turn,
                        step: meta.step,
                        details: { kind: 'post-edit', file: editPath || '(unknown-path)' },
                        text: postEditText(editPath || '(unknown-path)'),
                    });
                }
                if (this.cfg.g5.enabled && this.cfg.g5.verifyAfterEdit) {
                    const file = editPath || '(unknown-path)';
                    const command = this.suggestedVerificationCommand();
                    notices.push({
                        rule: 'g5',
                        action: 'notice',
                        tool,
                        sigHash: meta.sigHash,
                        count: 1,
                        turn: meta.turn,
                        step: meta.step,
                        details: { kind: 'verify-after-edit', file, suggestedCommand: command },
                        text: verifyAfterEditText(file, command),
                    });
                }
                if (tool === 'write') {
                    const rawWritePath = this.editPathOf(args) || editPath;
                    const writeContent = this.editContentOf(args)
                        ?? (typeof result.value?.after === 'string' ? result.value.after : null);
                    if (rawWritePath && writeContent !== null) {
                        const writeKey = this.resolvePath(rawWritePath);
                        this.writeCountsSinceGreen.set(writeKey, (this.writeCountsSinceGreen.get(writeKey) ?? 0) + 1);
                        this.lastWriteContent.set(writeKey, writeContent);
                        this.writeVerifiedSinceLastWrite.delete(writeKey);
                    }
                }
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
                if (this.cfg.g11.enabled) {
                    const fileKey = key;
                    const edits = (this.editsSinceVerification.get(fileKey) ?? 0) + 1;
                    this.editsSinceVerification.set(fileKey, edits);
                    const target = Math.max(1, Math.trunc(this.cfg.g11.editThrash));
                    const cooldown = Math.max(1, Math.trunc(this.cfg.g11.editThrashCooldown));
                    const lastAlerted = this.editThrashAlerted.get(fileKey) ?? 0;
                    if (edits >= target && (lastAlerted === 0 || edits >= lastAlerted + cooldown)) {
                        this.editThrashAlerted.set(fileKey, edits);
                        notices.push({
                            rule: 'g11',
                            action: 'notice',
                            tool,
                            sigHash: meta.sigHash,
                            count: edits,
                            turn: meta.turn,
                            step: meta.step,
                            details: {
                                kind: 'edit-thrash',
                                file: fileKey,
                                editCount: edits,
                                lastVerifier: this.lastVerificationSummary,
                                firstFailure: this.lastFailureFirst,
                            },
                            text: editThrashText(fileKey, edits, this.lastVerificationSummary, this.lastFailureFirst),
                        });
                    }
                }
            }
        }
        if (verificationCall && !denied) {
            const verifyAfterEditPending = this.verificationPending
                && this.cfg.g5.enabled && this.cfg.g5.verifyAfterEdit;
            // Any real verifier attempt (green, red or broken) satisfies the P1
            // "test before the next edit" requirement; only a green result resets
            // the P3 since-last-green rewrite counters below.
            this.verificationPending = false;
            this.verifyGateBlocks = 0;
            this.lastVerificationCommand = command;
            for (const writeKey of this.writeCountsSinceGreen.keys()) {
                this.writeVerifiedSinceLastWrite.add(writeKey);
            }
            this.verificationCount += 1;
            if (classifyVerificationCommand(command, this.sampleTokens) === 'independent') {
                this.independentVerificationCount += 1;
            }
            const cmdKey = normalizeVerificationCommand(command);
            const family = verificationFamily(command);
            const cmd = this.commands.get(cmdKey) ?? { runs: 0, sawFailure: false };
            const previousFailed = cmd.sawFailure || this.familySawFailure.get(family) === true;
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
            else if (hasFailureIndicators(text) || looksLikeEmptyTestRun(text)) {
                outcome = 'failed';
            }
            else {
                outcome = 'passed';
            }
            this.probeStreak = 0;
            // G9: value assertions only decide green when exit code is 0 and no
            // failure indicators were seen. A failed assertion turns the run into a
            // red fact visible to G4.
            let assertionReasons = [];
            let assertionsChecked = 0;
            if (outcome !== 'broken' && exitCode === 0 && !result.isError && !hasFailureIndicators(text)
                && this.cfg.g5.enabled && this.cfg.g5.assertions.length > 0) {
                const stdoutText = typeof result.stdout === 'string' ? result.stdout : text;
                const evaluated = this.evaluateAssertions(command, cmdKey, stdoutText, tool, meta, events);
                assertionsChecked = evaluated.checked;
                assertionReasons = evaluated.reasons;
                if (assertionReasons.length > 0)
                    outcome = 'failed';
            }
            if (outcome === 'passed' && verificationStatusMasked(command) && assertionsChecked === 0 && !hasExplicitPassSummary(text)) {
                outcome = 'broken';
                brokenReason = 'exit status masked by a pipe or trailing command; run the verifier as the final command without pipes';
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
                    this.familySawFailure.set(family, true);
                    const failures = parseFailureSignatures(text);
                    if (failures.length > 0)
                        this.lastFailureFirst = failures[0];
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
                    if (this.cfg.g11.enabled) {
                        const target = Math.max(1, Math.trunc(this.cfg.g11.redStreak));
                        if (this.redStreak >= target && (this.redStreak - target) % target === 0) {
                            notices.push({
                                rule: 'g11',
                                action: 'notice',
                                tool,
                                sigHash: meta.sigHash,
                                count: this.redStreak,
                                turn: meta.turn,
                                step: meta.step,
                                details: {
                                    kind: 'red-streak',
                                    redStreak: this.redStreak,
                                    lastVerifier: summary,
                                    firstFailure: this.lastFailureFirst,
                                },
                                text: redStreakText(this.redStreak, summary, this.lastFailureFirst),
                            });
                        }
                        if (this.cfg.g11.filteredFailureNotice && hasDisplayFilter(command) && !this.filteredFailureAdvised.has(family)) {
                            this.filteredFailureAdvised.add(family);
                            notices.push({
                                rule: 'g11',
                                action: 'notice',
                                tool,
                                sigHash: meta.sigHash,
                                count: this.redStreak,
                                turn: meta.turn,
                                step: meta.step,
                                details: {
                                    kind: 'filtered-failure',
                                    command: command.slice(0, 300),
                                    lastVerifier: summary,
                                    firstFailure: this.lastFailureFirst,
                                },
                                text: filteredFailureText(summary, this.lastFailureFirst),
                            });
                        }
                    }
                }
                else {
                    this.lastVerificationOutcome = 'passed';
                    this.lastVerificationSummary = summary;
                    this.redStreak = 0;
                    this.lastFailureFirst = null;
                    this.filteredFailureAdvised.clear();
                    this.editsSinceVerification.clear();
                    this.editThrashAlerted.clear();
                    this.writeCountsSinceGreen.clear();
                    this.lastWriteContent.clear();
                    this.writeVerifiedSinceLastWrite.clear();
                    this.editedSinceTest = false;
                    this.nonVerificationSinceEdit = 0;
                    if (firstRun)
                        progress = true;
                    // A first-try green counts when a configured G9 value assertion
                    // confirmed real pass output (arcus check = exit code + value check);
                    // otherwise require a prior red run to avoid misreading a no-op run.
                    if (this.cfg.g5.enabled && (previousFailed || !this.cfg.g5.requirePriorFailure
                        || assertionsChecked > 0 || verifyAfterEditPending)) {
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
        if (this.cfg.g11.enabled && !denied && !editTool && !verificationCall) {
            const stateChanged = stateChangeCall && !result.isError && exitCode === 0;
            const mutatingShell = tool === 'bash' && looksMutatingShell(command);
            if (stateChanged || mutatingShell) {
                this.probeStreak = 0;
            }
            else {
                const novelProbeResult = !this.probeResultHashes.has(resultFingerprint);
                this.probeResultHashes.add(resultFingerprint);
                const diagnosticProbe = tool === 'bash' && novelProbeResult && looksLikeProjectDiagnostic(command);
                if (diagnosticProbe) {
                    // Novel project-diagnostic output is information, not a read spiral.
                    this.probeStreak = 0;
                }
                else {
                    this.probeStreak += 1;
                    const limit = Math.max(1, Math.trunc(this.cfg.g11.probeStreak));
                    if (this.probeStreak === limit || (this.probeStreak > limit && this.probeStreak % limit === 0)) {
                        notices.push({
                            rule: 'g11',
                            action: 'notice',
                            tool,
                            sigHash: meta.sigHash,
                            count: this.probeStreak,
                            turn: meta.turn,
                            step: meta.step,
                            details: {
                                kind: 'probe-spiral',
                                probeStreak: this.probeStreak,
                                lastVerifier: this.lastVerificationSummary,
                                denyProbes: this.cfg.g11.denyProbes,
                            },
                            text: probeSpiralText(this.probeStreak, this.lastVerificationSummary, this.cfg.g11.denyProbes),
                        });
                    }
                }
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
        if (this.cfg.g11.enabled && this.cfg.g3.enabled && !greenConclude && !stalledConclude && !this.finalMileSent) {
            const reserve = Math.max(1, Math.trunc(this.cfg.g11.finalMileSteps));
            if (meta.step >= Math.max(1, this.stepLimit - reserve)) {
                this.finalMileSent = true;
                notices.push({
                    rule: 'g11',
                    action: 'notice',
                    tool,
                    sigHash: meta.sigHash,
                    count: meta.step,
                    turn: meta.turn,
                    step: meta.step,
                    details: {
                        kind: 'final-mile',
                        step: meta.step,
                        stepLimit: this.stepLimit,
                        editedThisTurn: this.editedThisTurn,
                        lastVerifier: this.lastVerificationSummary,
                    },
                    text: finalMileText(meta.step, this.stepLimit, this.editedThisTurn),
                });
            }
        }
        const conclude = greenConclude || stalledConclude;
        if (conclude) {
            // A concluding turn receives no further model call; do not inject or log
            // notices the model would never see. The stalled fact travels via
            // agent/turn-stopping (G4) instead.
            return {
                notices: [],
                events,
                conclude: true,
                concludeReason: greenConclude ? 'green' : 'stalled',
                ...(dedupe ? { dedupe } : {}),
            };
        }
        return { notices, events, conclude: false, ...(dedupe ? { dedupe } : {}) };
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
        // A graceful G1/G3 halt is a deliberate end of the turn. Do not let G4/G7/
        // G8/G12 stop-checkpoint steers reopen it after the model has complied and
        // produced its final answer; that made the old "halt" keep running extra
        // steps and defeated its purpose. A new user message resets this flag.
        if (this.softHaltSent)
            return { facts: [], events: [] };
        if (!this.cfg.g4.enabled && !this.cfg.g7.enabled && !this.cfg.g8.enabled && !this.cfg.g12.enabled
            && !(this.cfg.g5.enabled && this.cfg.g5.verifyAfterEdit)) {
            return { facts: [], events: [] };
        }
        const events = [];
        const sections = [];
        const factKinds = [];
        if (this.cfg.g5.enabled && this.cfg.g5.verifyAfterEdit && this.verificationPending
            && this.concludedTurnReason !== 'green' && this.verifySteerTurn !== turn) {
            this.verifySteerTurn = turn;
            const file = this.lastEditedFile || '(edited file)';
            const command = this.suggestedVerificationCommand();
            sections.push(verifyAfterEditText(file, command));
            factKinds.push('verify-after-edit');
            events.push({
                rule: 'g5',
                action: 'steer',
                tool: '',
                sigHash: '',
                count: 1,
                turn,
                step: this.step,
                details: { kind: 'verify-before-finish', file, suggestedCommand: command },
            });
        }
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
        if (this.cfg.g12.enabled && this.contractItems.length > 0) {
            if (this.g12SteerTurn !== turn) {
                this.g12SteerTurn = turn;
                this.g12SteersThisTurn = 0;
            }
            const unmet = [];
            for (const item of this.contractItems) {
                const key = contractKey(item);
                if (this.contractSteered.has(key))
                    continue;
                if (hasContractEvidence(item, this.observedContractText)) {
                    this.contractSteered.add(key);
                    continue;
                }
                if (this.g12SteersThisTurn >= Math.max(1, this.cfg.g12.maxSteersPerTurn))
                    break;
                this.contractSteered.add(key);
                this.g12SteersThisTurn += 1;
                unmet.push(item);
            }
            if (unmet.length > 0) {
                sections.push(contractSteerText(unmet));
                for (const item of unmet)
                    factKinds.push(`contract-${item.kind}`);
                events.push({
                    rule: 'g12',
                    action: 'steer',
                    tool: '',
                    sigHash: '',
                    count: unmet.length,
                    turn,
                    step: this.step,
                    details: {
                        kind: 'contract-steer',
                        contracts: unmet.map((item) => ({ kind: item.kind, tokens: item.tokens, number: item.number, quote: item.quote })),
                        steerIndex: this.g12SteersThisTurn,
                    },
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
            if (this.cfg.g4.checkEditedUntested && this.editedSinceTest
                && !(this.cfg.g5.enabled && this.cfg.g5.verifyAfterEdit)) {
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
