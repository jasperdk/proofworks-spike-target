// @ts-check
// The text of the plugin `ivk hooks install` writes into a project as
// `.opencode/plugins/ivk.js`. opencode 2 loads it from there and runs its `setup`; before
// each tool call it hands the call to `ivk hook opencode pre-tool-use` and rejects the
// call when the CLI refuses it, or when there is no answer it can read. It holds no rule.
// It imports only Node's modules: opencode loads a plain object with `id` and `setup`.

import { HOOK_FAILED, failedWhileChecking, unreadable } from '../../dist/hooks/answers.js';

/** Where the plugin lives in a project. */
export const PLUGIN_FILE = '.opencode/plugins/ivk.js';
/** The id opencode knows the plugin by, and a config would name to turn it off. */
export const PLUGIN_ID = 'intent-verification-kit';
/** The line that marks the file as Intent Verification Kit's. */
export const PLUGIN_MARK = '// Written by "ivk hooks install":';
/** How the plugin runs the CLI when install was given no `--command`. */
export const PLUGIN_DEFAULT = 'ivk from the project\'s packages or the path';

const MISSING =
  'ivk is not installed here, so the hook of Intent Verification Kit cannot check this call: the hook is failing, ' +
  'not a rule. Run "npm ci" if the project brings ivk, or install it as ' +
  'docs/hooks.md#install-the-cli-in-a-project says.';

/**
 * The plugin file: `command` is the prefix that runs the CLI (`<prefix> hook opencode
 * pre-tool-use`), or null to find ivk in the project's packages or on the path.
 * @param {string | null} command
 */
export function pluginText(command) {
  return `${PLUGIN_MARK} Intent Verification Kit's plugin for opencode 2.
// Before each tool call it asks "ivk hook opencode pre-tool-use" and rejects the call when
// ivk refuses it, or when no answer can be read. ivk comes from this project's packages or
// the path, never from a package registry. Update it with "ivk hooks install", not by hand.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const COMMAND = ${JSON.stringify(command)};
const TIMEOUT_MS = 30000;
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ARGS = ['hook', 'opencode', 'pre-tool-use'];
const FAILED = ${JSON.stringify(HOOK_FAILED)};
const MISSING = ${JSON.stringify(MISSING)};
const failed = (why) => ${JSON.stringify(failedWhileChecking('\u0000'))}.replace('\\u0000', why);
const unreadable = (what) => ${JSON.stringify(unreadable('\u0000'))}.replace('\\u0000', what);

/** The CLI of the project's own packages: node_modules/ivk here or in a folder above. */
function fromProject() {
  for (let dir = ROOT; ; dir = dirname(dir)) {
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

/** Node itself: opencode's own executable is not Node, so "node" from the path then. */
const NODE = process.versions.bun === undefined && process.release?.name === 'node' ? process.execPath : 'node';

/** Run the CLI with the call on stdin: its exit code, signal and stderr, or why it could not run. */
function run(input) {
  return new Promise((resolve) => {
    let child;
    const options = { cwd: ROOT, stdio: ['pipe', 'ignore', 'pipe'] };
    if (COMMAND !== null) child = spawn(COMMAND + ' ' + ARGS.join(' '), { ...options, shell: true });
    else {
      const bin = fromProject();
      const found = bin === null ? onPath() : null;
      if (bin === null && found === null) return resolve({ missing: true });
      child = bin !== null ? spawn(NODE, [bin, ...ARGS], options) : spawn(found, ARGS, { ...options, shell: process.platform === 'win32' });
    }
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
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('close', (status, signal) => finish({ status, signal, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

/** The answer for one call: null to let it run, or the message it is rejected with. */
async function ask(call) {
  if (typeof call.tool !== 'string' || call.tool === '') return unreadable('it names no tool');
  const answer = await run(JSON.stringify(call));
  if (answer.missing) {
    const command = call.tool === 'shell' && call.input && typeof call.input.command === 'string' ? call.input.command.trim() : null;
    return command === 'npm ci' ? null : 'Refused: ' + MISSING + ' Only "npm ci" passes until then.';
  }
  if (answer.error) return failed(answer.error);
  if (answer.status === 0) return null;
  if (answer.status === 2 && answer.stderr.trim() !== '') return answer.stderr.trim();
  return failed(answer.signal ? 'ivk was ended by ' + answer.signal : 'ivk exited with ' + answer.status);
}

export default {
  id: ${JSON.stringify(PLUGIN_ID)},
  async setup(ctx) {
    const directory = typeof ctx?.location?.directory === 'string' ? ctx.location.directory : ROOT;
    await ctx.tool.hook('execute.before', async (event) => {
      let refusal;
      try {
        refusal = await ask({ tool: event?.tool, input: event?.input, codemode: event?.codemode === true, directory, root: ROOT });
      } catch (error) {
        refusal = failed(error instanceof Error ? error.message : String(error));
      }
      if (refusal !== null) throw new Error(refusal);
    });
  },
};
`;
}
