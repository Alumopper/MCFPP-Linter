import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import * as prettier from 'prettier';
import plugin from '../src/prettier-plugin.mjs';
import { tokenize } from '../src/lexer.mjs';
import { lint, applyFixes } from '../src/lint.mjs';

const fixtures = new URL('./fixtures/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('manifest.json', fixtures), 'utf8'));
const executable = fileURLToPath(new URL('../bin/mcfpp-lint.mjs', import.meta.url));
const protectedKinds = new Set(['command', 'string', 'multiline-string', 'comment', 'doc-comment', 'conditional']);
const signature = source => tokenize(source).tokens.filter(token => !['whitespace', 'newline'].includes(token.kind))
  .map(({ kind, text }) => [kind, text]);
const protectedText = source => tokenize(source).tokens.filter(token => protectedKinds.has(token.kind))
  .map(({ kind, text }) => [kind, text]);
const format = (source, options = {}) => prettier.format(source, { filepath: 'integration.mcfpp', plugins: [plugin], ...options });

async function workspace(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'mcfpp-integration-'));
  t.after(async () => {
    assert.ok(path.basename(directory).startsWith('mcfpp-integration-'));
    await rm(directory, { recursive: true, force: true });
  });
  return directory;
}

function cli(directory, args) {
  const result = spawnSync(process.execPath, [executable, '--no-config', '--json', ...args], {
    cwd: directory, encoding: 'utf8', timeout: 15000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null);
  assert.equal(result.stderr, '');
  return { status: result.status, report: JSON.parse(result.stdout) };
}

test('manifest corpus agrees across scanning, linting and option-dependent Prettier output', async () => {
  assert.equal(manifest.valid.length, 4);
  assert.equal(manifest.invalid.length, 2);
  for (const entry of manifest.valid) {
    const source = await readFile(new URL(entry.file, fixtures), 'utf8');
    const scanned = tokenize(source);
    assert.equal(scanned.tokens.map(token => token.text).join(''), source, entry.file);
    assert.deepEqual(scanned.diagnostics, [], entry.file);
    assert.deepEqual(lint(source), [], entry.file);
    for (const options of [{}, { printWidth: 24 }, { printWidth: 36, useTabs: true, tabWidth: 4 }]) {
      const result = await format(source, options);
      assert.deepEqual(signature(result), signature(source), entry.file);
      assert.deepEqual(protectedText(result), protectedText(source), entry.file);
      assert.deepEqual(lint(result), [], entry.file);
      assert.equal(await format(result, options), result, entry.file);
      if (!Object.keys(options).length) {
        for (const fragment of entry.protectedFragments) assert.ok(result.includes(fragment), `${entry.file}: ${fragment}`);
      }
    }
  }
});

test('corpus plus editable style faults survives CLI fix, API fix and Prettier as one stable pipeline', async t => {
  const directory = await workspace(t);
  for (const entry of manifest.valid) {
    const source = await readFile(new URL(entry.file, fixtures), 'utf8');
    // Add a compiler-shaped declaration outside protected corpus fragments.
    const dirty = `${source}\nvar integrationMarker: int = 1  `;
    const before = lint(dirty);
    assert.deepEqual(before.map(item => item.ruleId).sort(), ['final-newline', 'no-trailing-whitespace']);
    assert.ok(before.every(item => item.fix && item.severity === 'warning'));
    const expected = applyFixes(dirty, before);
    assert.notEqual(expected, dirty);
    assert.deepEqual(signature(expected), signature(dirty));
    assert.deepEqual(protectedText(expected), protectedText(dirty));
    const filename = path.join(directory, entry.file);
    await writeFile(filename, dirty);
    const fixed = cli(directory, ['--fix', '--max-warnings=0', filename]);
    assert.equal(fixed.status, 0, entry.file);
    assert.equal(fixed.report.results[0].fixed, true);
    assert.deepEqual(fixed.report.results[0].diagnostics, []);
    assert.equal(await readFile(filename, 'utf8'), expected);
    const formatted = await format(expected);
    assert.deepEqual(signature(formatted), signature(dirty));
    assert.deepEqual(protectedText(formatted), protectedText(dirty));
    await writeFile(filename, formatted);
    const repeated = cli(directory, ['--fix', '--max-warnings=0', filename]);
    assert.equal(repeated.status, 0, entry.file);
    assert.equal(repeated.report.results[0].fixed, false);
    assert.deepEqual(repeated.report.results[0].diagnostics, []);
    assert.equal(await readFile(filename, 'utf8'), formatted);
    assert.equal(await format(applyFixes(formatted, lint(formatted))), formatted);
  }
});

test('manifest invalid fixtures retain their syntax errors through safe fixing and are rejected by the plugin', async t => {
  const directory = await workspace(t);
  for (const entry of manifest.invalid) {
    const source = await readFile(new URL(entry.file, fixtures), 'utf8');
    const diagnostics = lint(source);
    const syntax = diagnostics.filter(item => item.ruleId.startsWith('syntax/'));
    assert.deepEqual(syntax.map(item => item.ruleId).sort(), [...entry.expectedRuleIds].sort());
    assert.ok(syntax.every(item => item.severity === 'error' && item.line >= 1 && item.column >= 1));
    assert.deepEqual(tokenize(source).diagnostics, syntax);
    const fixed = applyFixes(source, diagnostics);
    assert.deepEqual(protectedText(fixed), protectedText(source));
    assert.deepEqual(lint(fixed).filter(item => item.ruleId.startsWith('syntax/')), syntax);
    await assert.rejects(format(fixed), error => error instanceof SyntaxError
      && error.diagnostics.some(item => entry.expectedRuleIds.includes(item.ruleId)));
    const filename = path.join(directory, entry.file);
    await writeFile(filename, source);
    const rejected = cli(directory, ['--fix', filename]);
    assert.equal(rejected.status, 1, entry.file);
    assert.ok(rejected.report.errorCount >= 1);
    assert.deepEqual(rejected.report.results[0].diagnostics.filter(item => item.ruleId.startsWith('syntax/')), syntax);
    assert.equal(await readFile(filename, 'utf8'), fixed);
  }
});
