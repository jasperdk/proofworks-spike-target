// @ts-check
// The Codex adapter of Intent Verification Kit's hooks.
//
// It ships in the package beside dist/, outside src/: everything that names Codex lives
// here, so the product under src/ stays the same whatever the harness. It translates
// Codex's hook input and output to the harness-neutral rules, and writes and reads its
// hooks in `.codex/hooks.json`; it holds no rule.
//
// Written against Codex CLI 0.177 (its hooks and skills pages, read 2026-12-15).
// PreToolUse: exit 2 blocks the call and gives stderr to the agent. A shell command is
// `Bash` (unified exec too) and a file edit is `apply_patch`; both carry their text in
// `tool_input.command`. Codex lets a call run when a hook fails any other way, so this
// hook fails closed where it can: input it cannot read, or a failure while it decides, is
// exit 2 too. Stop: exit 2 keeps the agent working, with stderr as its next prompt; plain
// stdout on exit 0 is invalid for Stop, so the hook prints none.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { checkCommand, checkWrite, needsText } from '../../dist/hooks/rules.js';
import { failedWhileChecking, unreadable } from '../../dist/hooks/answers.js';
import { BLOCK_BEGIN_MARK } from '../../dist/process-rules.js';
import { agentsSkill } from '../agents-skill.mjs';
import { LAUNCHER, LAUNCHER_COMMAND, LAUNCHER_FILE } from './launcher.mjs';
import { applyHunks, parsePatch } from './patch.mjs';
import { hooksOff } from './toml.mjs';

export { LAUNCHER_FILE };
export const name = 'codex';
/** Where Codex reads a project's hooks. */
export const HOOKS = '.codex/hooks.json';
/** Codex's project settings, whose `[features] hooks = false` turns hooks off. Read, never written. */
export const CONFIG = '.codex/config.toml';
export const SHELL_TOOL = 'Bash';
export const PATCH_TOOL = 'apply_patch';
/** The PreToolUse matcher, a regular expression on the tool name: every tool the hook has rules for, and only those. */
export const MATCHER = `^(${SHELL_TOOL}|${PATCH_TOOL})$`;
/** Seconds. Codex lets a call run when its hook times out, so the limit is generous. */
export const TIMEOUT = 30;
export const files = [HOOKS, CONFIG, LAUNCHER_FILE];
export const dirs = ['.codex'];

const PRE_TOOL_USE = 'codex pre-tool-use';
const STOP = 'codex stop';
const PRE_TOOL_USE_TAIL = 'hook codex pre-tool-use';
const STOP_TAIL = 'hook codex stop';

/** What install says whenever a hook Codex runs changes: Codex skips it until it is trusted. */
export const TRUST_NOTE =
  `${HOOKS}: note: Codex skips a new or changed hook until you trust it. Start Codex in this project, ` +
  'run /hooks, and review and trust "codex pre-tool-use" and "codex stop"; until then only the pre-push hook and ' +
  'the CI guard check a Codex agent.';

/** What `hooks status` adds for Codex. */
export const statusNotes = [
  `${HOOKS}: note: hooks status cannot see whether Codex trusts these hooks; Codex skips one nobody trusted. ` +
    'Check with /hooks in Codex.',
];

/** @typedef {Record<string, unknown>} Json */
/** @typedef {{ exitCode: 0 | 1 | 2, stdout: string, stderr: string }} CommandResult */

