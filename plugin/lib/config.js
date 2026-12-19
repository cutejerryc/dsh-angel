// Ported from cherryX devtools/dsh-guard (prompt C session).
// G7/G8/G9 additions are from dsh-angel (prompt D session):
//   G7 differential verification steer (tunc, mechanism doc appendix B),
//   G8 deliverable gate (arcus, appendix C.1),
//   G9 value assertions in G5 verification config (arcus check protocol, appendix C.3/C.5).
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
        g3: mergeRule(DEFAULT_CONFIG.g3, raw.g3),
        g4: mergeRule(DEFAULT_CONFIG.g4, raw.g4),
        g5: mergeRule(DEFAULT_CONFIG.g5, raw.g5),
        g6: mergeRule(DEFAULT_CONFIG.g6, raw.g6),
        g7: mergeRule(DEFAULT_CONFIG.g7, raw.g7),
        g8: mergeRule(DEFAULT_CONFIG.g8, raw.g8),
    };
}
