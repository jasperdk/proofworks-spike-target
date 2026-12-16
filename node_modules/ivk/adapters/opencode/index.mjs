// @ts-check
// The opencode adapter of Intent Verification Kit's hooks, for opencode 2 (written against v2.5.1).
//
// opencode has no command hooks: it runs plugins in its own process. `ivk hooks install`
// writes the plugin `.opencode/plugins/ivk.js` (plugin.mjs), which before each tool call
// hands the call to `ivk hook opencode pre-tool-use` and rejects it when this adapter
// refuses it. Exit 2 with the reason on stderr refuses; exit 0 lets the call run. Input it
// cannot read, or a failure while it decides, is refused too. opencode has no event that
// keeps an agent from ending its turn, so there is no stop hook.

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { checkCommand, checkWrite, needsText } from '../../dist/hooks/rules.js';
import { failedWhileChecking, unreadable } from '../../dist/hooks/answers.js';
import { BLOCK_BEGIN_MARK } from '../../dist/process-rules.js';
import { agentsSkill } from '../agents-skill.mjs';
import { CONFIG_FILES, isConfigPath, isPluginPath, turnedOff } from './config.mjs';
import { patchedTexts } from './patch.mjs';
import { PLUGIN_DEFAULT, PLUGIN_FILE, PLUGIN_ID, PLUGIN_MARK, pluginText } from './plugin.mjs';

export const name = 'opencode';
export { PLUGIN_FILE, PLUGIN_ID };
export const files = [PLUGIN_FILE, ...CONFIG_FILES];
export const dirs = ['.opencode', '.opencode/plugins'];
/**
 * The files opencode reads in any folder of the project that can turn the plugin off: its
 * config files, and the files it may load as plugins.
 * @param {string} path a project path
 */
export const owns = (path) => isConfigPath(path) || isPluginPath(path);
/** Built-in tools that only read: the rules have nothing for them. */
export const READ_ONLY = ['read', 'glob', 'grep', 'webfetch', 'websearch', 'question', 'skill', 'todowrite'];
/** Keys under which another tool names a path it may write. */
export const PATH_KEYS = ['path', 'filePath', 'file_path', 'file', 'filename', 'target', 'destination', 'dest', 'source', 'from', 'to', 'output', 'paths', 'files'];

const PRE_TOOL_USE = 'opencode pre-tool-use';

/** @typedef {Record<string, unknown>} Json */
/** @typedef {{ exitCode: 0 | 1 | 2, stdout: string, stderr: string }} CommandResult */

/** @param {unknown} value @returns {value is Json} */
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The file a refusal names for the numbered rules: AGENTS.md when it holds the block
 * `ivk init` writes, else the block itself. Never CLAUDE.md, which opencode reads only as a
 * fallback.
 * @param {string} root
 */
function rulesOf(root) {
  try {
    if (readFileSync(resolve(root, 'AGENTS.md'), 'utf8').includes(BLOCK_BEGIN_MARK)) return { rules: 'AGENTS.md' };
  } catch {}
  return { rules: 'the rules that "ivk init" writes into AGENTS.md' };
}

// --- Skills -----------------------------------------------------------------------

/**
 * The spec skill where opencode reads project skills: the shared `.agents/skills/` file, the
 * same bytes every adapter writes to this path. opencode takes a skill's id from its folder, so this and
 * `.claude/skills/ivk-spec/` are one skill there.
 * @param {{ name: string, description: string, body: string }} skill @param {string} mark
 */
export function skillFile(skill, mark) {
  return agentsSkill(skill, mark);
}

// --- The tool call ------------------------------------------------------------------

/** @param {string} abs */
const present = (abs) => (existsSync(abs) ? readFileSync(abs, 'utf8') : null);

/** The places `text` holds `search`, up to two. @param {string} text @param {string} search */
function occurrences(text, search) {
  const first = text.indexOf(search);
  if (first === -1) return 0;
  return text.indexOf(search, first + search.length) === -1 ? 1 : 2;
}

/**
 * What an `edit` leaves in its file, or undefined when the hook cannot tell: opencode also
 * matches across whitespace and Unicode punctuation, which the hook does not copy.
 * @param {Json} args @param {string} abs
 */
function edited(args, abs) {
  const now = present(abs) ?? '';
  const from = /** @type {string} */ (args.oldString);
  const to = typeof args.newString === 'string' ? args.newString : '';
  if (from === '') return now === '' ? to : undefined;
  const found = occurrences(now, from);
  if (found === 0) return undefined;
  if (args.replaceAll === true) return now.split(from).join(to);
  return found === 1 ? now.replace(from, () => to) : undefined;
}

