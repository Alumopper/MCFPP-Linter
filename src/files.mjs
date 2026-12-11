import { lstat, readdir, readFile, open, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createIgnoreMatcher } from './config.mjs';

/** Visit directories deterministically; report failures instead of silently skipping sources. */
export async function collectFiles(inputs, { cwd = process.cwd(), ignore = [], baseDir = cwd } = {}) {
  const ignored = createIgnoreMatcher(ignore, baseDir);
  const files = new Map();
  const errors = [];
  const visited = new Set();
  async function visit(filename, explicit = false) {
    if (ignored(filename)) return;
    let information;
    try { information = await lstat(filename); }
    catch (error) { errors.push({ filePath: filename, message: `Cannot inspect '${filename}': ${error.message}` }); return; }
    if (ignored(filename, information.isDirectory())) return;
    if (information.isSymbolicLink()) {
      errors.push({ filePath: filename, message: `Symbolic links are not supported: '${filename}'.` });
      return;
    }
    const key = process.platform === 'win32' ? filename.toLowerCase() : filename;
    if (information.isDirectory()) {
      if (visited.has(key)) return;
      visited.add(key);
      let entries;
      try { entries = await readdir(filename); }
      catch (error) { errors.push({ filePath: filename, message: `Cannot read directory '${filename}': ${error.message}` }); return; }
      for (const entry of entries.sort()) await visit(path.join(filename, entry));
    } else if (information.isFile()) {
      if (explicit || path.extname(filename).toLowerCase() === '.mcfpp') files.set(key, filename);
    } else errors.push({ filePath: filename, message: `Not a regular source file: '${filename}'.` });
  }
  for (const input of inputs.length ? inputs : ['.']) await visit(path.resolve(cwd, input), true);
  const selected = [...files.values()].sort();
  if (!selected.length && !errors.length) errors.push({ message: 'No .mcfpp source files found after applying ignores.' });
  return { files: selected, errors };
}

export function decodeSource(bytes, label) {
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new Error(`Source is not valid UTF-8: '${label}'.`); }
}

export async function readSource(filename) {
  const bytes = await readFile(filename);
  return { bytes, source: decodeSource(bytes, filename) };
}

/** Replace one unchanged regular file atomically, preserving its permission bits. */
export async function writeSource(filename, originalBytes, source) {
  const information = await lstat(filename);
  if (!information.isFile() || information.isSymbolicLink()) throw new Error(`Source is no longer a regular file: '${filename}'.`);
  if (!(await readFile(filename)).equals(originalBytes)) throw new Error(`Source changed while linting: '${filename}'.`);
  const temporary = path.join(path.dirname(filename), `.mcfpp-lint-${randomUUID()}.tmp`);
  const handle = await open(temporary, 'wx', information.mode);
  try {
    try { await handle.writeFile(source, { encoding: 'utf8' }); }
    finally { await handle.close(); }
    // Recheck immediately before replacement so a concurrent edit is not overwritten.
    if (!(await readFile(filename)).equals(originalBytes)) throw new Error(`Source changed while linting: '${filename}'.`);
    await rename(temporary, filename);
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}
