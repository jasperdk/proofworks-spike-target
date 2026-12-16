// @ts-check
// Whether a project's Pi settings (`.pi/settings.json`) turn Intent Verification Kit's extension
// off. Pi 1.10 reads the `extensions` list of the project settings for every extension it finds
// under `.pi/extensions/` (`isEnabledByOverrides` in its package manager): `!<glob>` excludes,
// `+<path>` force-includes, `-<path>` force-excludes; plain entries add extensions and drop none.
// A glob is matched against the path relative to `.pi/`, the file name and the absolute path.
// Where this reader cannot tell, it errs toward "off", never toward "on".

import { isAbsolute, join } from 'node:path';

/** The extension file under `.pi/`, as Pi's settings name it. */
export const EXTENSION_REL = 'extensions/ivk.js';
const EXTENSION_NAME = 'ivk.js';

/** Glob syntax the matcher below does not read: a pattern holding any counts as matching. */
const UNREAD = /[[\]()\\!]/;

/** A glob (`*`, `**`, `?`, `{a,b}`) as a regular expression, or null when it holds other syntax. @param {string} glob */
function globRegex(glob) {
  if (UNREAD.test(glob)) return null;
  let re = '';
  let braces = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      if (braces > 0) return null;
      braces++;
      re += '(?:';
    } else if (c === '}') {
      if (braces === 0) return null;
      braces--;
      re += ')';
    } else if (c === ',' && braces > 0) re += '|';
    else re += c.replace(/[.+^$|]/g, '\\$&');
  }
  return braces === 0 ? new RegExp(`^${re}$`) : null;
}

/** @param {string} path */
const posix = (path) => path.replace(/\\/g, '/');

/** Whether a glob matches one of the names Pi matches it against. @param {string} glob @param {string[]} names */
function globMatches(glob, names) {
  const re = globRegex(posix(glob));
  return re === null || names.some((name) => re.test(name));
}

/** Whether an exact path names the extension. @param {string} path @param {string[]} names */
function exactMatches(path, names) {
  const p = posix(path.startsWith('./') || path.startsWith('.\\') ? path.slice(2) : path);
  return names.includes(p);
}

/**
 * Whether the project settings turn the extension off. `text` is `.pi/settings.json` (null when
 * there is none); `root` the project folder, for patterns that name the absolute path. A file
 * that is not JSON turns it off: what Pi makes of it cannot be told.
 * @param {string | null | undefined} text @param {string} [root]
 */
export function turnedOff(text, root) {
  if (text == null) return false;
  let settings;
  try {
    settings = JSON.parse(text);
  } catch {
    return true;
  }
  if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) return true;
  const entries = Array.isArray(settings.extensions) ? settings.extensions.filter((e) => typeof e === 'string') : [];
  const names = [EXTENSION_REL, EXTENSION_NAME];
  if (root) names.push(posix(join(root, '.pi', EXTENSION_REL)));
  const exactNames = root ? [EXTENSION_REL, posix(join(root, '.pi', EXTENSION_REL))] : [EXTENSION_REL];
  // Without the project folder an absolute pattern cannot be compared: it counts as naming the extension when it turns something off.
  const unknown = (/** @type {string} */ p) => !root && (isAbsolute(p) || p.startsWith('~'));
  let on = true;
  if (entries.some((e) => e.startsWith('!') && (unknown(e.slice(1)) || globMatches(e.slice(1), names)))) on = false;
  if (entries.some((e) => e.startsWith('+') && exactMatches(e.slice(1), exactNames))) on = true;
  if (entries.some((e) => e.startsWith('-') && (unknown(e.slice(1)) || exactMatches(e.slice(1), exactNames)))) on = false;
  return !on;
}