/** @param {unknown} value @returns {value is Json} */
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
/** @param {unknown} a @param {unknown} b */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** @param {string | null | undefined} text @returns {Json | null} */
function parse(text) {
  if (text == null) return null;
  try {
    const value = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

// --- Skills -----------------------------------------------------------------------

/**
 * Codex reads project skills from `.agents/skills/<name>/SKILL.md`, shared with other
 * harnesses that read the same folder.
 * @param {{ name: string, description: string, body: string }} skill @param {string} mark
 */
export function skillFile(skill, mark) {
  return agentsSkill(skill, mark);
}

// --- The hook input ---------------------------------------------------------------

/**
 * The project folder of a Codex session: Codex names none, and its `cwd` can be a
 * subfolder. The nearest folder at or above it that holds the hooks file, else `cwd`.
 * @param {string} cwd
 */
export function projectDir(cwd) {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (existsSync(join(dir, HOOKS))) return dir;
    if (dirname(dir) === dir) return resolve(cwd);
  }
}

/**
 * The file a refusal names for the numbered rules: AGENTS.md, which Codex reads, when it
 * holds the block `ivk init` writes; else the block itself.
 * @param {string} root
 */
function rulesOf(root) {
  let text = null;
  try {
    text = readFileSync(resolve(root, 'AGENTS.md'), 'utf8');
  } catch {}
  return { rules: text?.includes(BLOCK_BEGIN_MARK) ? 'AGENTS.md' : 'the rules that "ivk init" writes into AGENTS.md' };
}

/** A file's text now: empty when there is none. @param {string} abs */
function textOf(abs) {
  return existsSync(abs) && statSync(abs).isFile() ? readFileSync(abs, 'utf8') : '';
}

/** A file's text that cannot be told: a hunk of the patch did not fit it. */
const UNKNOWN = Symbol('unknown');

/**
 * Check a patch: every file it touches, with the text it leaves where the rules need it.
 * Codex applies a patch's operations in order, each on what the earlier ones left, so the
 * patch is played through in order: what it has written so far is read before the disk.
 * @param {string} patch @param {string} cwd the session's folder, which the patch's paths are relative to
 * @param {string} root @param {{ rules: string }} rules
 * @returns {string | null}
 */
function checkPatch(patch, cwd, root, rules) {
  const parsed = parsePatch(patch);
  if ('error' in parsed) return unreadable(`the patch cannot be read: ${parsed.error}`);
  const at = (/** @type {string} */ path) => (isAbsolute(path) ? resolve(path) : resolve(cwd, path));
  /** What the patch has left in each file so far: text, null when removed, UNKNOWN when it cannot be told. */
  /** @type {Map<string, string | null | typeof UNKNOWN>} */
  const written = new Map();
  const now = (/** @type {string} */ abs) => (written.has(abs) ? written.get(abs) : textOf(abs));
  /** The text a write leaves, as the rules take it: undefined where they do not need it. */
  const leaves = (/** @type {string} */ abs, /** @type {string | typeof UNKNOWN} */ text) =>
    needsText(root, abs) && text !== UNKNOWN ? text : undefined;
  for (const file of parsed.files) {
    const abs = at(file.path);
    if (file.op === 'add') {
      const text = file.text === null ? UNKNOWN : file.text;
      if (text === UNKNOWN && needsText(root, abs)) return unreadable(`what the patch adds as ${file.path} cannot be told`);
      const refusal = checkWrite(root, abs, leaves(abs, text), rules);
      if (refusal) return refusal;
      written.set(abs, text);
      continue;
    }
    if (file.op === 'delete') {
      const refusal = checkWrite(root, abs, null, rules);
      if (refusal) return refusal;
      written.set(abs, null);
      continue;
    }
    const target = file.moveTo === null ? abs : at(file.moveTo);
    const before = now(abs);
    const applied = before === UNKNOWN ? null : applyHunks(before ?? '', file.hunks);
    /** @type {string | typeof UNKNOWN} */
    const after = applied === null ? UNKNOWN : applied;
    if (after === UNKNOWN && (needsText(root, abs) || needsText(root, target))) {
      return unreadable(`the patch does not fit ${file.path}, so what it leaves there cannot be told`);
    }
    if (file.moveTo !== null) {
      const from = checkWrite(root, abs, null, rules);
      if (from) return from;
      written.set(abs, null);
    }
    const refusal = checkWrite(root, target, leaves(target, after), rules);
    if (refusal) return refusal;
    written.set(target, after);
  }
  return null;
}

/**
 * Check one PreToolUse call against the rules. Input it cannot read for a tool it has
 * rules for is refused.
 * @param {{ tool_name?: unknown, tool_input?: unknown, cwd?: unknown, [key: string]: unknown }} input
 * @param {string} [fallback] the folder when the input names none
 * @returns {string | null} the refusal, or null to let the call through
 */
export function check(input, fallback = process.cwd()) {
  const tool = input?.tool_name;
  if (typeof tool !== 'string' || tool === '') return unreadable('it names no tool');
  if (tool !== SHELL_TOOL && tool !== PATCH_TOOL) return null;
  const args = input.tool_input;
  if (!isObject(args)) return unreadable(`the ${tool} call has no input`);
  if (typeof args.command !== 'string') return unreadable(`the ${tool} call has no command`);
  const cwd = typeof input.cwd === 'string' && input.cwd !== '' ? input.cwd : fallback;
  const root = projectDir(cwd);
  if (tool === SHELL_TOOL) return checkCommand(args.command, rulesOf(root));
  return checkPatch(args.command, cwd, root, rulesOf(root));
}

/**
 * PreToolUse: exit 2 with the refusal, or 0. Input it cannot read, and a failure while it
 * decides, are refused: the hook's failure is never why a call goes through.
 * @param {string} text @param {NodeJS.ProcessEnv} _env @param {string} cwd
 * @returns {CommandResult}
 */
function preToolUse(text, _env, cwd) {
  const input = parse(text);
  if (input === null) return { exitCode: 2, stdout: '', stderr: unreadable('it is not a JSON object') };
  let refusal;
  try {
    refusal = check(input, cwd);
  } catch (error) {
    refusal = failedWhileChecking(error);
  }
  return refusal === null ? { exitCode: 0, stdout: '', stderr: '' } : { exitCode: 2, stdout: '', stderr: refusal };
}

/**
 * Stop: without IVK_CHANGE the agent may stop. Otherwise `ivk loop` answers: its
 * continue (exit 1) becomes exit 2 with its line, which Codex gives the agent as its next
 * prompt; a stop, or no answer, lets it stop, with nothing on stdout.
 * @param {string} text @param {NodeJS.ProcessEnv} env @param {string} cwd
 * @returns {CommandResult}
 */
function stop(text, env, cwd) {
  const change = env.IVK_CHANGE;
  if (!change) return { exitCode: 0, stdout: '', stderr: '' };
  const input = parse(text) ?? {};
  // Loaded only here: a PreToolUse call runs before every tool call and needs none of it.
  /** @type {{ runLoop: (opts: { cwd: string, change: string }) => CommandResult }} */
  const { runLoop } = createRequire(import.meta.url)('../../dist/commands/loop.js');
  const r = runLoop({ cwd: projectDir(typeof input.cwd === 'string' && input.cwd !== '' ? input.cwd : cwd), change });
  if (r.exitCode === 1) return { exitCode: 2, stdout: '', stderr: r.stderr || r.stdout };
  return { exitCode: 0, stdout: '', stderr: r.exitCode === 2 ? r.stderr : '' };
}

export const events = { 'pre-tool-use': preToolUse, stop };

// --- The hooks file ---------------------------------------------------------------

/** The PreToolUse entry install writes. @param {string} prefix @returns {Json} */
export function preToolUseEntry(prefix) {
  return { matcher: MATCHER, hooks: [{ type: 'command', command: `${prefix} ${PRE_TOOL_USE_TAIL}`, timeout: TIMEOUT }] };
}

/** The Stop entry install writes. @param {string} prefix @returns {Json} */
export function stopEntry(prefix) {
  return { hooks: [{ type: 'command', command: `${prefix} ${STOP_TAIL}`, timeout: TIMEOUT }] };
}

/** @param {unknown} command @param {string} tail */
function prefixOf(command, tail) {
  if (typeof command !== 'string') return null;
  const text = command.trim();
  return text.endsWith(` ${tail}`) ? text.slice(0, -(tail.length + 1)) : null;
}

/**
 * Intent Verification Kit's entry under an event: where it is, and its command prefix.
 * @param {Json | null} hooksFile @param {'PreToolUse' | 'Stop'} event @param {string} tail
 */
function findEntry(hooksFile, event, tail) {
  const hooks = hooksFile?.hooks;
  const entries = isObject(hooks) ? hooks[event] : undefined;
  if (!Array.isArray(entries)) return null;
  for (const [index, entry] of entries.entries()) {
    const list = isObject(entry) ? entry.hooks : undefined;
    if (!Array.isArray(list)) continue;
    for (const hook of list) {
      const prefix = isObject(hook) ? prefixOf(hook.command, tail) : null;
      if (prefix !== null) return { index, entry, prefix };
    }
  }
  return null;
}

/** @typedef {{ id: string, event: 'PreToolUse' | 'Stop', tail: string, make: (prefix: string) => Json }} Hook */
/** @type {Hook[]} */
const HOOK_LIST = [
  { id: PRE_TOOL_USE, event: 'PreToolUse', tail: PRE_TOOL_USE_TAIL, make: preToolUseEntry },
  { id: STOP, event: 'Stop', tail: STOP_TAIL, make: stopEntry },
];

/**
 * Its two hooks as the files hold them. Whether `config.toml` turns hooks off is part of
 * each hook's text and state, so turning them off reads as weakening them.
 * @param {Record<string, string | null>} texts
 */
export function seen(texts) {
  const hooksFile = parse(texts[HOOKS]);
  const off = hooksOff(texts[CONFIG]);
  return HOOK_LIST.map(({ id, event, tail, make }) => {
    const found = findEntry(hooksFile, event, tail);
    const prefix = found?.prefix ?? null;
    // Through the launcher, the hook is the entry and the launcher's text together.
    const launcher = prefix === LAUNCHER_COMMAND ? (texts[LAUNCHER_FILE] ?? null) : undefined;
    const text = JSON.stringify({ entry: found?.entry ?? null, off, ...(launcher === undefined ? {} : { launcher }) });
    const fits = found !== null && same(found.entry, make(found.prefix)) && (launcher === undefined || launcher === LAUNCHER);
    /** @type {'current' | 'out of date' | 'missing' | 'disabled'} */
    const state = found === null ? 'missing' : off ? 'disabled' : fits ? 'current' : 'out of date';
    return { id, file: HOOKS, state, text, prefix };
  });
}

/**
 * Its two entries merged into `.codex/hooks.json`: every key and entry it did not write
 * is kept in order; its own entry, when out of date, is replaced where it is.
 * @param {Record<string, string | null>} texts
 * @param {{ command?: string, defaultCommand: string }} opts
 */
export function install(texts, opts) {
  /** @type {Record<string, string>} */
  const writes = {};
  /** @type {Array<{ id: string, file: string, action: 'added' | 'updated' | 'unchanged', detail?: string }>} */
  const lines = [];
  /** @type {string[]} */
  const notes = [];
  /** @type {string[]} */
  const refused = [];
  const text = texts[HOOKS] ?? null;
  const hooksFile = text === null ? {} : parse(text);
  if (hooksFile === null) {
    refused.push(`${HOOKS}: not a JSON object; left unchanged. Fix it, then run "ivk hooks install" again.`);
    return { writes, lines, notes, refused };
  }
  if (hooksFile.hooks !== undefined && !isObject(hooksFile.hooks)) {
    refused.push(`${HOOKS}: "hooks" is not an object; left unchanged.`);
    return { writes, lines, notes, refused };
  }
  const hooks = isObject(hooksFile.hooks) ? hooksFile.hooks : {};
  let changed = false;
  for (const { id, event, tail, make } of HOOK_LIST) {
    const found = findEntry(hooksFile, event, tail);
    const entry = make(opts.command ?? found?.prefix ?? LAUNCHER_COMMAND);
    if (found !== null && same(found.entry, entry)) {
      lines.push({ id, file: HOOKS, action: 'unchanged' });
      continue;
    }
    const list = Array.isArray(hooks[event]) ? [...hooks[event]] : [];
    if (found === null) list.push(entry);
    else list[found.index] = entry;
    hooks[event] = list;
    hooksFile.hooks = hooks;
    changed = true;
    lines.push({ id, file: HOOKS, action: found === null ? 'added' : 'updated', detail: JSON.stringify(entry) });
  }
  // The launcher the entries run, written whenever one of them uses it.
  const usesLauncher = HOOK_LIST.some(({ event, tail }) => findEntry(hooksFile, event, tail)?.prefix === LAUNCHER_COMMAND);
  if (usesLauncher && texts[LAUNCHER_FILE] !== LAUNCHER) {
    writes[LAUNCHER_FILE] = LAUNCHER;
    lines.push({ id: 'codex launcher', file: LAUNCHER_FILE, action: texts[LAUNCHER_FILE] == null ? 'added' : 'updated' });
  }
  if (changed) writes[HOOKS] = `${JSON.stringify(hooksFile, null, 2)}\n`;
  if (Object.keys(writes).length > 0) notes.push(TRUST_NOTE);
  if (hooksOff(texts[CONFIG])) notes.push(`${CONFIG}: note: hooks are turned off by "[features] hooks = false"; install does not change that setting`);
  return { writes, lines, notes, refused };
}
