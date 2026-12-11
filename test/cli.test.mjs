import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, chmod } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { writeSource } from '../src/files.mjs';

const executable = fileURLToPath(new URL('../bin/mcfpp-lint.mjs', import.meta.url));
async function workspace(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'mcfpp-lint-cli-'));
  t.after(async () => {
    // Only this exact mkdtemp directory is removed, never a computed parent.
    assert.ok(path.basename(directory).startsWith('mcfpp-lint-cli-'));
    await rm(directory, { recursive: true, force: true });
  });
  return directory;
}
function run(directory, args = [], input) {
  const result = spawnSync(process.execPath, [executable, ...args], {
    cwd: directory, input, encoding: 'utf8', timeout: 15000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null);
  return result;
}
function json(result) {
  assert.equal(result.stderr, '');
  return JSON.parse(result.stdout);
}

test('help/version work through the real bin and JSON never contains text preambles', async t => {
  const directory = await workspace(t);
  const help = run(directory, ['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage: mcfpp-lint/);
  const version = run(directory, ['--version']);
  assert.equal(version.status, 0);
  assert.match(version.stdout, /^0\.1\.0\r?\n$/);
  assert.match(json(run(directory, ['--json', '--help'])).help, /Usage/);
  assert.equal(json(run(directory, ['--json', '--version'])).version, '0.1.0');
});

test('directories select MCFPP files, default ignores, Unicode paths and duplicate inputs', async t => {
  const directory = await workspace(t);
  await mkdir(path.join(directory, '空 格'));
  await mkdir(path.join(directory, 'node_modules'));
  await mkdir(path.join(directory, '.git'));
  await writeFile(path.join(directory, '空 格', '例子.MCFPP'), 'var 名 = 1\n');
  await writeFile(path.join(directory, 'other.txt'), 'invalid {{{');
  await writeFile(path.join(directory, 'node_modules', 'skip.mcfpp'), 'invalid {{{');
  await writeFile(path.join(directory, '.git', 'skip.mcfpp'), 'invalid {{{');
  const result = run(directory, ['--no-config', '--json', '.', '空 格']);
  assert.equal(result.status, 0);
  const report = json(result);
  assert.equal(report.results.length, 1);
  assert.equal(report.results[0].filePath, path.join(directory, '空 格', '例子.MCFPP'));
  assert.deepEqual(report.results[0].diagnostics, []);
  const explicit = run(directory, ['--no-config', '--json', 'other.txt']);
  assert.equal(explicit.status, 1);
  assert.equal(json(explicit).results.length, 1);
});

test('warnings pass by default and errors or exceeded warning thresholds return 1', async t => {
  const directory = await workspace(t);
  const warning = run(directory, ['--no-config', '--stdin', '--json'], 'var x = 1');
  assert.equal(warning.status, 0);
  assert.equal(json(warning).warningCount, 1);
  const limited = run(directory, ['--no-config', '--stdin', '--format=json', '--max-warnings=0'], 'var x = 1');
  assert.equal(limited.status, 1);
  assert.equal(json(limited).maxWarningsExceeded, true);
  const error = run(directory, ['--no-config', '-', '--json'], 'func broken(\n');
  assert.equal(error.status, 1);
  assert.equal(json(error).errorCount, 1);
});

test('stdin fixes print only source in text mode and include source in JSON mode', async t => {
  const directory = await workspace(t);
  const source = 'var 名 = "😀 "  \r\n/say keep   ';
  const expected = 'var 名 = "😀 "\r\n/say keep   \r\n';
  const fixed = run(directory, ['--no-config', '--stdin', '--fix', '--stdin-filename', '空 格.mcfpp'], source);
  assert.equal(fixed.status, 0);
  assert.equal(fixed.stdout, expected);
  assert.match(fixed.stderr, /0 error\(s\), 0 warning\(s\)/);
  const machine = run(directory, ['--no-config', '--stdin', '--fix', '--json'], source);
  assert.equal(machine.status, 0);
  const report = json(machine);
  assert.equal(report.results[0].output, expected);
  assert.equal(report.results[0].fixed, true);
  assert.deepEqual(report.results[0].diagnostics, []);
});

test('file --fix writes safely and returns remaining diagnostics, preserving protected text', async t => {
  const directory = await workspace(t);
  const filename = path.join(directory, 'source.mcfpp');
  const source = 'var n = 1  \nvar s = "keep "  \n/say keep   \n#if MC >= 26.1\n  invalid {{{  \n#endif';
  await writeFile(filename, source);
  const result = run(directory, ['--no-config', '--fix', '--json', filename]);
  assert.equal(result.status, 0);
  const report = json(result);
  assert.equal(report.results[0].fixed, true);
  assert.deepEqual(report.results[0].diagnostics, []);
  assert.equal(await readFile(filename, 'utf8'), 'var n = 1\nvar s = "keep "\n/say keep   \n#if MC >= 26.1\n  invalid {{{  \n#endif\n');
  const again = run(directory, ['--no-config', '--fix', '--json', filename]);
  assert.equal(json(again).results[0].fixed, false);
});

test('automatic parent config discovery resolves ignore globs relative to the config', async t => {
  const directory = await workspace(t);
  await mkdir(path.join(directory, 'src'));
  await mkdir(path.join(directory, 'src', 'generated'));
  await writeFile(path.join(directory, 'src', 'entry.mcfpp'), 'var x = 1');
  await writeFile(path.join(directory, 'src', 'generated', 'skip.mcfpp'), 'bad {{{');
  await writeFile(path.join(directory, 'src', 'skip.generated.mcfpp'), 'bad {{{');
  await writeFile(path.join(directory, 'mcfpp-lint.config.json'), JSON.stringify({
    rules: { 'final-newline': 'off' }, ignore: ['src/generated/**', '**/*.generated.mcfpp'],
  }));
  const found = run(path.join(directory, 'src'), ['--json']);
  assert.equal(found.status, 0);
  assert.equal(json(found).results.length, 1);
  const disabled = run(path.join(directory, 'src'), ['--no-config', '--json', 'entry.mcfpp']);
  assert.equal(json(disabled).warningCount, 1);
});

test('explicit JSON config supports severity overrides and simple basename/question globs', async t => {
  const directory = await workspace(t);
  await writeFile(path.join(directory, 'a.mcfpp'), 'var x = 1');
  await writeFile(path.join(directory, 'skip1.mcfpp'), 'bad {{{');
  await writeFile(path.join(directory, 'custom.json'), JSON.stringify({
    rules: { 'final-newline': 2 }, ignore: ['skip?.mcfpp'],
  }));
  const result = run(directory, ['--config', 'custom.json', '--json', '.']);
  assert.equal(result.status, 1);
  assert.equal(json(result).errorCount, 1);
  assert.equal(json(result).results.length, 1);
});

test('usage/config failures return 2 and remain machine-readable', async t => {
  const directory = await workspace(t);
  const argumentsToReject = [
    ['--wat'], ['--format', 'xml'], ['--max-warnings', '-1'], ['--max-warnings', '1.5'],
    ['--config'], ['--stdin', 'file.mcfpp'], ['--stdin-filename', 'file.mcfpp'],
    ['--config', 'file.json', '--no-config'], ['--config', 'missing.json'],
  ];
  for (const args of argumentsToReject) {
    const result = run(directory, ['--json', ...args]);
    assert.equal(result.status, 2, JSON.stringify(args));
    assert.ok(json(result).errors.length);
  }
  for (const content of ['{bad', '[]', '{"mystery":true}', '{"rules":{"unknown":"off"}}',
    '{"ignore":null}', '{"ignore":["!generated"]}']) {
    await writeFile(path.join(directory, 'invalid.json'), content);
    const result = run(directory, ['--json', '--stdin', '--config', 'invalid.json'], '');
    assert.equal(result.status, 2, content);
    assert.equal(json(result).errors.length, 1);
  }
});

test('IO failures are explicit and do not hide successfully checked files', async t => {
  const directory = await workspace(t);
  await writeFile(path.join(directory, 'good.mcfpp'), 'var x = 1\n');
  const result = run(directory, ['--no-config', '--json', 'good.mcfpp', 'missing.mcfpp']);
  assert.equal(result.status, 2);
  const report = json(result);
  assert.equal(report.results.length, 1);
  assert.equal(report.errors.length, 1);
  assert.match(report.errors[0].message, /missing\.mcfpp/);
  await writeFile(path.join(directory, 'invalid.mcfpp'), Buffer.from([0xff, 0xfe, 0x01]));
  const invalid = run(directory, ['--no-config', '--json', 'invalid.mcfpp']);
  assert.equal(invalid.status, 2);
  assert.match(json(invalid).errors[0].message, /not valid UTF-8/);
  await mkdir(path.join(directory, 'empty'));
  const absent = run(directory, ['--no-config', '--json', 'empty']);
  assert.equal(absent.status, 2);
  assert.match(json(absent).errors[0].message, /No .mcfpp/);
});

test('double dash permits filenames beginning with a dash', async t => {
  const directory = await workspace(t);
  await writeFile(path.join(directory, '-example.mcfpp'), 'var x = 1\n');
  const result = run(directory, ['--no-config', '--json', '--', '-example.mcfpp']);
  assert.equal(result.status, 0);
  assert.equal(json(result).results.length, 1);
});

test('symlink directories report an IO error instead of silently omitting sources', async t => {
  const directory = await workspace(t);
  const target = path.join(directory, 'real');
  await mkdir(target);
  await writeFile(path.join(target, 'entry.mcfpp'), 'var x = 1\n');
  try { await symlink(target, path.join(directory, 'linked'), process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (['EPERM', 'EACCES'].includes(error.code)) { t.skip('OS does not allow creating symlinks.'); return; } throw error; }
  const result = run(directory, ['--no-config', '--json', 'linked']);
  assert.equal(result.status, 2);
  assert.match(json(result).errors[0].message, /Symbolic links/);
});

test('safe writing rejects concurrent changes and leaves the newer content intact', async t => {
  const directory = await workspace(t);
  const filename = path.join(directory, 'entry.mcfpp');
  await writeFile(filename, 'var x = 2\n');
  await assert.rejects(writeSource(filename, Buffer.from('var x = 1'), 'var x = 1\n'), /changed while linting/);
  assert.equal(await readFile(filename, 'utf8'), 'var x = 2\n');
});

test('Windows read-only source write failures return 2 and preserve the source', { skip: process.platform !== 'win32' }, async t => {
  const directory = await workspace(t);
  const filename = path.join(directory, 'readonly.mcfpp');
  await writeFile(filename, 'var x = 1  ');
  await chmod(filename, 0o444);
  try {
    const result = run(directory, ['--no-config', '--json', '--fix', filename]);
    assert.equal(result.status, 2);
    assert.match(json(result).errors[0].message, /Cannot process/);
    assert.equal(await readFile(filename, 'utf8'), 'var x = 1  ');
  } finally { await chmod(filename, 0o666); }
});
