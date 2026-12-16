// @ts-check
// The Claude Code adapter of Intent Verification Kit's hooks.
//
// It ships in the package beside dist/, outside src/: everything that names Claude Code
// lives here, so the product under src/ stays the same whatever the harness. The CLI
// loads it by name for `ivk hook claude-code <event>` and for `ivk hooks
// install`/`status` (src/hooks/harness.ts describes what it provides). It translates
// Claude Code's hook input and output to the harness-neutral rules, and writes and reads
// its hooks in `.claude/settings.json`.
//
// PreToolUse: exit 2 blocks the call and shows stderr to the agent. Claude Code lets a
// call through when a hook fails any other way, so this hook fails closed: input it
// cannot read, or a failure while it decides, is exit 2 too. Stop: exit 2 keeps the
// agent working and shows it stderr.

import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, resolve } from 'node:path';
import { checkCommand, checkWrite, needsText } from '../../dist/hooks/rules.js';
import { failedWhileChecking, unreadable } from '../../dist/hooks/answers.js';
import { BLOCK_BEGIN_MARK } from '../../dist/process-rules.js';
import { outdatedPrefix, upgradedPrefix } from '../../dist/earlier-names.js';
import { LAUNCHER, LAUNCHER_COMMAND, LAUNCHER_FILE } from './launcher.mjs';

export const name = 'claude-code';
/** Chosen when a project names no harness in ivk/config.yaml (harness-choice). */
export const byDefault = true;
export const SETTINGS = '.claude/settings.json';
export const LOCAL_SETTINGS = '.claude/settings.local.json';
/** The tools that run a command line: their `command` is checked as a shell command. */
export const SHELL_TOOLS = ['Bash', 'PowerShell'];
/** The tools that write a file: their file is checked, with the text they leave where the rules need it. */
export const EDIT_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
/** The PreToolUse matcher: every tool the hook has rules for, and only those. */
export const MATCHER = [...SHELL_TOOLS, ...EDIT_TOOLS].join('|');
export const files = [SETTINGS, LOCAL_SETTINGS, LAUNCHER_FILE];
export const dirs = ['.claude'];

/**
 * The file a refusal names for the numbered rules: AGENTS.md when it holds the block
 * `ivk init` writes, else CLAUDE.md when the project has one, else the block itself,
 * which `ivk init` would write. A refusal never names a file that is not there (first-run).
 * @param {string} root
 */
function rulesOf(root) {
  const text = (/** @type {string} */ name) => {
    try {
      return readFileSync(resolve(root, name), 'utf8');
    } catch {
      return null;
    }
  };
  if (text('AGENTS.md')?.includes(BLOCK_BEGIN_MARK)) return { rules: 'AGENTS.md' };
  if (existsSync(resolve(root, 'CLAUDE.md'))) return { rules: 'CLAUDE.md' };
  return { rules: 'the rules that "ivk init" writes into AGENTS.md' };
}
const PRE_TOOL_USE = 'claude-code pre-tool-use';
const STOP = 'claude-code stop';
const PRE_TOOL_USE_TAIL = 'hook claude-code pre-tool-use';
const STOP_TAIL = 'hook claude-code stop';

/** @typedef {Record<string, unknown>} Json */
/** @typedef {{ exitCode: 0 | 1 | 2, stdout: string, stderr: string, failedWhileDeciding?: true }} CommandResult */

/** @param {unknown} value @returns {value is Json} */
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
/** @param {unknown} a @param {unknown} b */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// --- Skills -----------------------------------------------------------------------

/**
 * A project skill (https://code.claude.com/docs/en/skills). The frontmatter is read only
 * when it starts on line 1, so the marker comes after it. No shell injection (`!` and a
 * command in backticks): when the command fails, so does the whole skill.
 * @param {{ name: string, description: string, body: string }} skill @param {string} mark
 */
