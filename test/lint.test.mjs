import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { lint, applyFixes, RULES, validateOptions } from '../src/lint.mjs';
import { tokenize } from '../src/lexer.mjs';

test('syntax diagnostics keep UTF-16 positions and support configured severity', () => {
  const source = 'var s = "😀"\r\nvar n = (2]\r\n';
  const diagnostics = lint(source, { rules: { 'syntax/unmatched-delimiter': 'warning' } });
  assert.deepEqual(diagnostics.map(item => [item.ruleId, item.severity, item.line, item.column]), [
    ['syntax/unmatched-delimiter', 'warning', 2, 9],
    ['syntax/unmatched-delimiter', 'warning', 2, 11],
  ]);
  assert.deepEqual(lint(source, { rules: { 'syntax/unmatched-delimiter': 0 } }), []);
  assert.equal(lint('var x = 😀\n')[0].endColumn, 11);
});

test('removed public ref syntax has a migration error without interpreting protected text', () => {
  const source = 'damage(ref value, 1)\nvar text = "ref value"\n// ref value\n/say ref value\n';
  const diagnostics = lint(source);
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].ruleId, 'syntax/removed-reference-syntax');
  assert.equal(diagnostics[0].severity, 'error');
  assert.match(diagnostics[0].message, /ScoreRef.*NBTRef/);
  assert.equal(diagnostics[0].fix, undefined);
  assert.deepEqual(lint(source, { rules: { 'syntax/removed-reference-syntax': 'off' } }), []);
});

test('duplicate imports compare complete grammar declarations across whitespace and comments', () => {
  const source = 'import foo.bar:B as Bee from lib\nimport foo . bar : B as Bee from lib // repeated\nimport foo.bar:B as Other from lib\nimport foo.bar:B as Bee from other\nimport entity:*; import entity:*\nimport var external: int\n';
  const duplicates = lint(source).filter(item => item.ruleId === 'no-duplicate-imports');
  assert.deepEqual(duplicates.map(item => [item.line, item.column, item.severity]), [[2, 1, 'warning'], [5, 18, 'warning']]);
  assert.match(duplicates[0].message, /line 1/);
  assert.equal(duplicates[0].fix, undefined);
});

test('whitespace fixes preserve CRLF, positions, protected tokens and are idempotent', () => {
  const source = 'var text = "😀 "  \r\n\t /say trailing command   \r\nvar block = """inside  \r\n  keep  \r\n"""  \r\nvar n = 2  ';
  const diagnostics = lint(source);
  assert.deepEqual(diagnostics.filter(item => item.ruleId === 'no-trailing-whitespace').map(item => [item.line, item.column]), [[1, 17], [5, 4], [6, 10]]);
  assert.equal(diagnostics.find(item => item.ruleId === 'no-mixed-indentation').line, 2);
  const fixed = applyFixes(source, diagnostics);
  assert.equal(fixed, 'var text = "😀 "\r\n\t /say trailing command   \r\nvar block = """inside  \r\n  keep  \r\n"""\r\nvar n = 2\r\n');
  const protectedTokens = text => tokenize(text).tokens.filter(token => ['command', 'string', 'multiline-string'].includes(token.kind)).map(token => token.text);
  assert.deepEqual(protectedTokens(fixed), protectedTokens(source));
  assert.equal(applyFixes(fixed, lint(fixed)), fixed);
});

test('conditional blocks skip internal lint and keep cross-branch scopes valid', () => {
  const source = 'import foo:X\n#if MC >= 26.1\nfunc modern() {   \n#else\ninvalid {{{ 😀\n#endif\n /say ok  \n}\nimport foo:X\n';
  assert.deepEqual(lint(source), []);
  assert.equal(applyFixes(source, lint(source)), source);
  const malformed = lint('#if MC >= 26.1\n#else\n#else\n#endif\n');
  assert.deepEqual(malformed.map(item => [item.ruleId, item.line]), [['syntax/invalid-directive', 3]]);
});