/**
 * Every string under a key that names a path, at the top of a tool's input.
 * @param {Json} args
 */
function namedPaths(args) {
  return PATH_KEYS.flatMap((key) => {
    const value = args[key];
    if (typeof value === 'string' && value !== '') return [value];
    return Array.isArray(value) ? value.filter((v) => typeof v === 'string' && v !== '') : [];
  });
}

/**
 * Where opencode puts a path a tool names, or null when the hook cannot tell: as opencode
 * 2.5.1 resolves it, a `<name>:` prefix of two or more characters before a rooted path
 * names an environment (`local:` is this machine, any other another machine), Git Bash and
 * Cygwin forms of a drive are read as the drive on Windows, and `~` and `~/` stand for the
 * home folder.
 * @param {string} base @param {string} path
 */
export function landing(base, path) {
  let p = path;
  const named = /^([A-Za-z][A-Za-z0-9._-]+):(.*)$/s.exec(p);
  if (named !== null && !named[2].startsWith('//')) {
    const rooted = /^(?:\/|~|[A-Za-z]:[\\/]|\\)/.test(named[2]);
    if (named[1] === 'local') {
      if (!rooted) return null;
      p = named[2];
    } else if (rooted) return null;
  }
  if (process.platform === 'win32') {
    p = p
      .replace(/^\/([a-zA-Z]):(?:[\\/]|$)/, (_, drive) => `${drive.toUpperCase()}:/`)
      .replace(/^\/([a-zA-Z])(?:\/|$)/, (_, drive) => `${drive.toUpperCase()}:/`)
      .replace(/^\/cygdrive\/([a-zA-Z])(?:\/|$)/, (_, drive) => `${drive.toUpperCase()}:/`)
      .replace(/^\/mnt\/([a-zA-Z])(?:\/|$)/, (_, drive) => `${drive.toUpperCase()}:/`);
  }
  if (p === '~') p = homedir();
  else if (p.startsWith('~/') || (process.platform === 'win32' && p.startsWith('~\\'))) p = join(homedir(), p.slice(2));
  return isAbsolute(p) ? p : resolve(base, p);
}

/**
 * Check one opencode tool call against the rules.
 * @param {{ tool?: unknown, input?: unknown, codemode?: unknown, directory?: unknown }} call
 * @param {string} root the project folder
 * @returns {string | null} the refusal, or null to let the call run
 */
export function check(call, root) {
  const tool = call?.tool;
  if (typeof tool !== 'string' || tool === '') return unreadable('it names no tool');
  if (READ_ONLY.includes(tool) || tool === 'execute') return null;
  const args = call.input;
  if (!isObject(args)) return unreadable(`the ${tool} call has no input`);
  const rules = rulesOf(root);
  const base = typeof call.directory === 'string' && call.directory !== '' ? call.directory : root;
  const at = (/** @type {string} */ path) => landing(base, path);
  const elsewhere = (/** @type {string} */ path) => unreadable(`it cannot tell where ${path} lands, which opencode reads as another machine's or environment's path`);
  /** The path as the rules take it: relative to the project where it lies inside it. @param {string} abs */
  const shown = (abs) => {
    const rel = relative(root, abs);
    return rel.startsWith('..') || isAbsolute(rel) ? abs : rel;
  };
  /** @param {string} abs @param {string | null | undefined} after */
  const write = (abs, after) => checkWrite(root, abs, after, rules);
  const cannotTell = (/** @type {string} */ abs) => unreadable(`it cannot tell what this ${tool} call leaves in ${shown(abs)}`);

  if (tool === 'shell') {
    if (typeof args.command !== 'string') return unreadable('the shell call has no command');
    return checkCommand(args.command, rules);
  }
  if (tool === 'write' || tool === 'edit') {
    if (typeof args.path !== 'string' || args.path === '') return unreadable(`the ${tool} call names no file`);
    const abs = at(args.path);
    if (abs === null) return elsewhere(args.path);
    if (tool === 'write') {
      if (typeof args.content !== 'string') return unreadable('the write call has no content');
      return write(abs, args.content);
    }
    if (typeof args.oldString !== 'string') return unreadable('the edit call has no oldString');
    if (!needsText(root, abs)) return write(abs, undefined);
    const after = edited(args, abs);
    return after === undefined ? cannotTell(abs) : write(abs, after);
  }
  if (tool === 'patch') {
    if (typeof args.patchText !== 'string') return unreadable('the patch call has no patchText');
    const text = (/** @type {string} */ path) => {
      const abs = at(path);
      return abs === null ? null : present(abs);
    };
    const needs = (/** @type {string} */ path) => {
      const abs = at(path);
      return abs === null || needsText(root, abs);
    };
    const result = patchedTexts(args.patchText, text, needs);
    if ('error' in result) return unreadable(`the patch: ${result.error}`);
    for (const file of result.files) {
      const abs = at(file.path);
      if (abs === null) return elsewhere(file.path);
      const refusal = write(abs, file.after);
      if (refusal) return refusal;
    }
    return null;
  }
  // Any other tool: every path it names is judged as a possible write whose text cannot be told.
  for (const path of namedPaths(args)) {
    const abs = at(path);
    if (abs === null) return elsewhere(path);
    const refusal = write(abs, undefined);
    if (refusal) return refusal;
  }
  return null;
}

