// @ts-check
// The Pi adapter of Intent Verification Kit's hooks, for Pi 1 (written against 1.10.0).
//
// Pi has no command hooks: it runs extensions in its own process. `ivk hooks install` writes
// the extension `.pi/extensions/ivk.js` (extension.mjs), which before each tool call hands the
// call to `ivk hook pi pre-tool-use` and blocks it when this adapter refuses it (exit 2 with the
// reason on stderr; exit 0 lets it run), and which, when the agent is about to finish and
// IVK_CHANGE is set, asks `ivk hook pi stop` (exit 2 with the next step keeps the agent
// working). Input it cannot read, or a failure while it decides, is refused too. Everything
// that names Pi is in this folder.

import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { isAbsolute, relative, resolve } from 'node:path';
import { failedWhileChecking, unreadable } from '../../dist/hooks/answers.js';
import { checkCommand, checkWrite, needsText } from '../../dist/hooks/rules.js';
import { BLOCK_BEGIN_MARK } from '../../dist/process-rules.js';
import { agentsSkill } from '../agents-skill.mjs';
import { EXTENSION_DEFAULT, EXTENSION_FILE, EXTENSION_MARK, extensionText } from './extension.mjs';
import { turnedOff } from './settings.mjs';

export const name = 'pi';
export { EXTENSION_FILE };
/** Pi's project settings, whose `extensions` list can turn the extension off. Read, never written. */
export const SETTINGS = '.pi/settings.json';
/** Pi's tools that run a command line. */
export const SHELL_TOOLS = ['bash', 'powershell'];
export const files = [EXTENSION_FILE, SETTINGS];
export const dirs = ['.pi', '.pi/extensions'];

const PRE_TOOL_USE = 'pi pre-tool-use';
const STOP = 'pi stop';

/** What install says whenever it adds or updates the extension: Pi skips it until the project is trusted. */
export const TRUST_NOTE =
  `${EXTENSION_FILE}: note: Pi skips the project's extensions until you trust the project: start pi here and trust it, ` +
  'or use /trust. A run without a terminal (pi -p, --mode json or rpc) skips them unless started with --approve. ' +
  'Until then only the pre-push hook and the CI guard check a Pi agent.';

/** What `hooks status` adds for Pi. */
export const statusNotes = [
  `${EXTENSION_FILE}: note: hooks status cannot see whether Pi trusts this project; Pi skips the extension of a project ` +
    'nobody trusted, and when started with --no-extensions.',
];

/** @typedef {Record<string, unknown>} Json */
/** @typedef {{ exitCode: 0 | 1 | 2, stdout: string, stderr: string }} CommandResult */

/** @param {unknown} value @returns {value is Json} */
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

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
 * The file a refusal names for the numbered rules, as the Claude Code hook names it: AGENTS.md
 * when it holds the block `ivk init` writes, else CLAUDE.md when the project has one (Pi reads
 * both as context), else the block itself.
 * @param {string} root
 */
function rulesOf(root) {
  try {
    if (readFileSync(resolve(root, 'AGENTS.md'), 'utf8').includes(BLOCK_BEGIN_MARK)) return { rules: 'AGENTS.md' };
  } catch {}
  if (existsSync(resolve(root, 'CLAUDE.md'))) return { rules: 'CLAUDE.md' };
  return { rules: 'the rules that "ivk init" writes into AGENTS.md' };
}

// --- Skills -----------------------------------------------------------------------

/** The spec skill where Pi reads project skills. @param {{ name: string, description: string, body: string }} skill @param {string} mark */
export function skillFile(skill, mark) {
  return agentsSkill(skill, mark);
}

// --- The tool call ------------------------------------------------------------------

/** Unicode spaces Pi turns into plain ones in a path. */
const UNICODE_SPACES = /[  -   　]/g;

/** A path as Pi's tools resolve it: a leading `@` dropped, `~` expanded, against the working folder. @param {string} path @param {string} base */
function piPath(path, base) {
  let p = path.replace(UNICODE_SPACES, ' ');
  if (p.startsWith('@')) p = p.slice(1);
  if (p === '~') p = homedir();
  else if (p.startsWith('~/')) p = resolve(homedir(), p.slice(2));
  return isAbsolute(p) ? p : resolve(base, p);
}

/** @param {string} text */
const toLF = (text) => text.replace(/\r\n?/g, '\n');

