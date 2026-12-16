// @ts-check
// The text of the launcher `ivk hooks install` writes into a project as
// `.codex/ivk-hook.mjs`. Codex runs it for each hook in the session's folder, which can be a
// subfolder, so the hook command finds it from the repository's top folder. It finds ivk
// in the project's own packages or on the path, never through a package registry, and runs
// `ivk hook codex <event>`. Where ivk is missing it refuses every command and patch with
// exit 2, the code Codex blocks on, apart from exactly `npm ci`, which installs what the
// project brings; the stop hook lets the agent stop.

/** Where the launcher lives in a project. */
export const LAUNCHER_FILE = '.codex/ivk-hook.mjs';

/** The command prefix of the hooks that run through the launcher. */
export const LAUNCHER_COMMAND = 'node "$(git rev-parse --show-toplevel)/.codex/ivk-hook.mjs"';

export const LAUNCHER = `#!/usr/bin/env node
// Written by "ivk hooks install": runs "ivk hook codex <event>" with ivk from this
// project's packages or the path, never from a package registry. Update it with
// "ivk hooks install", not by hand.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const event = args[2];
// The project is the folder that holds .codex/, wherever Codex started the session.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
let input = Buffer.alloc(0);
try {
  input = readFileSync(0);
} catch {}

/** The CLI of the project's own packages: node_modules/ivk here or in a folder above. */
function fromProject() {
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

const bin = fromProject();
const found = bin ?? onPath();
if (found !== null) {
  const run = bin
    ? spawnSync(process.execPath, [bin, ...args], { input, stdio: ['pipe', 'inherit', 'inherit'] })
    : spawnSync(found, args, { input, stdio: ['pipe', 'inherit', 'inherit'], shell: process.platform === 'win32' });
  // A CLI that cannot be started or is ended by a signal refuses, as the hook fails closed.
  process.exit(typeof run.status === 'number' ? run.status : event === 'stop' ? 0 : 2);
}

const missing =
  'ivk is not installed here, so the hook of Intent Verification Kit cannot check this call: the hook is failing, ' +
  'not a rule. Run "npm ci" if the project brings ivk, or install it as ' +
  'docs/hooks.md#install-the-cli-in-a-project says.';
if (event === 'stop') {
  process.stderr.write(missing + '\\n');
  process.exit(0);
}
let command = null;
try {
  const call = JSON.parse(input.toString('utf8'));
  if (call.tool_name === 'Bash' && typeof call.tool_input.command === 'string') command = call.tool_input.command.trim();
} catch {}
if (command === 'npm ci') process.exit(0);
process.stderr.write('Refused: ' + missing + ' Only "npm ci" passes until then.\\n');
process.exit(2);
`;
