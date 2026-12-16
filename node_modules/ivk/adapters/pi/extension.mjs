// @ts-check
// The text of the extension `ivk hooks install` writes into a project as
// `.pi/extensions/ivk.js`. Pi loads it once the project is trusted. Before each tool call it hands
// the call to `ivk hook pi pre-tool-use` and blocks the call when the CLI refuses it, or when
// there is no answer it can read. When the agent is about to finish and IVK_CHANGE is set, it
// asks `ivk hook pi stop` and asks Pi for one more turn while the loop says continue. It holds no
// rule, and imports only Node's modules.

import { failedWhileChecking, unreadable } from '../../dist/hooks/answers.js';

/** Where the extension lives in a project. */
export const EXTENSION_FILE = '.pi/extensions/ivk.js';
/** The line that marks the file as Intent Verification Kit's. */
export const EXTENSION_MARK = '// Written by "ivk hooks install":';
/** How the extension runs the CLI when install was given no `--command`. */
export const EXTENSION_DEFAULT = "ivk from the project's packages or the path";
/** Failed stop checks in a row that keep the agent working; the next one lets it stop. */
export const MAX_FAILED_STOPS = 3;

const MISSING =
  'ivk is not installed here, so the hook of Intent Verification Kit cannot check this call: the hook is failing, ' +
  'not a rule. Run "npm ci" if the project brings ivk, or install it as ' +
  'docs/hooks.md#install-the-cli-in-a-project says.';

/** A message with a hole, `\u0000`, the extension fills in. */
const HOLE = '\u0000';

/**
 * The extension file: `command` is the prefix that runs the CLI (`<prefix> hook pi <event>`), or
 * null to find ivk in the project's packages or on the path.
 * @param {string | null} command
 */
