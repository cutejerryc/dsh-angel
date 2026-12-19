// Ported from cherryX devtools/dsh-guard (prompt C session).
import { createHash } from 'node:crypto';
export function sortJsonValue(value) {
    if (Array.isArray(value))
        return value.map(sortJsonValue);
    if (value !== null && typeof value === 'object') {
        const record = value;
        const sorted = {};
        for (const key of Object.keys(record).sort())
            sorted[key] = sortJsonValue(record[key]);
        return sorted;
    }
    return value;
}
export function canonicalArguments(args) {
    try {
        return JSON.stringify(sortJsonValue(args ?? {}));
    }
    catch {
        return JSON.stringify(String(args));
    }
}
export function canonicalCall(tool, args) {
    return `${tool}\0${canonicalArguments(args)}`;
}
export function sha256(text) {
    return createHash('sha256').update(text).digest('hex');
}
export function stripAnsi(text) {
    return text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
}
export function matchesAnyPattern(command, patterns) {
    return patterns.some((pattern) => {
        pattern.lastIndex = 0;
        return pattern.test(command);
    });
}
export function compilePatterns(patterns) {
    const compiled = [];
    for (const source of patterns) {
        try {
            compiled.push(new RegExp(source, 'i'));
        }
        catch {
            // A malformed user pattern is ignored rather than crashing the turn.
        }
    }
    return compiled;
}
export function textOfContent(content) {
    if (typeof content === 'string')
        return content;
    if (!Array.isArray(content))
        return '';
    const parts = [];
    for (const block of content) {
        if (block && typeof block === 'object') {
            const b = block;
            if (typeof b.text === 'string')
                parts.push(b.text);
        }
    }
    return parts.join('\n');
}
