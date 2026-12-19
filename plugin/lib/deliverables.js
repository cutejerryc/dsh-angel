// G8 deliverable parsing (prompt D session). Origin: arcus trajectory audit
// (cherryX docs/community-harness-mechanisms.md appendix C.1): 3 of 8 failures
// were "the file the grader asked for was never delivered".
//
// Parses the first user message for:
//   - absolute paths (Windows `C:\...` / POSIX `/...`),
//   - "a file called X" / "output to Y" style imperatives,
//   - "modify the supplied files: X Y" (the benchmark prompt form).
const WINDOWS_ABS = /\b[A-Za-z]:[\\/][^\s"'`<>|,;:()\[\]{}]+/g;
const POSIX_ABS = /(?:^|[\s("'`])(\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+)/gm;
const FILE_CALLED = /\b(?:a\s+)?file\s+(?:called|named)\s+["'`]?([^\s"'`,;:()\[\]{}]+)["'`]?/gi;
const OUTPUT_TO = /\boutput(?:s|ted|ting)?\s+(?:results?\s+)?(?:to|into)\s+(?:(?:the|a)\s+)?(?:file\s+)?["'`]?([A-Za-z0-9_./\\:-]+)["'`]?/gi;
const OUTPUT_FILE = /\boutput\s+file(?:\s+(?:called|named))?\s*[:=]?\s*["'`]?([A-Za-z0-9_./\\:-]+)["'`]?/gi;
const SAVE_TO = /\bsave\s+(?:it\s+|the\s+[\w.-]+\s+|your\s+[\w.-]+\s+)?(?:to|as|in)\s+["'`]?([A-Za-z0-9_./\\:-]+\.[A-Za-z0-9]+)["'`]?/gi;
const WRITE_TO = /\bwrite\s+(?:it\s+|the\s+[\w.-]+\s+|your\s+[\w.-]+\s+)?(?:to|into)\s+["'`]?([A-Za-z0-9_./\\:-]+\.[A-Za-z0-9]+)["'`]?/gi;
const SUPPLIED_FILES = /\b(?:modify|edit|update)\s+the\s+supplied\s+files?\s*:\s*([^\n]+)/gi;
const TOKEN_IN_LIST = /(?:[A-Za-z]:[\\/])?[A-Za-z0-9_.\-]+(?:[\\/][A-Za-z0-9_.\-]+)*\.[A-Za-z0-9]+/g;
const NON_DELIVERABLE_WORDS = new Set([
    'stdout', 'stderr', 'console', 'screen', 'terminal', 'disk', 'stdin', 'output', 'file', 'files',
]);
const SYSTEM_PREFIXES = ['/usr/', '/bin/', '/sbin/', '/etc/', '/dev/', '/proc/', '/sys/', '/lib/', '/lib64/', '/boot/'];
function cleanCandidate(raw) {
    let value = raw.trim().replace(/^["'`]+|["'`]+$/g, '');
    value = value.replace(/[.,;:!?]+$/g, '');
    if (value.length < 2 || value.length > 260)
        return null;
    if (value.includes('://') || value.startsWith('http'))
        return null;
    if (/[<>*${}|]/.test(value))
        return null;
    if (NON_DELIVERABLE_WORDS.has(value.toLowerCase()))
        return null;
    const normalizedPosix = value.replace(/\\/g, '/');
    if (normalizedPosix.startsWith('/')) {
        if (SYSTEM_PREFIXES.some((prefix) => normalizedPosix.startsWith(prefix)))
            return null;
        if (!/\.[A-Za-z0-9]+$/.test(normalizedPosix) && !/^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+$/.test(normalizedPosix))
            return null;
    }
    else if (!/[./\\]/.test(value)) {
        return null;
    }
    return value;
}
export function parseDeliverables(text) {
    const source = text ?? '';
    const found = [];
    const seen = new Set();
    const add = (candidate) => {
        if (!candidate)
            return;
        const cleaned = cleanCandidate(candidate);
        if (!cleaned)
            return;
        const key = cleaned.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
        if (seen.has(key))
            return;
        seen.add(key);
        found.push(cleaned);
    };
    for (const match of source.matchAll(SUPPLIED_FILES)) {
        const list = match[1];
        for (const token of list.matchAll(TOKEN_IN_LIST))
            add(token[0]);
    }
    for (const match of source.matchAll(FILE_CALLED))
        add(match[1]);
    for (const match of source.matchAll(OUTPUT_TO))
        add(match[1]);
    for (const match of source.matchAll(OUTPUT_FILE))
        add(match[1]);
    for (const match of source.matchAll(SAVE_TO))
        add(match[1]);
    for (const match of source.matchAll(WRITE_TO))
        add(match[1]);
    for (const match of source.matchAll(WINDOWS_ABS))
        add(match[0]);
    for (const match of source.matchAll(POSIX_ABS))
        add(match[1]);
    return found;
}
