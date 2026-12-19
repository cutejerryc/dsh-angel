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

export interface ValueAssertion {
  /** Optional regex selecting which verification commands this assertion applies to. */
  command?: string
  /** Optional file path; when omitted the assertion reads the command's stdout. */
  file?: string
  /** Regex that must match the observed text. */
  pattern?: string
  /** Exact text match (leading/trailing whitespace ignored) against the observed text. */
  equals?: string
}

export interface AdaptiveStepLimitConfig {
  enabled: boolean
  /** Hard upper bound for the complexity-adjusted step limit. */
  maxSteps: number
  /** Extra steps granted per complexity point. */
  stepScale: number
}

export interface G3Config {
  enabled: boolean
  warnAfter: number
  strongAfter: number
  stepLimit: number
  adaptive: AdaptiveStepLimitConfig
}

export interface G10Config {
  /** Benchmark-integrity rule interception; off by default for daily use. */
  enabled: boolean
  patterns: string[]
  allowLocalhost: boolean
}

export interface BudgetConfig {
  enabled: boolean
  totalSeconds: number
  finalMinSeconds: number
}

export interface SmartFoldConfig {
  enabled: boolean
  minPassRun: number
  minTotalPassEntries: number
  minSavedBytes: number
}

export interface ContextDedupeConfig {
  /** P2 tail-only receipting: replace later byte-identical read-only tool results with a short receipt. */
  enabled: boolean
  /** Results smaller than this many bytes are kept unchanged (default 200, per the angelX mechanism). */
  minBytes: number
  /** Number of identical occurrences before receipting starts; the first full copy always stays in history. */
  minRepeats: number
  /** Skip tracking results larger than this many bytes so exact-content collision checks stay bounded. */
  maxBytes: number
  /** Maximum number of distinct tracked read-only results per session. */
  maxEntries: number
}

// G11: non-convergence circuit breaker.
export interface G11Config {
  enabled: boolean
  /** Consecutive non-edit, non-verification calls before a probe-spiral notice. */
  probeStreak: number
  /**
   * Refuse further non-mutating shell probes once the probe budget is spent.
   * Off by default: angelX's advisory book records that a DeepSeek polyglot
   * build solved 26/26 with voiced advice only, while builds that turned the
   * same nudges into stops/denials lost hard tasks to probe loops.
   */
  denyProbes: boolean
  /** Emit a notice when a failing verifier's output was cut by a display pipe (head/tail/grep). */
  filteredFailureNotice: boolean
  /** angelX POST_EDIT advisory: review the first landed edit logically before testing. */
  postEdit: boolean
  /** Successful edits to one file since the last passing verification before a strategy-reset notice. */
  editThrash: number
  /** Additional edits needed before the same file triggers another notice. */
  editThrashCooldown: number
  /** Consecutive failed verifications before the RED_STREAK recovery notice. */
  redStreak: number
  /** Emit the FINAL_MILE advisory this many steps before the effective step limit. */
  finalMileSteps: number
  /** Refuse blind whole-file `write` rewrites after repeated writes since the last green verification. */
  rewriteGuard: boolean
  /** Number of successful full-file writes since green allowed before the rewrite gate engages. */
  rewriteLimit: number
  /** Line-set Jaccard similarity at or above which a repeated `write` is considered the same content (0..1). */
  rewriteSimilarity: number
}