/**
 * The replacements of an `edit` call, or null when its input cannot be read: `edits` (a list of
 * `{ oldText, newText }`), and the single form with `oldText`/`newText` at the top.
 * @param {Json} args
 */
function editsOf(args) {
  /** @type {Array<{ oldText: string, newText: string }>} */
  const out = [];
  if (args.edits !== undefined) {
    if (!Array.isArray(args.edits)) return null;
    for (const e of args.edits) {
      if (!isObject(e) || typeof e.oldText !== 'string' || typeof e.newText !== 'string') return null;
      out.push({ oldText: e.oldText, newText: e.newText });
    }
  }
  if (args.oldText !== undefined || args.newText !== undefined) {
    if (typeof args.oldText !== 'string' || typeof args.newText !== 'string') return null;
    out.push({ oldText: args.oldText, newText: args.newText });
  }
  return args.edits === undefined && out.length === 0 ? null : out;
}

/**
 * What an `edit` leaves in its file, or undefined when the hook cannot tell: each `oldText` must
 * be in the original text exactly once, and no two may overlap. Pi also matches loosely
 * (trailing whitespace, Unicode quotes and dashes), which the hook does not copy.
 * @param {Array<{ oldText: string, newText: string }>} edits @param {string} abs
 */
function edited(edits, abs) {
  if (!existsSync(abs)) return undefined;
  const text = toLF(readFileSync(abs, 'utf8').replace(/^﻿/, ''));
  /** @type {Array<{ at: number, length: number, to: string }>} */
  const found = [];
  for (const e of edits) {
    const from = toLF(e.oldText);
    if (from === '') return undefined;
    const at = text.indexOf(from);
    if (at === -1 || text.indexOf(from, at + 1) !== -1) return undefined;
    found.push({ at, length: from.length, to: toLF(e.newText) });
  }
  found.sort((a, b) => a.at - b.at);
  let out = '';
  let from = 0;
  for (const f of found) {
    if (f.at < from) return undefined;
    out += text.slice(from, f.at) + f.to;
    from = f.at + f.length;
  }
  return out + text.slice(from);
}

/**
 * Check one Pi tool call against the rules.
 * @param {{ toolName?: unknown, input?: unknown, cwd?: unknown }} call
 * @param {string} root the project folder
 * @returns {string | null} the refusal, or null to let the call run
 */
export function check(call, root) {
  const tool = call?.toolName;
  if (typeof tool !== 'string' || tool === '') return unreadable('it names no tool');
  if (!SHELL_TOOLS.includes(tool) && tool !== 'edit' && tool !== 'write') return null;
  const args = call.input;
  if (!isObject(args)) return unreadable(`the ${tool} call has no input`);
  const rules = rulesOf(root);
  if (SHELL_TOOLS.includes(tool)) {
    if (typeof args.command !== 'string') return unreadable(`the ${tool} call has no command`);
    return checkCommand(args.command, rules);
  }
  if (typeof args.path !== 'string' || args.path === '') return unreadable(`the ${tool} call names no file`);
  const base = typeof call.cwd === 'string' && call.cwd !== '' ? call.cwd : root;
  const abs = piPath(args.path, base);
  if (tool === 'write') {
    if (typeof args.content !== 'string') return unreadable('the write call has no content');
    return checkWrite(root, abs, args.content, rules);
  }
  const edits = editsOf(args);
  if (edits === null) return unreadable('the edit call has no list of edits');
  if (!needsText(root, abs)) return checkWrite(root, abs, undefined, rules);
  const after = edited(edits, abs);
  if (after === undefined) {
    const rel = relative(root, abs);
    return unreadable(`it cannot tell what this edit call leaves in ${rel.startsWith('..') || isAbsolute(rel) ? abs : rel}`);
  }
  return checkWrite(root, abs, after, rules);
}

/** The project folder the extension names, else the process's. @param {Json} input @param {string} cwd */
const rootOf = (input, cwd) => (typeof input.root === 'string' && input.root !== '' ? input.root : cwd);

/**
 * pre-tool-use: exit 2 with the refusal, or 0.
 * @param {string} text @param {NodeJS.ProcessEnv} _env @param {string} cwd
 * @returns {CommandResult}
 */
