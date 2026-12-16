// @ts-check
// Whether a project's opencode config turns Intent Verification Kit's plugin off. opencode 2
// reads `opencode.json(c)` and then `.opencode/opencode.json(c)`, and processes each file's
// `plugins` entries in order: `-<id>` turns a plugin off, `*` stands for every plugin,
// `<prefix>.*` for a prefix of the id, and a later entry turns it on again.

/** The project's config files, in the order opencode applies them. */
export const CONFIG_FILES = ['opencode.json', 'opencode.jsonc', '.opencode/opencode.json', '.opencode/opencode.jsonc'];

/**
 * A config file opencode reads, in any folder of the project: it reads `opencode.json(c)` in
 * every folder from the session's folder up, and in each `.opencode/` folder on the way.
 * @param {string} path
 */
export const isConfigPath = (path) => /(?:^|\/)(?:\.opencode\/)?opencode\.jsonc?$/i.test(path.replace(/\\/g, '/'));

/** A file opencode may load as a plugin: anything under a `plugin/` or `plugins/` folder of a `.opencode/` folder. @param {string} path */
export const isPluginPath = (path) => /(?:^|\/)\.opencode\/plugins?\//i.test(path.replace(/\\/g, '/'));

/**
 * JSON with comments and trailing commas, as opencode's config allows; undefined when the
 * text does not parse.
 * @param {string} text
 * @returns {unknown}
 */
export function parseJsonc(text) {
  let out = '';
  let i = 0;
  const source = text.startsWith('﻿') ? text.slice(1) : text;
  while (i < source.length) {
    const c = source[i];
    if (c === '"') {
      let j = i + 1;
      while (j < source.length && source[j] !== '"') j += source[j] === '\\' ? 2 : 1;
      out += source.slice(i, j + 1);
      i = j + 1;
    } else if (c === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') i++;
    } else if (c === '/' && source[i + 1] === '*') {
      const close = source.indexOf('*/', i + 2);
      if (close === -1) return undefined;
      i = close + 2;
    } else {
      out += c;
      i++;
    }
  }
  try {
    return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
  } catch {
    return undefined;
  }
}

/** @param {string} pattern @param {string} id */
function matches(pattern, id) {
  if (pattern === '*' || pattern === id) return true;
  // `<prefix>.*` (and, a little wider than opencode, `<prefix>*`) covers ids that start with the prefix.
  const prefix = pattern.endsWith('.*') ? pattern.slice(0, -2) : pattern.endsWith('*') ? pattern.slice(0, -1) : null;
  return prefix !== null && id.startsWith(prefix);
}

/**
 * Whether what this config text does to the plugin cannot be told. opencode puts an
 * environment value into the text before it parses it, wherever it stands, so it can add a
 * `plugins` key; a file's text stands in the string it replaces, which decides in a
 * `plugins` entry or a top-level key. An object entry only adds a plugin, but one naming the
 * plugin or its folder can load a second copy of it; a `policies` statement about plugins
 * can deny it. Each counts as turning the plugin off, as does text that does not parse.
 * @param {string} text @param {string} id
 */
function cannotTell(text, id) {
  if (text.includes('{env:')) return true;
  const config = parseJsonc(text);
  if (typeof config !== 'object' || config === null || Array.isArray(config)) return true;
  const record = /** @type {Record<string, unknown>} */ (config);
  if (Object.keys(record).some((key) => key.includes('{file:'))) return true;
  const plugins = record.plugins;
  if (plugins !== undefined) {
    if (!Array.isArray(plugins)) return true;
    for (const entry of plugins) {
      if (typeof entry === 'string') {
        if (entry.includes('{file:')) return true;
        continue;
      }
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return true;
      const named = JSON.stringify(entry).toLowerCase();
      if (named.includes(id) || named.includes('.opencode') || named.includes('ivk.js')) return true;
    }
  }
  if (record.policies !== undefined && /plugin|[*?]/i.test(JSON.stringify(record.policies))) return true;
  return false;
}

/**
 * The `plugins` entries of config texts applied in order: whether they leave the plugin off.
 * @param {string[]} chain @param {string} id
 */
function chainOff(chain, id) {
  let off = false;
  for (const text of chain) {
    const plugins = /** @type {Record<string, unknown>} */ (parseJsonc(text)).plugins;
    if (!Array.isArray(plugins)) continue;
    for (const entry of plugins) {
      if (typeof entry !== 'string') continue;
      if (entry.startsWith('-')) {
        if (matches(entry.slice(1), id)) off = true;
      } else if (matches(entry, id)) off = false;
    }
  }
  return off;
}

/**
 * Whether these config texts (project path to text, null or absent when there is no file)
 * leave the plugin with this id off. The project's own files are applied in opencode's
 * order. A config in a subfolder applies to a session started there, so one that turns the
 * plugin off on its own counts. A file whose effect cannot be told counts as turning it off.
 * @param {Record<string, string | null | undefined>} texts @param {string} id
 */
export function turnedOff(texts, id) {
  for (const [file, text] of Object.entries(texts)) {
    if (text == null || !isConfigPath(file)) continue;
    if (cannotTell(text, id)) return true;
    if (!CONFIG_FILES.includes(file) && chainOff([text], id)) return true;
  }
  const root = CONFIG_FILES.map((file) => texts[file]).filter((text) => text != null);
  return chainOff(/** @type {string[]} */ (root), id);
}
