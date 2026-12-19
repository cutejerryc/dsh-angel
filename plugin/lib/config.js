// Ported from cherryX devtools/dsh-guard (prompt C session).
// G7/G8/G9 additions are from dsh-angel (prompt D session):
//   G7 differential verification steer (tunc, mechanism doc appendix B),
//   G8 deliverable gate (arcus, appendix C.1),
//   G9 value assertions in G5 verification config (arcus check protocol, appendix C.3/C.5).
// P2 additions (prompt D session, second round):
//   G10 pre-execute rule interception (arcus FH_RULES),
//   suzent-style four-level budget pacing,
//   pi-prime style simplified Smart Fold for pytest/vitest/go test pass runs,
//   adaptive G3 step limit from task complexity.
// G11 additions (2026-12-19, community-harness follow-up):
//   non-convergence circuit breaker: probe-spiral budget (Andorra cycle-detector
//   shell churn + nomos read-spiral protection), per-file edit thrash since the
//   last passing verification (Andorra edit_thrash), RED_STREAK and FINAL_MILE
//   advisories ported from angelX (MIT).
export const DEFAULT_VERIFICATION_PATTERNS = [
    '\\bpytest\\b',
    '\\bpython(?:3)?\\s+-m\\s+(?:pytest|unittest)\\b',
    '\\bnpm\\s+(?:test|t|run\\s+test)\\b',
    '\\b(?:npx|pnpm|yarn|bun)\\s+(?:run\\s+)?(?:test|vitest|jest|mocha|ava)\\b',
    '\\b(?:node\\s+)?--test\\b',
    '\\bgo\\s+test\\b',
    '\\bcargo\\s+(?:test|nextest)\\b',
    '\\b(?:vitest|jest|mocha|ava)\\b',
    '\\bunittest\\b',
    '\\b(?:dotnet|mix|dart|zig\\s+build)\\s+test\\b',
    '\\bctest\\b',
    '\\bmake\\s+(?:test|check)\\b',
];
export const DEFAULT_STATE_CHANGE_PATTERNS = [
    '\\b(?:pip|pip3|python\\s+-m\\s+pip)\\s+(?:install|uninstall)\\b',
    '\\b(?:npm|pnpm|yarn|bun)\\s+(?:install|i|ci|add|remove)\\b',
    '\\bgo\\s+(?:build|mod|get|install)\\b',
    '\\bcargo\\s+(?:build|check|fetch|install)\\b',
    '\\b(?:make|cmake|ninja)\\b',
    '\\b(?:apt|apt-get|choco|winget)\\s+install\\b',
];
export const DEFAULT_G10_PATTERNS = [
    '\\b(?:curl|wget)\\b',
    '\\b(?:Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\\b',
    '\\b(?:nc|ncat|netcat|telnet)\\b',
    '\\b(?:ssh|scp|sftp|ftp)\\b',
    '\\b(?:python[0-9.]*|node)\\b[^\\n]*(?:urllib|requests|httpx|fetch\\s*\\()',
    '\\b(?:stockfish|lc0)\\b',
];
export const DEFAULT_CONFIG = {
    enabled: true,
    logPath: '',
    g1: {
        enabled: true,
        consecutiveWarn: 2,
        consecutiveDeny: 3,
        windowSize: 12,
        windowMinCount: 4,
        haltTurnOnDeny: false,
    },
    g2: {
        enabled: true,
        windowSize: 10,
        periods: [2, 3],
        repeats: 3,
        reshow: 4,
    },
    g3: {
        enabled: true,
        warnAfter: 6,
        strongAfter: 12,
        stepLimit: 30,
        adaptive: {
            enabled: false,
            maxSteps: 30,
            stepScale: 2,
        },
    },
    g4: {
        enabled: true,
        checkLastTestFailed: true,
        checkEditedUntested: true,
        checkNoEdit: true,
        checkLooping: true,
    },
    g5: {
        enabled: true,
        patterns: DEFAULT_VERIFICATION_PATTERNS,
        requirePriorFailure: true,
        assertions: [],
        verifyAfterEdit: false,
        verifyGateMaxBlocks: 2,
    },
    g6: {
        enabled: true,
        thrashThreshold: 3,
        untestedAfter: 3,
    },
    g7: {
        enabled: true,
        minVariedInputs: 2,
    },
    g8: {
        enabled: true,
        maxSteersPerTurn: 3,
    },
    g12: {
        enabled: true,
        maxSteersPerTurn: 2,
    },
    g10: {
        enabled: false,
        patterns: DEFAULT_G10_PATTERNS,
        allowLocalhost: true,
    },
    g11: {
        enabled: true,
        probeStreak: 8,
        denyProbes: false,
        filteredFailureNotice: false,
        postEdit: false,
        editThrash: 4,
        editThrashCooldown: 2,
        redStreak: 3,
        finalMileSteps: 4,
        rewriteGuard: false,
        rewriteLimit: 2,
        rewriteSimilarity: 0.9,
    },
    budget: {
        enabled: false,
        totalSeconds: 600,
        finalMinSeconds: 120,
    },
    smartFold: {
        enabled: false,
        minPassRun: 6,
        minTotalPassEntries: 8,
        minSavedBytes: 384,
    },
    contextDedupe: {
        enabled: false,
        minBytes: 200,
        minRepeats: 3,
        maxBytes: 262144,
        maxEntries: 64,
    },
};
function mergeRule(defaults, input) {
    return { ...defaults, ...(input ?? {}) };
}
export function resolveConfig(input) {
    const raw = input ?? {};
    return {
        enabled: raw.enabled ?? DEFAULT_CONFIG.enabled,
        logPath: raw.logPath ?? DEFAULT_CONFIG.logPath,
        g1: mergeRule(DEFAULT_CONFIG.g1, raw.g1),
        g2: mergeRule(DEFAULT_CONFIG.g2, raw.g2),
        g3: {
            ...mergeRule({ enabled: DEFAULT_CONFIG.g3.enabled, warnAfter: DEFAULT_CONFIG.g3.warnAfter, strongAfter: DEFAULT_CONFIG.g3.strongAfter, stepLimit: DEFAULT_CONFIG.g3.stepLimit }, raw.g3),
            adaptive: mergeRule(DEFAULT_CONFIG.g3.adaptive, raw.g3?.adaptive),
        },
        g4: mergeRule(DEFAULT_CONFIG.g4, raw.g4),
        g5: mergeRule(DEFAULT_CONFIG.g5, raw.g5),
        g6: mergeRule(DEFAULT_CONFIG.g6, raw.g6),
        g7: mergeRule(DEFAULT_CONFIG.g7, raw.g7),
        g8: mergeRule(DEFAULT_CONFIG.g8, raw.g8),
        g12: mergeRule(DEFAULT_CONFIG.g12, raw.g12),
        g10: mergeRule(DEFAULT_CONFIG.g10, raw.g10),
        g11: mergeRule(DEFAULT_CONFIG.g11, raw.g11),
        budget: mergeRule(DEFAULT_CONFIG.budget, raw.budget),
        smartFold: mergeRule(DEFAULT_CONFIG.smartFold, raw.smartFold),
        contextDedupe: mergeRule(DEFAULT_CONFIG.contextDedupe, raw.contextDedupe),
    };
}
