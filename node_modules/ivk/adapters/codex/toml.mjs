// @ts-check
// Whether a Codex `config.toml` turns hooks off. Codex reads `[features] hooks = false`
// (`codex_hooks` is its deprecated alias); TOML also writes the same key as
// `features.hooks = false` at the top, or `features = { hooks = false }`. A line reader of
// tables and keys is enough for that, and needs no parser dependency. It reads leniently
// towards "off": a text it misreads as turning hooks off makes `hooks status` say
// "disabled" and the rules guard the setting; never the other way round.

const KEYS = ['hooks', 'codex_hooks'];

/** A key or table name without its quotes and spaces: `"features" . hooks` is `features.hooks`. @param {string} name */
const bare = (name) =>
  name
    .split('.')
    .map((part) => part.trim().replace(/^(["'])(.*)\1$/, '$2'))
    .join('.');

/** A line without its comment (a `#` outside quotes). @param {string} line */
function uncommented(line) {
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '#') return line.slice(0, i);
  }
  return line;
}

/**
 * True when the text turns Codex's hooks off.
 * @param {string | null | undefined} text
 */
export function hooksOff(text) {
  if (text == null) return false;
  let table = '';
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    const line = uncommented(raw).trim();
    if (line === '') continue;
    const header = /^\[\s*([^\][]+?)\s*\]$/.exec(line);
    if (header) {
      table = bare(header[1]);
      continue;
    }
    if (/^\[\[/.test(line)) {
      table = '';
      continue;
    }
    const pair = /^([^=]+?)\s*=\s*(.+)$/.exec(line);
    if (!pair) continue;
    const key = [table, bare(pair[1])].filter((part) => part !== '').join('.');
    const value = pair[2].trim();
    if (KEYS.some((name) => key === `features.${name}`) && value === 'false') return true;
    // features = { hooks = false, ... }
    if (key === 'features' && value.startsWith('{')) {
      for (const inner of value.replace(/^\{|\}$/g, '').split(',')) {
        const m = /^\s*([^=]+?)\s*=\s*(\S+)\s*$/.exec(inner);
        if (m && KEYS.includes(bare(m[1])) && m[2] === 'false') return true;
      }
    }
  }
  return false;
}
