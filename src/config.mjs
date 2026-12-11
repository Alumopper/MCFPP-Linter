import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { validateOptions } from './lint.mjs';

export const CONFIG_NAME = 'mcfpp-lint.config.json';

/** Load one JSON config, discovered from cwd upwards unless disabled. */
export async function loadConfig({ cwd = process.cwd(), configPath, noConfig = false } = {}) {
  if (configPath && noConfig) throw new TypeError('--config and --no-config cannot be combined.');
  let filename = configPath ? path.resolve(cwd, configPath) : null;
  if (!filename && !noConfig) {
    let directory = path.resolve(cwd);
    while (true) {
      const candidate = path.join(directory, CONFIG_NAME);
      try {
        await stat(candidate);
        filename = candidate;
        break;
      } catch (error) {
        if (error.code !== 'ENOENT') throw new Error(`Cannot inspect config '${candidate}': ${error.message}`);
      }
      const parent = path.dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
  }
  let data = {};
  if (filename) {
    try {
      data = JSON.parse((await readFile(filename, 'utf8')).replace(/^\uFEFF/, ''));
    } catch (error) {
      throw new Error(`Cannot load config '${filename}': ${error.message}`);
    }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new TypeError('Config must be a JSON object.');
  for (const key of Object.keys(data)) {
    if (!['rules', 'ignore'].includes(key)) throw new TypeError(`Unknown config key '${key}'.`);
  }
  const options = validateOptions(data.rules === undefined ? {} : { rules: data.rules });
  const ignore = data.ignore === undefined ? [] : data.ignore;
  if (!Array.isArray(ignore) || ignore.some(pattern => typeof pattern !== 'string' || !pattern.trim())) {
    throw new TypeError('Config ignore must be an array of nonempty glob strings.');
  }
  return { options, ignore, configPath: filename, baseDir: filename ? path.dirname(filename) : path.resolve(cwd) };
}

/** Simple portable ignore globs: *, ** and ?. Plain names match path components. */
export function createIgnoreMatcher(patterns = [], baseDir = process.cwd()) {
  const expressions = patterns.map(original => {
    const pattern = original.replaceAll('\\', '/');
    if (/[[\]{}!]/.test(pattern) || path.isAbsolute(pattern) || /^[A-Za-z]:/.test(pattern)
      || pattern.split('/').includes('..')) {
      throw new TypeError(`Unsupported ignore pattern '${original}': use relative globs with *, ** or ?.`);
    }
    const trimmed = pattern.replace(/^\.\//, '').replace(/\/$/, '');
    if (!trimmed) throw new TypeError(`Invalid ignore pattern '${original}'.`);
    let expression = '';
    for (let index = 0; index < trimmed.length; index++) {
      const char = trimmed[index];
      if (char === '*' && trimmed[index + 1] === '*') {
        index++;
        if (trimmed[index + 1] === '/') { index++; expression += '(?:.*/)?'; }
        else expression += '.*';
      } else if (char === '*') expression += '[^/]*';
      else if (char === '?') expression += '[^/]';
      else expression += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp(trimmed.includes('/') ? `^${expression}(?:/.*)?$` : `(?:^|/)${expression}(?:/|$)`);
  });
  const defaults = new Set(['.git', 'node_modules', '.hg', '.svn']);
  return (filename, isDirectory = false) => {
    const relative = path.relative(baseDir, filename).split(path.sep).join('/');
    if (relative.split('/').some(component => defaults.has(component))) return true;
    return expressions.some(expression => expression.test(relative) || isDirectory && expression.test(`${relative}/`));
  };
}
