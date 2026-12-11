import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import * as prettier from 'prettier';
import plugin from '../src/prettier-plugin.mjs';
import { tokenize } from '../src/lexer.mjs';

const base = fileURLToPath(new URL('../', import.meta.url));
const format = (source, options = {}) => prettier.format(source, { parser: 'mcfpp', plugins: [plugin], ...options });
const signature = source => tokenize(source).tokens
  .filter(token => !['whitespace', 'newline'].includes(token.kind)).map(token => [token.kind, token.text]);

async function stable(source, options = {}) {
  const result = await format(source, options);
  assert.deepEqual(signature(result), signature(source));
  assert.equal(await format(result, options), result);
  return result;
}

test('standard plugin registers mcfpp and detects .mcfpp paths through the API', async () => {
  assert.ok(plugin.languages.some(language => language.extensions.includes('.mcfpp')));
  assert.equal(plugin.parsers.mcfpp.astFormat, 'mcfpp-source');
  assert.equal(typeof plugin.printers['mcfpp-source'].print, 'function');
  const source = 'func test(){\nvar x:int=1+2\n}\n';
  const result = await prettier.format(source, { filepath: 'example.mcfpp', plugins: [plugin] });
  assert.equal(result, 'func test() {\n  var x: int = 1 + 2\n}\n');
  assert.equal(await format(result), result);
});

test('formats resource parameter annotations and the parameter type', async () => {
  const result = await stable('func effect(@Resource("effect")id:string) {}\n');
  assert.equal(result, 'func effect(@Resource("effect") id: string) {}\n');
});

test('formatting preserves original statement newlines and all semicolons', async () => {
  const source = 'func test(){\nreturn\n1; var x:int=2\n\nvar y=3\n}\n';
  const result = await stable(source);
  assert.match(result, /return\n  1; var x: int = 2\n\n  var y = 3/);
  assert.equal(tokenize(result).tokens.filter(token => token.kind === 'newline').length,
    tokenize(source).tokens.filter(token => token.kind === 'newline').length);
});

test('reference methods and callback arrows stay usable after formatting', async () => {
  const source = 'func update(){\nvar r:NBTRef<int> =nbtStorageRef<int>("demo:state","counter")\nr.tryRead{value->r.set(value-1)}\n}\n';
  const result = await stable(source);
  assert.ok(result.includes('value ->'));
  assert.ok(!result.includes('- >'));
  assert.ok(result.includes('NBTRef<int>'));
});

test('context dependencies function values and named context arguments keep their syntax', async () => {
  const source = 'context(space:PosContext,actor:EntityContext)\nfunc probe(){\nvar borrowed=space.pos\n}\nfunc main(){\nwithCurrentCtx{ctx->\ncontext(ctx){probe(space=ctx,actor=ctx)}\nvar action:context(PosContext)()->void=probe\n}\n}\n';
  const result = await stable(source);
  assert.ok(result.includes('context(space: PosContext, actor: EntityContext)'));
  assert.ok(result.includes('context(ctx)'));
  assert.ok(result.includes('probe(space = ctx, actor = ctx)'));
  assert.ok(result.includes('context(PosContext)'));
  assert.equal(tokenize('context').tokens[0].kind, 'keyword');
  assert.equal(tokenize('execute').tokens[0].kind, 'identifier');
});

test('commands, comments, interpolation and triple-quoted content retain their exact text', async () => {
  const source = 'func test(){\n// comment with trailing spaces   \n/// docs  \n/say (raw] ${f({a: 1})}   \nvar s="literal \\${notCode(}, rendered ${ f({ key: "}" }) }"\nvar poem="""first  \n  ${f("}")} untouched\nlast"""\n}\n';
  const result = await stable(source);
  for (const token of tokenize(source).tokens.filter(token => ['command', 'comment', 'doc-comment', 'string', 'multiline-string'].includes(token.kind))) {
    assert.ok(result.includes(token.text), token.text);
  }
  assert.match(result, /  \/say \(raw\]/);
});

test('generic brackets, coordinates, NBT arrays, ranges and division keep their token boundaries', async () => {
  const source = 'typealias list<int> as Numbers\nfunc f<T,N:int>(x:T){\nvar a:nbt=[B; 1b, 2b]\nvar b:nbt=[I; 1, 2]\nvar c:nbt=[L; 1l, 2l]\nvar origin:vec3=~ ~1 ^\nvar x=1..3\nvar n=8/2\nvar signed=- -2\n}\n';
  const result = await stable(source);
  for (const fragment of ['list<int>', '<T, N: int>', '[B; 1b, 2b]', '[I; 1, 2]', '[L; 1l, 2l]', '~ ~1 ^', '1..3', '8 / 2', '- -2']) assert.ok(result.includes(fragment), fragment);
});

test('ambiguous scanner-valid token triples cannot fuse through whitespace edits', async () => {
  for (const source of ['var x = 1 . 2\n', 'var x = 1 . . 3\n', 'var x = @ e\n', 'var x = - -2\n', 'var x = ! = y\n']) await stable(source);
});