export function skillFile(skill, mark) {
  return {
    path: `.claude/skills/${skill.name}/SKILL.md`,
    // A JSON string is a quoted YAML string, whatever the text holds.
    text: `---\nname: ${skill.name}\ndescription: ${JSON.stringify(skill.description)}\n---\n\n<!-- ${mark} -->\n\n${skill.body}`,
  };
}

// --- The hook input ---------------------------------------------------------------

/**
 * The text one replacement leaves; the text unchanged when the old text is not there
 * (the edit fails).
 * @param {string} text
 * @param {{ old_string?: unknown, new_string?: unknown, replace_all?: unknown }} edit
 */
function replace(text, edit) {
  const from = typeof edit.old_string === 'string' ? edit.old_string : '';
  const to = typeof edit.new_string === 'string' ? edit.new_string : '';
  if (from === '') return text === '' ? to : text;
  if (!text.includes(from)) return text;
  return edit.replace_all === true ? text.split(from).join(to) : text.replace(from, () => to);
}

/**
 * What an Edit, MultiEdit or Write call would leave in its file; undefined when it
 * cannot be told.
 * @param {string} tool @param {Json} args @param {string} abs
 * @returns {string | undefined}
 */
function after(tool, args, abs) {
  if (tool === 'Write') return typeof args.content === 'string' ? args.content : undefined;
  const now = existsSync(abs) ? readFileSync(abs, 'utf8') : '';
  if (tool === 'Edit') return replace(now, args);
  if (tool === 'MultiEdit' && Array.isArray(args.edits)) {
    return args.edits.reduce((text, edit) => replace(text, isObject(edit) ? edit : {}), now);
  }
  return undefined;
}

/**
 * Check one PreToolUse call against the rules. Input it cannot read for a tool it has
 * rules for is refused.
 * @param {{ tool_name?: unknown, tool_input?: unknown, cwd?: string }} input
 * @param {string} root the project folder
 * @returns {string | null} the refusal, or null to let the call through
 */