function preToolUse(text, _env, cwd) {
  const input = parse(text);
  if (input === null) return { exitCode: 2, stdout: '', stderr: unreadable('it is not a JSON object') };
  let refusal;
  try {
    refusal = check(input, rootOf(input, cwd));
  } catch (error) {
    refusal = failedWhileChecking(error);
  }
  return refusal === null ? { exitCode: 0, stdout: '', stderr: '' } : { exitCode: 2, stdout: '', stderr: refusal };
}

/**
 * stop: without IVK_CHANGE the agent may stop. Otherwise `ivk loop` answers, as for the Claude
 * Code stop hook: its continue (exit 1) becomes exit 2 with its line, which the extension gives
 * the agent as its next turn; a stop is exit 0 with what it printed, which the extension shows.
 * @param {string} text @param {NodeJS.ProcessEnv} env @param {string} cwd
 * @returns {CommandResult}
 */
function stop(text, env, cwd) {
  const change = env.IVK_CHANGE;
  if (!change) return { exitCode: 0, stdout: '', stderr: '' };
  /** @type {{ runLoop: (opts: { cwd: string, change: string }) => CommandResult }} */
  const { runLoop } = createRequire(import.meta.url)('../../dist/commands/loop.js');
  const r = runLoop({ cwd: rootOf(parse(text) ?? {}, cwd), change });
  if (r.exitCode === 1) return { exitCode: 2, stdout: '', stderr: r.stderr || r.stdout };
  return { exitCode: 0, stdout: r.exitCode === 2 ? r.stderr : r.stdout, stderr: '' };
}

export const events = { 'pre-tool-use': preToolUse, stop };

// --- The extension file -------------------------------------------------------------

/** The prefix an extension text runs the CLI with, or null when it is not Intent Verification Kit's. @param {string} text */
function prefixOf(text) {
  if (!text.startsWith(EXTENSION_MARK)) return null;
  const m = /^const COMMAND = (.*);$/m.exec(text);
  if (!m) return null;
  try {
    const value = JSON.parse(m[1]);
    return value === null ? EXTENSION_DEFAULT : typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

/**
 * Its two hooks, both in the extension file, as that file and the project settings hold them.
 * @param {Record<string, string | null>} texts
 */
export function seen(texts) {
  const extension = texts[EXTENSION_FILE] ?? null;
  const off = turnedOff(texts[SETTINGS] ?? null);
  const prefix = extension === null ? null : prefixOf(extension);
  const command = prefix === EXTENSION_DEFAULT ? null : prefix;
  /** @type {'current' | 'out of date' | 'missing' | 'disabled'} */
  const state =
    extension === null ? 'missing' : off ? 'disabled' : prefix !== null && extension === extensionText(command) ? 'current' : 'out of date';
  const text = JSON.stringify({ extension, off });
  const shown = extension === null ? null : (prefix ?? '');
  return [PRE_TOOL_USE, STOP].map((id) => ({ id, file: EXTENSION_FILE, state, text, prefix: shown }));
}

/**
 * The extension file: written when missing or out of date, with the prefix asked for, else the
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
  const now = texts[EXTENSION_FILE] ?? null;
  const prefix = now === null ? null : prefixOf(now);
  if (now !== null && prefix === null) {
    refused.push(`${EXTENSION_FILE}: exists and is not Intent Verification Kit's extension; left unchanged.`);
    return { writes, lines, notes, refused };
  }
  const kept = prefix === null || prefix === EXTENSION_DEFAULT ? null : prefix;
  const command = opts.command ?? kept;
  const text = extensionText(command);
  if (now === text) {
    for (const id of [PRE_TOOL_USE, STOP]) lines.push({ id, file: EXTENSION_FILE, action: 'unchanged' });
  } else {
    writes[EXTENSION_FILE] = text;
    const action = now === null ? 'added' : 'updated';
    const runs = command === null ? EXTENSION_DEFAULT : `"${command} hook pi <event>"`;
    for (const id of [PRE_TOOL_USE, STOP]) lines.push({ id, file: EXTENSION_FILE, action, detail: `runs ${runs}` });
    notes.push(TRUST_NOTE);
  }
  if (turnedOff(texts[SETTINGS] ?? null)) {
    notes.push(`${SETTINGS}: note: its "extensions" list turns the extension off; install does not change that setting`);
  }
  return { writes, lines, notes, refused };
}
