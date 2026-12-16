// @ts-check
// Reads an opencode `patch` call's `patchText` as opencode 2 reads and applies it
// (packages/util/src/patch.ts at v2.5.1): the files it adds, updates, moves and deletes,
// and the text each is left with. The grammar is the common `apply_patch` one; opencode adds an
// optional `*** Environment ID:` line and a match that ignores Unicode punctuation.

/**
 * @typedef {{ oldLines: string[], newLines: string[], changeContext?: string, endOfFile?: boolean }} Chunk
 * @typedef {{ type: 'add', path: string, contents: string }
 *   | { type: 'delete', path: string }
 *   | { type: 'update', path: string, movePath?: string, chunks: Chunk[] }} Hunk
 */

const ADD = '*** Add File: ';
const DELETE = '*** Delete File: ';
const UPDATE = '*** Update File: ';
const MOVE = '*** Move to: ';
const ENVIRONMENT = '*** Environment ID:';
const END_OF_FILE = '*** End of File';

/** @param {string} line */
const isBoundary = (line) => line === '*** End Patch' || line.startsWith(ADD) || line.startsWith(DELETE) || line.startsWith(UPDATE);

/** A here-document around the patch, as opencode strips it. @param {string} input */
const stripHeredoc = (input) => input.match(/^(?:cat\s+)?<<(['"]?)(\w+)\1\s*\n([\s\S]*?)\n\2\s*$/)?.[3] ?? input;

/**
 * The hunks of a patch, or why it is not one.
 * @param {string} text
 * @returns {{ hunks: Hunk[] } | { error: string }}
 */
export function parsePatch(text) {
  const lines = stripHeredoc(text.trim())
    .split('\n')
    .map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
  if (lines[0]?.trim() !== '*** Begin Patch') return { error: 'the first line is not "*** Begin Patch"' };
  const end = lines.length - 1;
  if (end < 1 || lines[end].trim() !== '*** End Patch') return { error: 'the last line is not "*** End Patch"' };
  /** @type {Hunk[]} */
  const hunks = [];
  let index = 1;
  while (index < end) {
    const header = lines[index].trim();
    if (index === 1 && header.startsWith(ENVIRONMENT) && header.slice(ENVIRONMENT.length).trim()) {
      index++;
      continue;
    }
    if (header.startsWith(ADD)) {
      const path = header.slice(ADD.length).trim();
      if (!path) return { error: `line ${index + 1} names no file` };
      const content = [];
      index++;
      while (index < end && !isBoundary(lines[index].trim())) {
        if (!lines[index].startsWith('+')) return { error: `line ${index + 1} of an added file does not start with "+"` };
        content.push(`${lines[index].slice(1)}\n`);
        index++;
      }
      hunks.push({ type: 'add', path, contents: content.join('') });
      continue;
    }
    if (header.startsWith(DELETE)) {
      const path = header.slice(DELETE.length).trim();
      if (!path) return { error: `line ${index + 1} names no file` };
      const next = lines[index + 1]?.trim();
      if (index + 1 < end && next !== undefined && !isBoundary(next)) return { error: `line ${index + 2} follows a deleted file` };
      hunks.push({ type: 'delete', path });
      index++;
      continue;
    }
    if (header.startsWith(UPDATE)) {
      const path = header.slice(UPDATE.length).trim();
      if (!path) return { error: `line ${index + 1} names no file` };
      let next = index + 1;
      /** @type {string | undefined} */
      let movePath;
      while (lines[next]?.trimEnd() === END_OF_FILE) next++;
      const move = lines[next]?.trimEnd();
      if (move === '*** Move to:' || move?.startsWith(MOVE)) {
        movePath = move.slice(MOVE.length).trim();
        if (!movePath) return { error: `line ${next + 1} moves to no file` };
        next++;
      }
      const parsed = parseUpdate(lines, next, end);
      if ('error' in parsed) return parsed;
      hunks.push({ type: 'update', path, ...(movePath === undefined ? {} : { movePath }), chunks: parsed.chunks });
      index = parsed.next;
      continue;
    }
    return { error: `line ${index + 1} is not a file line: ${JSON.stringify(header)}` };
  }
  return { hunks };
}

/**
 * @param {string[]} lines @param {number} start @param {number} end
 * @returns {{ chunks: Chunk[], next: number } | { error: string }}
 */
function parseUpdate(lines, start, end) {
  /** @type {Chunk[]} */
  const chunks = [];
  let index = start;
  let afterEndOfFile = false;
  const empty = (/** @type {Chunk | undefined} */ chunk) => chunk !== undefined && chunk.oldLines.length === 0 && chunk.newLines.length === 0;
  while (index < end) {
    const line = lines[index];
    const trimmed = line.trimEnd();
    if (afterEndOfFile) {
      if (trimmed === '') {
        index++;
        continue;
      }
      if (trimmed === '@@' || trimmed.startsWith('@@ ')) afterEndOfFile = false;
      else if (isBoundary(trimmed)) break;
      else return { error: `line ${index + 1} follows "*** End of File" without "@@"` };
    }
    if (trimmed === END_OF_FILE) {
      const chunk = chunks.at(-1);
      if (empty(chunk)) return { error: `line ${index + 1} ends an empty hunk` };
      if (chunk) {
        chunk.endOfFile = true;
        afterEndOfFile = true;
      }
      index++;
      continue;
    }
    if (isBoundary(trimmed)) break;
    if (trimmed === '@@' || trimmed.startsWith('@@ ')) {
      if (empty(chunks.at(-1))) return { error: `line ${index + 1} follows an empty hunk` };
      chunks.push({ oldLines: [], newLines: [], ...(trimmed === '@@' ? {} : { changeContext: trimmed.slice(3) }) });
      index++;
      continue;
    }
    if (chunks.length === 0) chunks.push({ oldLines: [], newLines: [] });
    const chunk = /** @type {Chunk} */ (chunks.at(-1));
    if (line === '') {
      chunk.oldLines.push('');
      chunk.newLines.push('');
    } else if (line.startsWith(' ')) {
      chunk.oldLines.push(line.slice(1));
      chunk.newLines.push(line.slice(1));
    } else if (line.startsWith('-')) chunk.oldLines.push(line.slice(1));
    else if (line.startsWith('+')) chunk.newLines.push(line.slice(1));
    else return { error: `line ${index + 1} of a hunk does not start with " ", "-" or "+"` };
    index++;
  }
  if (chunks.length === 0 || empty(chunks.at(-1))) return { error: 'a file is updated by an empty hunk' };
  return { chunks, next: index };
}

/** @param {string} value */
const normalize = (value) =>
  value
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/[‐‑‒–—―−]/g, '-')
    .replace(/[  -   　]/g, ' ');
/** @type {Array<(a: string, b: string) => boolean>} */
const COMPARES = [
  (a, b) => a === b,
  (a, b) => a.trimEnd() === b.trimEnd(),
  (a, b) => a.trim() === b.trim(),
  (a, b) => normalize(a.trim()) === normalize(b.trim()),
];

/** @param {string[]} lines @param {string[]} pattern @param {number} start @param {boolean} [eof] */
function seek(lines, pattern, start, eof = false) {
  if (pattern.length === 0) return -1;
  const at = (/** @type {number} */ offset, /** @type {(a: string, b: string) => boolean} */ compare) =>
    pattern.every((line, i) => compare(lines[offset + i], line));
  if (eof) {
    const offset = lines.length - pattern.length;
    if (offset < start) return -1;
    return COMPARES.some((compare) => at(offset, compare)) ? offset : -1;
  }
  for (const compare of COMPARES) {
    for (let offset = start; offset <= lines.length - pattern.length; offset++) if (at(offset, compare)) return offset;
  }
  return -1;
}

/**
 * The text a file is left with once these chunks are applied, or null when a chunk does
 * not fit (opencode would fail the patch).
 * @param {string} original @param {Chunk[]} chunks
 * @returns {string | null}
 */
export function applyChunks(original, chunks) {
  const bom = original.startsWith('﻿');
  const lines = (bom ? original.slice(1) : original).split('\n');
  if (lines.at(-1) === '') lines.pop();
  /** @type {Array<[number, number, string[]]>} */
  const replacements = [];
  let index = 0;
  for (const chunk of chunks) {
    if (chunk.changeContext) {
      const context = seek(lines, [chunk.changeContext], index);
      if (context === -1) return null;
      index = context + 1;
    }
    if (chunk.oldLines.length === 0) {
      replacements.push([lines.length, 0, chunk.newLines]);
      continue;
    }
    let oldLines = chunk.oldLines;
    let newLines = chunk.newLines;
    let found = seek(lines, oldLines, index, chunk.endOfFile);
    if (found === -1 && oldLines.at(-1) === '') {
      oldLines = oldLines.slice(0, -1);
      if (newLines.at(-1) === '') newLines = newLines.slice(0, -1);
      found = seek(lines, oldLines, index, chunk.endOfFile);
    }
    if (found === -1) return null;
    replacements.push([found, oldLines.length, newLines]);
    index = found + oldLines.length;
  }
  replacements.sort((a, b) => a[0] - b[0]);
  for (const [start, remove, insert] of replacements.reverse()) lines.splice(start, remove, ...insert);
  lines.push('');
  return (bom ? '﻿' : '') + lines.join('\n');
}

/**
 * Every file a patch touches and the text it is left with (null: removed). `read` gives a
 * file's present text (null when there is none); it is asked only for updated files whose
 * text is wanted, which `wanted` decides (every file by default). A file whose text is not
 * wanted gets `undefined`.
 * @param {string} text
 * @param {(path: string) => string | null} read
 * @param {(path: string) => boolean} [wanted]
 * @returns {{ files: Array<{ path: string, after: string | null | undefined }> } | { error: string }}
 */
export function patchedTexts(text, read, wanted = () => true) {
  const parsed = parsePatch(text);
  if ('error' in parsed) return parsed;
  /** @type {Array<{ path: string, after: string | null | undefined }>} */
  const files = [];
  for (const hunk of parsed.hunks) {
    if (hunk.type === 'add') files.push({ path: hunk.path, after: hunk.contents });
    else if (hunk.type === 'delete') files.push({ path: hunk.path, after: null });
    else {
      const target = hunk.movePath ?? hunk.path;
      let after;
      if (wanted(hunk.path) || wanted(target)) {
        const before = read(hunk.path);
        after = before === null ? null : applyChunks(before, hunk.chunks);
        if (after === null) return { error: `a hunk does not fit ${hunk.path}` };
      }
      if (hunk.movePath !== undefined) files.push({ path: hunk.path, after: null });
      files.push({ path: target, after });
    }
  }
  return { files };
}