export function check(input, root) {
  const tool = input?.tool_name;
  if (typeof tool !== 'string' || tool === '') return unreadable('it names no tool');
  if (!SHELL_TOOLS.includes(tool) && !EDIT_TOOLS.includes(tool)) return null;
  const args = input.tool_input;
  if (!isObject(args)) return unreadable(`the ${tool} call has no input`);
  if (SHELL_TOOLS.includes(tool)) {
    if (typeof args.command !== 'string') return unreadable(`the ${tool} call has no command`);
    return checkCommand(args.command, rulesOf(root));
  }
  const file = args.file_path ?? args.notebook_path;
  if (typeof file !== 'string') return unreadable(`the ${tool} call names no file`);
  const abs = isAbsolute(file) ? file : resolve(root, file);
  // A file the rules judge by its text (hook configuration, a change.yaml) is compared by what the call leaves in it.
  return checkWrite(root, file, needsText(root, file) ? after(tool, args, abs) : undefined, rulesOf(root));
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

/** The project folder Claude Code means: its environment, the input's cwd, or the process's. */
/** @param {Json} input @param {NodeJS.ProcessEnv} env @param {string} cwd */
const projectDir = (input, env, cwd) => env.CLAUDE_PROJECT_DIR || (typeof input.cwd === 'string' ? input.cwd : '') || cwd;

/**
 * PreToolUse: exit 2 with the refusal, or 0. Input it cannot read, and a failure while
 * it decides, are refused: the hook's failure is never why a call goes through.
 * @param {string} text @param {NodeJS.ProcessEnv} env @param {string} cwd
 * @returns {CommandResult}
 */
function preToolUse(text, env, cwd) {
  const input = parse(text);
  if (input === null) return { exitCode: 2, stdout: '', stderr: unreadable('it is not a JSON object') };
  let refusal;
  try {
    refusal = check(input, projectDir(input, env, cwd));
  } catch (error) {
    // Marked, so that the repository's hook script can let its recovery commands through.
    return { exitCode: 2, stdout: '', stderr: failedWhileChecking(error), failedWhileDeciding: true };
  }
  return refusal === null ? { exitCode: 0, stdout: '', stderr: '' } : { exitCode: 2, stdout: '', stderr: refusal };
}

/**
 * Stop: without IVK_CHANGE the agent may stop. Otherwise `ivk loop`
 * answers: its continue (exit 1) becomes exit 2 with its line, which keeps the agent
 * working; a stop, or no answer, lets it stop.
 * @param {string} text @param {NodeJS.ProcessEnv} env @param {string} cwd
 * @returns {CommandResult}
 */
function stop(text, env, cwd) {
  const change = env.IVK_CHANGE;
  if (!change) return { exitCode: 0, stdout: '', stderr: '' };
  // Loaded only here: a PreToolUse call runs before every tool call and needs none of it.
  /** @type {{ runLoop: (opts: { cwd: string, change: string }) => CommandResult }} */
  const { runLoop } = createRequire(import.meta.url)('../../dist/commands/loop.js');
  const r = runLoop({ cwd: projectDir(parse(text) ?? {}, env, cwd), change });
  if (r.exitCode === 1) return { exitCode: 2, stdout: '', stderr: r.stderr || r.stdout };
  return { exitCode: 0, stdout: r.stdout, stderr: r.exitCode === 2 ? r.stderr : '' };
}

export const events = { 'pre-tool-use': preToolUse, stop };

// --- The settings ----------------------------------------------------------------

/** The PreToolUse entry install writes. @param {string} prefix @returns {Json} */
export function preToolUseEntry(prefix) {
  return { matcher: MATCHER, hooks: [{ type: 'command', command: `${prefix} ${PRE_TOOL_USE_TAIL}`, timeout: 10 }] };
}

/** The Stop entry install writes. @param {string} prefix @returns {Json} */
export function stopEntry(prefix) {
  return { hooks: [{ type: 'command', command: `${prefix} ${STOP_TAIL}` }] };
}

/** @param {unknown} command @param {string} tail */
function prefixOf(command, tail) {
  if (typeof command !== 'string') return null;
  const text = command.trim();
  return text.endsWith(` ${tail}`) ? text.slice(0, -(tail.length + 1)) : null;
}

/** The settings as an object, or null when missing or not a JSON object. @param {string | null | undefined} text */
function parseSettings(text) {
  return text == null ? null : parse(text);
}

/**
 * Intent Verification Kit's entry under an event: where it is, and its command prefix.
 * @param {Json | null} settings @param {'PreToolUse' | 'Stop'} event @param {string} tail
 */
function findEntry(settings, event, tail) {
  const hooks = settings?.hooks;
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

/** @param {Json | null} settings */
const disabled = (settings) => settings?.disableAllHooks === true;

/**
 * Its two hooks as the settings files hold them.
 * @param {Record<string, string | null>} texts
 */
export function seen(texts) {
  const settings = parseSettings(texts[SETTINGS]);
  const off = disabled(settings) || disabled(parseSettings(texts[LOCAL_SETTINGS]));
  /** @param {string} id @param {'PreToolUse' | 'Stop'} event @param {string} tail @param {(prefix: string) => Json} make */
  const one = (id, event, tail, make) => {
    const found = findEntry(settings, event, tail);
    const prefix = found?.prefix ?? null;
    // Through the launcher, the hook is the entry and the launcher's text together (first-run).
    const launcher = prefix === LAUNCHER_COMMAND ? (texts[LAUNCHER_FILE] ?? null) : undefined;
    const text = JSON.stringify({ entry: found?.entry ?? null, off, ...(launcher === undefined ? {} : { launcher }) });
    const fits = found !== null && same(found.entry, make(found.prefix)) && (launcher === undefined || launcher === LAUNCHER);
    // A prefix that runs a removed command, or asks a registry, is out of date however it reads (first-run).
    const outdated = prefix !== null && outdatedPrefix(prefix);
    /** @type {'current' | 'out of date' | 'missing' | 'disabled'} */
    const state = found === null ? 'missing' : off ? 'disabled' : fits && !outdated ? 'current' : 'out of date';
    return { id, file: SETTINGS, state, text, prefix, ...(outdated ? { upgrade: upgradedPrefix(prefix, LAUNCHER_COMMAND) } : {}) };
  };
  return [one(PRE_TOOL_USE, 'PreToolUse', PRE_TOOL_USE_TAIL, preToolUseEntry), one(STOP, 'Stop', STOP_TAIL, stopEntry)];
}

/**
 * Its two entries merged into `.claude/settings.json`: every key and entry it did not
 * write is kept in order; its own entry, when out of date, is replaced where it is.
 * @param {Record<string, string | null>} texts
 * @param {{ command?: string, defaultCommand: string, rename?: (prefix: string) => string }} opts
 *   `rename` gives an installed prefix that runs the CLI under an earlier name its present one.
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
  const text = texts[SETTINGS] ?? null;
  const settings = text === null ? {} : parseSettings(text);
  if (settings === null) {
    refused.push(`${SETTINGS}: not a JSON object; left unchanged. Fix it, then run "ivk hooks install" again.`);
    return { writes, lines, notes, refused };
  }
  if (settings.hooks !== undefined && !isObject(settings.hooks)) {
    refused.push(`${SETTINGS}: "hooks" is not an object; left unchanged.`);
    return { writes, lines, notes, refused };
  }
  const hooks = isObject(settings.hooks) ? settings.hooks : {};
  let changed = false;
  /** @param {string} id @param {'PreToolUse' | 'Stop'} event @param {string} tail @param {(prefix: string) => Json} make */
  const place = (id, event, tail, make) => {
    const found = findEntry(settings, event, tail);
    // The launcher by default; an out-of-date prefix gets what replaces it, a project's own is kept (first-run).
    const kept = found === null ? null : outdatedPrefix(found.prefix) ? upgradedPrefix(found.prefix, LAUNCHER_COMMAND) : found.prefix;
    const entry = make(opts.command ?? kept ?? LAUNCHER_COMMAND);
    if (found !== null && same(found.entry, entry)) {
      lines.push({ id, file: SETTINGS, action: 'unchanged' });
      return;
    }
    const list = Array.isArray(hooks[event]) ? [...hooks[event]] : [];
    if (found === null) list.push(entry);
    else list[found.index] = entry;
    hooks[event] = list;
    settings.hooks = hooks;
    changed = true;
    lines.push({ id, file: SETTINGS, action: found === null ? 'added' : 'updated', detail: JSON.stringify(entry) });
  };
  place(PRE_TOOL_USE, 'PreToolUse', PRE_TOOL_USE_TAIL, preToolUseEntry);
  place(STOP, 'Stop', STOP_TAIL, stopEntry);
  // The launcher the entries run, written whenever one of them uses it (first-run).
  const usesLauncher = ['PreToolUse', 'Stop'].some((event) =>
    (settings.hooks?.[event] ?? []).some((/** @type {Json} */ entry) => JSON.stringify(entry).includes(LAUNCHER_COMMAND.replace(/"/g, '\\"'))),
  );
  if (usesLauncher && texts[LAUNCHER_FILE] !== LAUNCHER) {
    writes[LAUNCHER_FILE] = LAUNCHER;
    lines.push({ id: 'claude-code launcher', file: LAUNCHER_FILE, action: texts[LAUNCHER_FILE] == null ? 'added' : 'updated' });
  }
  if (seen(texts)[0].state === 'disabled') {
    notes.push(`${SETTINGS}: note: hooks are turned off by "disableAllHooks"; install does not change that setting`);
  }
  if (changed) writes[SETTINGS] = `${JSON.stringify(settings, null, 2)}\n`;
  return { writes, lines, notes, refused };
}