test('tabWidth and useTabs control nested source and wrapped argument indentation', async () => {
  const source = 'func f(){\nif true {\nvar x=call(alpha,beta,gamma,delta)\n}\n}\n';
  const spaces = await stable(source, { tabWidth: 4, printWidth: 35 });
  assert.match(spaces, /\n {8}var x = call\(\n {12}alpha,/);
  const tabs = await stable(source, { useTabs: true, tabWidth: 4, printWidth: 35 });
  assert.match(tabs, /\n\t\tvar x = call\(\n\t\t\talpha,/);
});

test('printWidth wraps only permitted comma groups and never starts a division command', async () => {
  const source = 'func f(){\nvar x=call(alpha,beta,gamma,delta,epsilon)\nvar arr:nbt=[B; 1b, 2b, 3b, 4b]\nvar quotient=100/2/5\n}\n';
  const wide = await stable(source, { printWidth: 100 });
  const narrow = await stable(source, { printWidth: 26 });
  assert.ok(wide.includes('call(alpha, beta, gamma, delta, epsilon)'));
  assert.ok(narrow.includes('call(\n'));
  assert.ok(narrow.includes('[B;\n'));
  assert.deepEqual(tokenize(narrow).tokens.filter(token => token.kind === 'command'), []);
});

test('inline scopes and parenthesized nested calls keep stable continuation indentation', async () => {
  for (const source of ['func f() { var x = call(alpha,beta,gamma,delta) }\n',
    'var x = (call(alpha,beta,gamma,delta))\n',
    'func f() {\nvar x = outer(inner(alpha,beta,gamma),delta,epsilon)\n}\n']) {
    await stable(source, { printWidth: 20 });
  }
});

test('endOfLine supports lf, crlf, cr and auto including protected multiline content', async () => {
  const source = 'func f(){\r\nvar poem="""one\r\ntwo"""\r\n}\r\n';
  for (const [endOfLine, eol] of [['lf', '\n'], ['crlf', '\r\n'], ['cr', '\r'], ['auto', '\r\n']]) {
    const result = await format(source, { endOfLine });
    assert.equal(result.replaceAll(eol, '').includes('\n'), false);
    assert.equal(result.replaceAll(eol, '').includes('\r'), false);
    assert.ok(result.includes(`"""one${eol}two"""`));
    assert.equal(await format(result, { endOfLine }), result);
  }
});

test('conditional files remain intact even when branches share surrounding scopes', async () => {
  const source = '#if MC >= 26.1\nfunc newer() {\n#else\nfunc legacy() {\n#endif\n   /say exactly this   \n}\n';
  assert.equal(await stable(source, { tabWidth: 8, printWidth: 10 }), source);
  const inactive = '#if MC >= 26.1\nfunc selected(){}\n#else\ninvalid {{{\n#endif\n';
  assert.equal(await stable(inactive), inactive);
});

test('formats wildcard imports and removes only enum member separator commas', async () => {
  const source = 'import mcfpp.math : *\nenum Choice {\nFirst = [1, 2], // note\nSecond = f<int, int>(), Third,\n}\n';
  const expected = 'import mcfpp.math:*\nenum Choice {\n    First = [1, 2] // note\n    Second = f<int, int>()\n    Third\n}\n';
  assert.equal(await format(source, { tabWidth: 4 }), expected);
  assert.equal(await stable(expected, { tabWidth: 4 }), expected);
});

test('lexical, delimiter, interpolation and version directive errors refuse formatting', async () => {
  for (const source of ['var s="broken\n', 'func f(] {}', '/say ${f(1)', '#if MC >= 26.1\nfunc f(){}\n', 'var x = `']) {
    await assert.rejects(format(source), error => error instanceof SyntaxError && /syntax\//.test(error.message) && error.lineNumber >= 1 && error.diagnostics.length > 0);
  }
});

test('the real corpus remains lossless, protected and idempotent', async () => {
  const directory = new URL('./fixtures/', import.meta.url);
  const manifest = JSON.parse(await readFile(new URL('manifest.json', directory), 'utf8'));
  for (const entry of manifest.valid) {
    const source = await readFile(new URL(entry.file, directory), 'utf8');
    const result = await stable(source);
    for (const fragment of entry.protectedFragments) assert.ok(result.includes(fragment), `${entry.file}: ${fragment}`);
  }
  for (const entry of manifest.invalid) await assert.rejects(format(await readFile(new URL(entry.file, directory), 'utf8')));
});

test('real Prettier CLI infers .mcfpp, writes/checks files and rejects invalid stdin', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'mcfpp-prettier-'));
  const file = path.join(directory, 'example.mcfpp');
  const cli = path.join(base, 'node_modules/prettier/bin/prettier.cjs');
  const pluginPath = path.join(base, 'src/prettier-plugin.mjs');
  const run = args => spawnSync(process.execPath, [cli, '--plugin', pluginPath, ...args], { cwd: base, encoding: 'utf8' });
  try {
    await writeFile(file, 'func f(){\nvar x:int=1+2\n}\n');
    const write = run(['--write', '--tab-width', '4', file]);
    assert.equal(write.status, 0, write.stderr);
    assert.equal(await readFile(file, 'utf8'), 'func f() {\n    var x: int = 1 + 2\n}\n');
    const check = run(['--check', '--tab-width', '4', file]);
    assert.equal(check.status, 0, check.stderr);
    const invalid = spawnSync(process.execPath, [cli, '--plugin', pluginPath, '--stdin-filepath', 'broken.mcfpp'], { cwd: base, input: 'var x=(1]\n', encoding: 'utf8' });
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stderr, /syntax\/unmatched-delimiter/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