test('EOF fixes are withheld when newline would enter unclosed protected content', () => {
  for (const source of ['var x = """raw', '#if MC >= 26.1\ninvalid {{{']) {
    const diagnostics = lint(source);
    assert.equal(diagnostics.find(item => item.ruleId === 'final-newline').fix, undefined);
    assert.equal(applyFixes(source, diagnostics), source);
  }
  assert.equal(applyFixes('/say keep  ', lint('/say keep  ')), '/say keep  \n');
  assert.deepEqual(lint(''), []);
  assert.equal(applyFixes('  ', lint('  ')), '\n');
});

test('configuration rejects unknown keys, rules and invalid severities clearly', () => {
  assert.equal(validateOptions({ rules: { 'final-newline': 2 } }).rules['final-newline'], 'error');
  assert.equal(lint('var x=1', { rules: { 'final-newline': 'off' } }).length, 0);
  assert.equal(lint('var x=1', { rules: { 'final-newline': 1 } })[0].severity, 'warning');
  assert.throws(() => lint('', { mystery: true }), /Unknown lint option 'mystery'/);
  assert.throws(() => lint('', { rules: { 'missing-rule': 'off' } }), /Unknown lint rule 'missing-rule'/);
  for (const value of ['warn', true, null, {}, [], 3, -1, 1.5]) {
    assert.throws(() => lint('', { rules: { 'final-newline': value } }), /Invalid severity/);
  }
  for (const options of [null, [], true, new Date()]) assert.throws(() => lint('', options), /options must be an object/);
  assert.throws(() => lint('', { rules: [] }), /rules must be an object/);
  assert.ok(Object.isFrozen(RULES));
  assert.ok(Object.values(RULES).every(Object.isFrozen));
});

test('applyFixes rejects overlaps, invalid ranges and edits to protected boundaries', () => {
  const fix = (start, end, text) => ({ fix: { start, end, text } });
  assert.throws(() => applyFixes('abcd', [fix(0, 3, ''), fix(2, 4, '')]), /Overlapping/);
  assert.throws(() => applyFixes('abcd', [fix(2, 2, 'x'), fix(2, 2, 'y')]), /Overlapping/);
  assert.throws(() => applyFixes('abcd', [fix(0, 99, '')]), /Invalid fix/);
  assert.throws(() => applyFixes('abcd', [fix(0.5, 1, '')]), /Invalid fix/);
  assert.throws(() => applyFixes('/say text', [fix(5, 9, 'changed')]), /protected/);
  assert.throws(() => applyFixes('/say text', [fix(9, 9, 'changed')]), /protected token boundary/);
  assert.throws(() => applyFixes('"text"', [fix(2, 2, 'changed')]), /protected/);
  assert.throws(() => applyFixes('#if MC >= 26.1\n/say keep\n#endif\n', [fix(15, 19, 'edit')]), /protected/);
  assert.throws(() => applyFixes('// keep\n', [fix(3, 7, 'edit')]), /protected/);
  assert.throws(() => applyFixes('var x=1', null), /Diagnostics must be an array/);
  assert.equal(applyFixes('abcd', [fix(0, 1, 'A'), fix(1, 2, 'B')]), 'ABcd');
});

test('all current valid corpus fixtures are clean; intentionally invalid fixtures report expected rules', async () => {
  const directory = new URL('./fixtures/', import.meta.url);
  const manifest = JSON.parse(await readFile(new URL('manifest.json', directory), 'utf8'));
  for (const entry of manifest.valid) {
    const source = await readFile(new URL(entry.file, directory), 'utf8');
    assert.deepEqual(lint(source), [], entry.file);
  }
  for (const entry of manifest.invalid) {
    const source = await readFile(new URL(entry.file, directory), 'utf8');
    const ids = new Set(lint(source).map(item => item.ruleId));
    for (const id of entry.expectedRuleIds) assert.ok(ids.has(id), `${entry.file}: ${id}`);
  }
});