/** @param {string} text */
function parse(text) {
  try {
    const value = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * pre-tool-use: exit 2 with the refusal, or 0. The project folder is the plugin's (`root`),
 * else the process's.
 * @param {string} text @param {NodeJS.ProcessEnv} _env @param {string} cwd
 * @returns {CommandResult}
 */
function preToolUse(text, _env, cwd) {
  const input = parse(text);
  if (input === null) return { exitCode: 2, stdout: '', stderr: unreadable('it is not a JSON object') };
  let refusal;
  try {
    refusal = check(input, typeof input.root === 'string' && input.root !== '' ? input.root : cwd);
  } catch (error) {
    refusal = failedWhileChecking(error);
  }
  return refusal === null ? { exitCode: 0, stdout: '', stderr: '' } : { exitCode: 2, stdout: '', stderr: refusal };
}

export const events = { 'pre-tool-use': preToolUse };

// --- The plugin file ---------------------------------------------------------------------

/** The prefix a plugin text runs the CLI with, or null when it is not Intent Verification Kit's. @param {string} text */
function prefixOf(text) {
  if (!text.startsWith(PLUGIN_MARK)) return null;
  const m = /^const COMMAND = (.*);$/m.exec(text);
  if (!m) return null;
  try {
    const value = JSON.parse(m[1]);
    return value === null ? PLUGIN_DEFAULT : typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

/** Whether the project's opencode config turns the plugin off. @param {Record<string, string | null | undefined>} texts */
export function pluginOff(texts) {
  // Another plugin file with the plugin's id: opencode keeps one of two plugins with one id.
  const twin = Object.entries(texts).some(([file, text]) => text != null && file !== PLUGIN_FILE && isPluginPath(file) && text.includes(PLUGIN_ID));
  return twin || turnedOff(texts, PLUGIN_ID);
}

/**
 * Its one hook as the plugin file and the config hold it.
 * @param {Record<string, string | null>} texts
 */
export function seen(texts) {
  const plugin = texts[PLUGIN_FILE] ?? null;
  const off = pluginOff(texts);
  const prefix = plugin === null ? null : prefixOf(plugin);
  const command = prefix === PLUGIN_DEFAULT ? null : prefix;
  /** @type {'current' | 'out of date' | 'missing' | 'disabled'} */
  const state = plugin === null ? 'missing' : off ? 'disabled' : prefix !== null && plugin === pluginText(command) ? 'current' : 'out of date';
  return [{ id: PRE_TOOL_USE, file: PLUGIN_FILE, state, text: JSON.stringify({ plugin, off }), prefix: plugin === null ? null : (prefix ?? '') }];
}

/**
 * The plugin file: written when missing or out of date, with the prefix asked for, else the
 * one it has. A file there that is not Intent Verification Kit's is left alone.
 * @param {Record<string, string | null>} texts
 * @param {{ command?: string, defaultCommand: string, rename?: (prefix: string) => string }} opts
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
  const now = texts[PLUGIN_FILE] ?? null;
  const prefix = now === null ? null : prefixOf(now);
  if (now !== null && prefix === null) {
    refused.push(`${PLUGIN_FILE}: exists and is not Intent Verification Kit's plugin; left unchanged.`);
    return { writes, lines, notes, refused };
  }
  const kept = prefix === null || prefix === PLUGIN_DEFAULT ? null : prefix;
  const command = opts.command ?? kept;
  const text = pluginText(command);
  if (now === text) lines.push({ id: PRE_TOOL_USE, file: PLUGIN_FILE, action: 'unchanged' });
  else {
    writes[PLUGIN_FILE] = text;
    lines.push({ id: PRE_TOOL_USE, file: PLUGIN_FILE, action: now === null ? 'added' : 'updated', detail: `runs ${command === null ? PLUGIN_DEFAULT : `"${command} hook opencode pre-tool-use"`}` });
  }
  if (pluginOff(texts)) {
    notes.push(`opencode config: note: the plugin "${PLUGIN_ID}" is turned off under "plugins"; install does not change that setting`);
  }
  return { writes, lines, notes, refused };
}
