// Ported from cherryX devtools/dsh-guard (prompt C session).
// G7/G8/G9 wiring is from dsh-angel (prompt D session).
// P2 wiring (prompt D session, second round): G10, budget pacing, Smart Fold, adaptive step limit.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import z from '@deepseek-ai/schemastery';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { resolveConfig } from './config.js';
import { GuardEngine, } from './engine.js';
import { maybeFoldTestOutput } from './smartfold.js';
import { textOfContent } from './util.js';
export const name = 'dsh-angel';
export const Config = z.object({
    enabled: z.boolean().default(true),
    logPath: z.string().default(''),
    g1: z.object({
        enabled: z.boolean().default(true),
        consecutiveWarn: z.number().default(2),
        consecutiveDeny: z.number().default(3),
        windowSize: z.number().default(12),
        windowMinCount: z.number().default(4),
        haltTurnOnDeny: z.boolean().default(false),
    }).default({ enabled: true, consecutiveWarn: 2, consecutiveDeny: 3, windowSize: 12, windowMinCount: 4, haltTurnOnDeny: false }),
    g2: z.object({
        enabled: z.boolean().default(true),
        windowSize: z.number().default(10),
        periods: z.array(z.number()).default([2, 3]),
        repeats: z.number().default(3),
        reshow: z.number().default(4),
    }).default({ enabled: true, windowSize: 10, periods: [2, 3], repeats: 3, reshow: 4 }),
    g3: z.object({
        enabled: z.boolean().default(true),
        warnAfter: z.number().default(6),
        strongAfter: z.number().default(12),
        stepLimit: z.number().default(30),
        adaptive: z.object({
            enabled: z.boolean().default(false),
            maxSteps: z.number().default(30),
            stepScale: z.number().default(2),
        }).default({ enabled: false, maxSteps: 30, stepScale: 2 }),
    }).default({
        enabled: true,
        warnAfter: 6,
        strongAfter: 12,
        stepLimit: 30,
        adaptive: { enabled: false, maxSteps: 30, stepScale: 2 },
    }),
    g4: z.object({
        enabled: z.boolean().default(true),
        checkLastTestFailed: z.boolean().default(true),
        checkEditedUntested: z.boolean().default(true),
        checkNoEdit: z.boolean().default(true),
        checkLooping: z.boolean().default(true),
    }).default({
        enabled: true,
        checkLastTestFailed: true,
        checkEditedUntested: true,
        checkNoEdit: true,
        checkLooping: true,
    }),
    g5: z.object({
        enabled: z.boolean().default(true),
        patterns: z.array(z.string()).default([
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
        ]),
        requirePriorFailure: z.boolean().default(true),
        assertions: z.array(z.object({
            command: z.string(),
            file: z.string(),
            pattern: z.string(),
            equals: z.string(),
        })).default([]),
        verifyAfterEdit: z.boolean().default(false),
        verifyGateMaxBlocks: z.number().default(2),
    }).default({
        enabled: true,
        patterns: [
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
        ],
        requirePriorFailure: true,
        assertions: [],
        verifyAfterEdit: false,
        verifyGateMaxBlocks: 2,
    }),
    g6: z.object({
        enabled: z.boolean().default(true),
        thrashThreshold: z.number().default(3),
        untestedAfter: z.number().default(3),
    }).default({ enabled: true, thrashThreshold: 3, untestedAfter: 3 }),
    g7: z.object({
        enabled: z.boolean().default(true),
        minVariedInputs: z.number().default(2),
    }).default({ enabled: true, minVariedInputs: 2 }),
    g8: z.object({
        enabled: z.boolean().default(true),
        maxSteersPerTurn: z.number().default(3),
    }).default({ enabled: true, maxSteersPerTurn: 3 }),
    g12: z.object({
        enabled: z.boolean().default(true),
        maxSteersPerTurn: z.number().default(2),
    }).default({ enabled: true, maxSteersPerTurn: 2 }),
    g10: z.object({
        enabled: z.boolean().default(false),
        patterns: z.array(z.string()).default([
            '\\b(?:curl|wget)\\b',
            '\\b(?:Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\\b',
            '\\b(?:nc|ncat|netcat|telnet)\\b',
            '\\b(?:ssh|scp|sftp|ftp)\\b',
            '\\b(?:python[0-9.]*|node)\\b[^\\n]*(?:urllib|requests|httpx|fetch\\s*\\()',
            '\\b(?:stockfish|lc0)\\b',
        ]),
        allowLocalhost: z.boolean().default(true),
    }).default({
        enabled: false,
        patterns: [
            '\\b(?:curl|wget)\\b',
            '\\b(?:Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\\b',
            '\\b(?:nc|ncat|netcat|telnet)\\b',
            '\\b(?:ssh|scp|sftp|ftp)\\b',
            '\\b(?:python[0-9.]*|node)\\b[^\\n]*(?:urllib|requests|httpx|fetch\\s*\\()',
            '\\b(?:stockfish|lc0)\\b',
        ],
        allowLocalhost: true,
    }),
    g11: z.object({
        enabled: z.boolean().default(true),
        probeStreak: z.number().default(8),
        denyProbes: z.boolean().default(false),
        filteredFailureNotice: z.boolean().default(false),
        postEdit: z.boolean().default(false),
        editThrash: z.number().default(4),
        editThrashCooldown: z.number().default(2),
        redStreak: z.number().default(3),
        finalMileSteps: z.number().default(4),
        rewriteGuard: z.boolean().default(false),
        rewriteLimit: z.number().default(2),
        rewriteSimilarity: z.number().default(0.9),
    }).default({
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
    }),
    budget: z.object({
        enabled: z.boolean().default(false),
        totalSeconds: z.number().default(600),
        finalMinSeconds: z.number().default(120),
    }).default({ enabled: false, totalSeconds: 600, finalMinSeconds: 120 }),
    smartFold: z.object({
        enabled: z.boolean().default(false),
        minPassRun: z.number().default(6),
        minTotalPassEntries: z.number().default(8),
        minSavedBytes: z.number().default(384),
    }).default({ enabled: false, minPassRun: 6, minTotalPassEntries: 8, minSavedBytes: 384 }),
    contextDedupe: z.object({
        enabled: z.boolean().default(false),
        minBytes: z.number().default(200),
        minRepeats: z.number().default(3),
        maxBytes: z.number().default(262144),
        maxEntries: z.number().default(64),
    }).default({ enabled: false, minBytes: 200, minRepeats: 3, maxBytes: 262144, maxEntries: 64 }),
});
function resultInfo(result) {
    const text = textOfContent(result?.content);
    const stdout = typeof result?.value?.stdout?.text === 'string' ? result.value.stdout.text : undefined;
    return {
        isError: result?.isError === true,
        text,
        value: result?.value,
        errorMessage: result?.error?.message,
        stdout,
    };
}
export function apply(ctx, rawConfig) {
    const cfg = resolveConfig(rawConfig);
    if (!cfg.enabled)
        return;
    let logBroken = false;
    if (cfg.logPath) {
        try {
            mkdirSync(dirname(cfg.logPath), { recursive: true });
        }
        catch (error) {
            logBroken = true;
            process.stderr.write(`[dsh-angel] cannot create log directory for ${cfg.logPath}: ${String(error)}\n`);
        }
    }
    const deps = {
        baseDir: process.cwd(),
        exists: (path) => existsSync(path),
        readTextFile: (path) => {
            try {
                return readFileSync(path, 'utf8');
            }
            catch {
                return null;
            }
        },
    };
    const engines = new WeakMap();
    const callMetas = new WeakMap();
    function engineFor(agent) {
        let engine = engines.get(agent);
        if (!engine) {
            engine = new GuardEngine(cfg, deps);
            engines.set(agent, engine);
        }
        return engine;
    }
    function sessionOf(agent) {
        return String(agent?.session?.id ?? agent?.id ?? 'unknown');
    }
    function logEvents(events, agent, turn, step) {
        if (!cfg.logPath || logBroken)
            return;
        for (const event of events) {
            const record = {
                time: new Date().toISOString(),
                session: sessionOf(agent),
                turn: event.turn ?? turn ?? 0,
                step: event.step ?? step ?? 0,
                rule: event.rule,
                action: event.action,
                tool: event.tool,
                sigHash: event.sigHash,
                count: event.count,
                ...(event.details !== undefined ? { details: event.details } : {}),
            };
            try {
                appendFileSync(cfg.logPath, JSON.stringify(record) + '\n', 'utf8');
            }
            catch (error) {
                logBroken = true;
                process.stderr.write(`[dsh-angel] cannot write event log ${cfg.logPath}: ${String(error)}\n`);
                return;
            }
        }
    }
    ctx.on('agent/pre-step', async (payload, next) => {
        const decision = await next();
        if (payload?.agent) {
            const engine = engineFor(payload.agent);
            engine.setStep(payload.turn, payload.step);
            if (Array.isArray(payload.messages)) {
                const userMessages = payload.messages.filter((m) => m?.source?.kind === 'user');
                if (userMessages.length > 0) {
                    const taskText = userMessages.map((m) => textOfContent(m?.content)).join('\n');
                    if (taskText.trim().length > 0) {
                        const taskEvents = engine.onTaskText(taskText);
                        if (taskEvents.length > 0)
                            logEvents(taskEvents, payload.agent, payload.turn, payload.step);
                    }
                    engine.onUserMessage();
                }
            }
            if (decision?.kind === 'enter') {
                const stop = engine.preStepStop();
                if (stop) {
                    logEvents([stop.event], payload.agent, payload.turn, payload.step);
                    // A hard reject is only the fallback when the model ignored the
                    // first graceful STOP steer. The normal path appends an instruction
                    // to the approved step so the model can finish with a final answer
                    // and the headless run exits normally (exit 0).
                    if (stop.hard)
                        return { kind: 'reject' };
                    const stopMessage = createUserMessage({
                        content: [{ type: 'text', text: stop.text ?? '' }],
                        source: {
                            kind: 'dsh-angel-halt',
                            form: 'notice',
                            summary: `halt: ${stop.event.rule} ${String(stop.event.details?.kind ?? '')}`,
                        },
                    });
                    const messages = Array.isArray(decision.messages) ? decision.messages : [];
                    return { ...decision, messages: [...messages, stopMessage] };
                }
                const budget = engine.budgetCheck();
                if (budget) {
                    logEvents([budget.event], payload.agent, payload.turn, payload.step);
                    const reminder = createUserMessage({
                        content: [{ type: 'text', text: budget.text }],
                        source: {
                            kind: 'dsh-angel-budget',
                            form: 'notice',
                            summary: `budget tier ${String(budget.event.count)}`,
                        },
                    });
                    const messages = Array.isArray(decision.messages) ? decision.messages : [];
                    return { ...decision, messages: [...messages, reminder] };
                }
            }
        }
        return decision;
    });
    ctx.on('tools/pre-execute', async (exec, next) => {
        if (!exec?.agent || exec.parent !== undefined)
            return next();
        const engine = engineFor(exec.agent);
        const result = engine.preExecute({ callId: exec.callId, tool: exec.name, arguments: exec.arguments });
        callMetas.set(exec, { ...result.meta });
        logEvents(result.events, exec.agent, result.meta.turn, result.meta.step);
        if (result.decision === 'deny') {
            return { kind: 'deny', reason: result.reason };
        }
        return next();
    });
    ctx.on('tools/execute', async (exec, next) => {
        const meta = callMetas.get(exec);
        if (!meta)
            return next();
        const result = await next();
        const engine = engineFor(exec.agent);
        const out = engine.onResult(meta, resultInfo(result), {
            denied: false,
            executable: !result?.isError,
        });
        logEvents(out.events, exec.agent, meta.turn, meta.step);
        meta.observed = true;
        meta.notices = out.notices;
        meta.dedupe = out.dedupe;
        if (out.conclude && !result?.isError) {
            if (typeof exec.concludeTurn === 'function')
                exec.concludeTurn();
            // A fresh object bypasses the pipeline's canonical-result cache so the
            // rebuilt success result picks up the concludesTurn marker.
            return { ...result };
        }
        return result;
    });
    ctx.on('tools/post-execute', async (exec, result, next) => {
        const meta = callMetas.get(exec);
        if (!meta)
            return next();
        const engine = engineFor(exec.agent);
        let notices = meta.notices ?? [];
        if (!meta.observed) {
            // The call was denied before dispatch (by us or a downstream policy).
            const out = engine.onResult(meta, resultInfo(result), { denied: true, executable: false });
            logEvents(out.events, exec.agent, meta.turn, meta.step);
            notices = out.notices;
        }
        callMetas.delete(exec);
        const downstream = await next();
        const contexts = notices.map((notice) => createUserMessage({
            content: [{ type: 'text', text: notice.text }],
            source: {
                kind: 'dsh-angel',
                form: 'notice',
                summary: `${notice.rule} ${String(notice.details?.kind ?? notice.action)}${notice.count ? ` x${notice.count}` : ''}`,
            },
        }));
        if (contexts.length > 0)
            logEvents(notices, exec.agent, meta.turn, meta.step);
        const theirs = Array.isArray(downstream?.additionalContexts) ? downstream.additionalContexts : [];
        let decision = contexts.length > 0
            ? { ...downstream, additionalContexts: [...contexts, ...theirs] }
            : downstream;
        if (cfg.smartFold.enabled && meta.tool === 'bash' && result?.isError !== true
            && decision?.kind === 'accept' && !Object.hasOwn(decision, 'value')) {
            const command = typeof meta.arguments?.command === 'string' ? meta.arguments.command : '';
            const blocks = Array.isArray(result?.content) ? result.content : [];
            const allText = blocks.length > 0 && blocks.every((block) => block && typeof block === 'object'
                && (block.type === undefined || block.type === 'text') && typeof block.text === 'string');
            if (allText) {
                const fold = maybeFoldTestOutput(command, blocks.map((block) => block.text).join('\n'), cfg.smartFold);
                if (fold.changed) {
                    logEvents([{
                            rule: 'fold',
                            action: 'fold',
                            tool: meta.tool,
                            sigHash: meta.sigHash,
                            count: fold.foldedLines,
                            turn: meta.turn,
                            step: meta.step,
                            details: {
                                kind: 'test-output-folded',
                                runner: fold.runner,
                                foldedLines: fold.foldedLines,
                                savedBytes: fold.savedBytes,
                            },
                        }], exec.agent, meta.turn, meta.step);
                    decision = { ...decision, content: [{ type: 'text', text: fold.text }] };
                }
            }
        }
        if (meta.dedupe && decision?.kind === 'accept' && !Object.hasOwn(decision, 'value')) {
            // Replace only this just-produced tail result; the earlier full copy is
            // left untouched in the durable conversation, so the cached prefix stays stable.
            decision = { ...decision, content: [{ type: 'text', text: meta.dedupe.text }] };
        }
        return decision;
    });
    ctx.on('agent/turn-stopping', (payload) => {
        if (!payload?.agent)
            return;
        const engine = engineFor(payload.agent);
        const result = engine.onTurnStopping(payload.turn);
        if (!result.steerText)
            return;
        if (result.events.length > 0)
            logEvents(result.events, payload.agent, payload.turn, engine.currentStep);
        payload.agent.steer(createUserMessage({
            content: [{ type: 'text', text: result.steerText }],
            source: {
                kind: 'dsh-angel-stop',
                form: 'notice',
                summary: `stop checkpoint: ${result.events.map((e) => e.rule).join(',')}`,
            },
        }));
    });
}