export function extensionText(command) {
  return `${EXTENSION_MARK} Intent Verification Kit's extension for Pi 1.
// Before each tool call it asks "ivk hook pi pre-tool-use" and blocks the call when ivk refuses
// it, or when no answer can be read. When the agent is about to finish and IVK_CHANGE is set, it
// asks "ivk hook pi stop" and asks for one more turn while "ivk loop" says continue. ivk comes
// from this project's packages or the path, never from a package registry. Update it with
// "ivk hooks install", not by hand.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const COMMAND = ${JSON.stringify(command)};
const TIMEOUT_MS = 30000;
const MAX_FAILED_STOPS = ${MAX_FAILED_STOPS};
const MISSING = ${JSON.stringify(MISSING)};
const failed = (why) => ${JSON.stringify(failedWhileChecking(HOLE))}.replace('\\u0000', why);
const unreadable = (what) => ${JSON.stringify(unreadable(HOLE))}.replace('\\u0000', what);

/** The project folder: two levels above this file, which Pi loads from the project's .pi folder. */
function here() {
  try {
    return fileURLToPath(new URL('../..', import.meta.url));
  } catch {
    return null;
  }
}
const HERE = here();

/** The CLI of the project's own packages: node_modules/ivk here or in a folder above. */
function fromProject(root) {
  for (let dir = root; ; dir = dirname(dir)) {
    const pkg = join(dir, 'node_modules', 'ivk', 'package.json');
    if (existsSync(pkg)) {
      try {
        const bin = JSON.parse(readFileSync(pkg, 'utf8')).bin;
        const rel = typeof bin === 'string' ? bin : bin && bin.ivk;
        if (typeof rel === 'string') return join(dirname(pkg), rel);
      } catch {}
    }
    if (dirname(dir) === dir) return null;
  }
}

/** An ivk on the path, as "npm link" gives. */
function onPath() {
  const names = process.platform === 'win32' ? ['ivk.cmd', 'ivk.exe', 'ivk'] : ['ivk'];
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    for (const name of names) if (dir && existsSync(join(dir, name))) return join(dir, name);
  }
  return null;
}

/** Node itself: when Pi's own executable is not Node, "node" from the path. */
const NODE = process.versions.bun === undefined && process.release?.name === 'node' ? process.execPath : 'node';

/** Run "ivk hook pi <event>" with the input on stdin: its exit code, signal and output, or why it could not run. */
function run(root, event, input) {
  return new Promise((resolve) => {
    const args = ['hook', 'pi', event];
    const options = { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] };
    let child;
    if (COMMAND !== null) child = spawn(COMMAND + ' ' + args.join(' '), { ...options, shell: true });
    else {
      const bin = fromProject(root);
      const found = bin === null ? onPath() : null;
      if (bin === null && found === null) return resolve({ missing: true });
      child = bin !== null ? spawn(NODE, [bin, ...args], options) : spawn(found, args, { ...options, shell: process.platform === 'win32' });
    }
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish({ error: 'ivk did not answer within ' + TIMEOUT_MS / 1000 + ' seconds' });
    }, TIMEOUT_MS);
    child.on('error', (error) => finish({ error: 'ivk could not be started: ' + error.message }));
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('close', (status, signal) => finish({ status, signal, stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

/** Why an answer is not one the extension can read. */
function why(answer) {
  if (answer.missing) return 'ivk is not installed here';
  if (answer.error) return answer.error;
  return answer.signal ? 'ivk was ended by ' + answer.signal : 'ivk exited with ' + answer.status;
}

/** The answer for one tool call: null to let it run, or the reason it is blocked with. */
async function askToolCall(root, event, ctx) {
  const toolName = event && event.toolName;
  if (typeof toolName !== 'string' || toolName === '') return unreadable('it names no tool');
  const cwd = ctx && typeof ctx.cwd === 'string' ? ctx.cwd : root;
  const answer = await run(root, 'pre-tool-use', JSON.stringify({ toolName, input: event.input, cwd, root }));
  if (answer.missing) {
    const input = event.input;
    const command = toolName === 'bash' && input && typeof input.command === 'string' ? input.command.trim() : null;
    return command === 'npm ci' ? null : 'Refused: ' + MISSING + ' Only "npm ci" passes until then.';
  }
  if (answer.error) return failed(answer.error);
  if (answer.status === 0) return null;
  if (answer.status === 2 && answer.stderr.trim() !== '') return answer.stderr.trim();
  return failed(why(answer));
}

export default function (pi) {
  let failedStops = 0;
  const rootOf = (ctx) => HERE ?? (ctx && typeof ctx.cwd === 'string' ? ctx.cwd : process.cwd());
  const notify = (ctx, message, type) => {
    try {
      if (ctx && ctx.hasUI && ctx.ui && typeof ctx.ui.notify === 'function') ctx.ui.notify(message, type);
    } catch {}
  };

  pi.on('tool_call', async (event, ctx) => {
    let refusal;
    try {
      refusal = await askToolCall(rootOf(ctx), event, ctx);
    } catch (error) {
      refusal = failed(error instanceof Error ? error.message : String(error));
    }
    return refusal === null ? undefined : { block: true, reason: refusal };
  });

  pi.on('agent_before_settle', async (event, ctx) => {
    const change = process.env.IVK_CHANGE;
    if (!change) return undefined;
    const entries = event && Array.isArray(event.entries) ? event.entries : [];
    const more = (content) => ({ entries: [...entries, { type: 'custom_message', customType: 'ivk-loop', content, display: true }], continue: true });
    let answer;
    try {
      answer = await run(rootOf(ctx), 'stop', JSON.stringify({ root: rootOf(ctx) }));
    } catch (error) {
      answer = { error: error instanceof Error ? error.message : String(error) };
    }
    if (!answer.missing && !answer.error && answer.status === 0) {
      failedStops = 0;
      const said = (answer.stdout || '').trim();
      if (said !== '') notify(ctx, said, 'info');
      return undefined;
    }
    if (!answer.missing && !answer.error && answer.status === 2 && answer.stderr.trim() !== '') {
      failedStops = 0;
      return more(answer.stderr.trim());
    }
    failedStops++;
    const reason = why(answer);
    if (failedStops > MAX_FAILED_STOPS) {
      failedStops = 0;
      notify(ctx, "Intent Verification Kit's stop check failed " + MAX_FAILED_STOPS + ' times in a row (' + reason + '), so it lets the agent stop. Run "ivk loop ' + change + '" to see where the change stands.', 'error');
      return undefined;
    }
    return more(
      "Intent Verification Kit's stop check failed (" + reason + '), so it cannot tell whether the loop of ' + change +
        ' may stop: this is the hook failing, not a rule. Run "ivk loop ' + change + '" yourself and do what it says; ' +
        'if ivk cannot run, say so and stop. (Failed stop check ' + failedStops + ' of ' + MAX_FAILED_STOPS + ' that keep you working.)',
    );
  });
}
`;
}