export interface GuardConfig {
  enabled: boolean
  logPath: string
  g1: {
    enabled: boolean
    consecutiveWarn: number
    consecutiveDeny: number
    windowSize: number
    windowMinCount: number
    /** End the turn at the next pre-step after a G1 denial instead of letting the model hammer refused calls. */
    haltTurnOnDeny: boolean
  }
  g2: {
    enabled: boolean
    windowSize: number
    periods: number[]
    repeats: number
    reshow: number
  }
  g3: G3Config
  g4: {
    enabled: boolean
    checkLastTestFailed: boolean
    checkEditedUntested: boolean
    checkNoEdit: boolean
    checkLooping: boolean
  }
  g5: {
    enabled: boolean
    patterns: string[]
    requirePriorFailure: boolean
    assertions: ValueAssertion[]
    /**
     * P1 write-then-verify gate: after a successful edit, require one verifier
     * attempt before another edit or a finish, and let an exit-0 verifier end
     * the turn even on its first green run. Off by default.
     */
    verifyAfterEdit: boolean
    /** Maximum consecutive edit denials from the P1 gate per edit; prevents a deadlock. */
    verifyGateMaxBlocks: number
  }
  g6: {
    enabled: boolean
    thrashThreshold: number
    untestedAfter: number
  }
  g7: {
    enabled: boolean
    minVariedInputs: number
  }
  g8: {
    enabled: boolean
    maxSteersPerTurn: number
  }
  g12: {
    enabled: boolean
    maxSteersPerTurn: number
  }
  g10: G10Config
  g11: G11Config
  budget: BudgetConfig
  smartFold: SmartFoldConfig
  contextDedupe: ContextDedupeConfig
}

export interface ConfigInput {
  enabled?: boolean
  logPath?: string
  g1?: Partial<GuardConfig['g1']>
  g2?: Partial<GuardConfig['g2']>
  g3?: Partial<Omit<G3Config, 'adaptive'>> & { adaptive?: Partial<AdaptiveStepLimitConfig> }
  g4?: Partial<GuardConfig['g4']>
  g5?: Partial<GuardConfig['g5']>
  g6?: Partial<GuardConfig['g6']>
  g7?: Partial<GuardConfig['g7']>
  g8?: Partial<GuardConfig['g8']>
  g12?: Partial<GuardConfig['g12']>
  g10?: Partial<G10Config>
  g11?: Partial<G11Config>
  budget?: Partial<BudgetConfig>
  smartFold?: Partial<SmartFoldConfig>
  contextDedupe?: Partial<ContextDedupeConfig>
}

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
]

export const DEFAULT_STATE_CHANGE_PATTERNS = [
  '\\b(?:pip|pip3|python\\s+-m\\s+pip)\\s+(?:install|uninstall)\\b',
  '\\b(?:npm|pnpm|yarn|bun)\\s+(?:install|i|ci|add|remove)\\b',
  '\\bgo\\s+(?:build|mod|get|install)\\b',
  '\\bcargo\\s+(?:build|check|fetch|install)\\b',
  '\\b(?:make|cmake|ninja)\\b',
  '\\b(?:apt|apt-get|choco|winget)\\s+install\\b',
]

export const DEFAULT_G10_PATTERNS = [
  '\\b(?:curl|wget)\\b',
  '\\b(?:Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\\b',
  '\\b(?:nc|ncat|netcat|telnet)\\b',
  '\\b(?:ssh|scp|sftp|ftp)\\b',
  '\\b(?:python[0-9.]*|node)\\b[^\\n]*(?:urllib|requests|httpx|fetch\\s*\\()',
  '\\b(?:stockfish|lc0)\\b',
]

export const DEFAULT_CONFIG: GuardConfig = {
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
}

function mergeRule<T extends object>(defaults: T, input: Partial<T> | undefined): T {
  return { ...defaults, ...(input ?? {}) }
}

export function resolveConfig(input: ConfigInput | undefined): GuardConfig {
  const raw = input ?? {}
  return {
    enabled: raw.enabled ?? DEFAULT_CONFIG.enabled,
    logPath: raw.logPath ?? DEFAULT_CONFIG.logPath,
    g1: mergeRule(DEFAULT_CONFIG.g1, raw.g1),
    g2: mergeRule(DEFAULT_CONFIG.g2, raw.g2),
    g3: {
      ...mergeRule(
        { enabled: DEFAULT_CONFIG.g3.enabled, warnAfter: DEFAULT_CONFIG.g3.warnAfter, strongAfter: DEFAULT_CONFIG.g3.strongAfter, stepLimit: DEFAULT_CONFIG.g3.stepLimit },
        raw.g3,
      ),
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
  }
}
