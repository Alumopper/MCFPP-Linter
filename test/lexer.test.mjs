import test from 'node:test';
import assert from 'node:assert/strict';
import { tokenize } from '../src/lexer.mjs';

function lossless(source) {
  const result = tokenize(source);
  assert.equal(result.tokens.map(token => token.text).join(''), source);
  let end = 0;
  for (const token of result.tokens) {
    assert.equal(token.start, end);
    assert.ok(token.end > token.start);
    assert.equal(source.slice(token.start, token.end), token.text);
    end = token.end;
  }
  assert.equal(end, source.length);
  return result;
}

test('command blocks preserve commands, check interpolation and balance the enclosing scope', () => {
  const source = 'func main() {\n    /{\n        scoreboard players set #points demo ${points}\n        /if (points > 0) {\n            /say positive\n        }\n    }\n}';
  const result = lossless(source);
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.tokens.some(token => token.kind === 'command' && token.text.includes('${points}')));
  assert.ok(lossless(source.slice(0, -1)).diagnostics.some(d => d.ruleId === 'syntax/unmatched-delimiter'));
});

test('new declarations, Unicode names, CRLF and astral UTF-16 positions are lossless', () => {
  const source = 'typealias list<int> as Numbers\r\nconst 名: string = "😀"\r\nexternal x: int = 2\nvar 𐐀 = 3\noperator +(rhs: int) { return rhs }';
  const { tokens, diagnostics } = lossless(source);
  assert.deepEqual(diagnostics, []);
  assert.equal(tokens.find(token => token.text === '名').column, 7);
  const emojiString = tokens.find(token => token.text === '"😀"');
  assert.equal(emojiString.end - emojiString.start, 4);
  const astralName = tokens.find(token => token.text === '𐐀');
  assert.deepEqual([astralName.line, astralName.column], [4, 5]);
  assert.deepEqual(tokens.filter(token => ['var', 'const', 'external', 'typealias', 'operator'].includes(token.text)).map(token => token.kind), Array(5).fill('keyword'));
});

test('abstract data and external are keywords while retired declaration words are identifiers', () => {
  const { tokens, diagnostics } = lossless('abstract data Contract {}\nexternal value = 1\nvar dynamic = 2\nvar interface = 3');
  assert.deepEqual(diagnostics, []);
  for (const word of ['abstract', 'data', 'external']) {
    assert.equal(tokens.find(token => token.text === word).kind, 'keyword');
  }
  for (const word of ['dynamic', 'interface']) {
    assert.equal(tokens.find(token => token.text === word).kind, 'identifier');
  }
});

test('public reference types and synchronous callback arrows retain lexical boundaries', () => {
  const source = 'var score: ScoreRef = scoreRef("counter", "hp")\nvar data: NBTRef<int>\nvar view: NBTView<Schema>\nscore.tryRead { value -> score.set(value) }\n';
  const { tokens, diagnostics } = lossless(source);
  assert.deepEqual(diagnostics, []);
  for (const type of ['ScoreRef', 'NBTRef', 'NBTView']) assert.equal(tokens.find(token => token.text === type).kind, 'keyword');
  assert.equal(tokens.find(token => token.text === '->').kind, 'operator');
});

test('escaped identifiers preserve punctuation, whitespace and raw commands', () => {
  const name = '`a.b:  //"[]`';
  const source = [
    'var `data`: int',
    'var ' + name + ': int',
    '#if MC >= 26.3',
    'var selected = 1',
    '#endif',
    '/say `raw` ${view.' + name + '}',
  ].join('\n');
  const { tokens, diagnostics } = lossless(source);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(tokens.filter(token => token.kind === 'identifier').map(token => token.text), ['`data`', name]);
  assert.equal(tokens.find(token => token.kind === 'conditional').text, '#if MC >= 26.3\nvar selected = 1\n#endif');
  assert.equal(tokens.find(token => token.kind === 'command').text, '/say `raw` ${view.' + name + '}');
});

test('empty or unfinished escaped identifiers recover without consuming the next line', () => {
  const { tokens, diagnostics } = lossless('var ``\nvar `unfinished\r\nvar after');
  assert.deepEqual(diagnostics.map(diagnostic => [diagnostic.ruleId, diagnostic.line, diagnostic.column]), [
    ['syntax/invalid-escaped-identifier', 1, 5],
    ['syntax/invalid-escaped-identifier', 2, 5],
  ]);
  assert.equal(tokens.find(token => token.text === 'after').line, 3);
});

test('line-start commands are opaque, while division and /= remain operators', () => {
  const source = 'func test() {\n\t/say (raw] ${8 / 2} // raw text\n  var x = 12 / 3\n  x /= 2\n  /= 2\n}\n// comment\n/// docs\n';
  const { tokens, diagnostics } = lossless(source);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(tokens.filter(token => token.kind === 'command').map(token => token.text), ['/say (raw] ${8 / 2} // raw text']);
  assert.deepEqual(tokens.filter(token => token.kind === 'operator' && token.text.includes('/')).map(token => token.text), ['/', '/=', '/=']);
  assert.equal(tokens.find(token => token.kind === 'comment').text, '// comment');
  assert.equal(tokens.find(token => token.kind === 'doc-comment').text, '/// docs');
});

test('triple strings support nested interpolation and nested strings without exposing text', () => {
  const source = 'var x = """raw [ }\n${{key: "}"}.key} ${"""inner ${f(1)}"""}\nend"""\n';
  const { tokens, diagnostics } = lossless(source);
  assert.deepEqual(diagnostics, []);
  const strings = tokens.filter(token => token.kind === 'multiline-string');
  assert.equal(strings.length, 1);
  assert.equal(strings[0].text, source.slice(8, -1));
  assert.equal(tokens.at(-1).line, 3);
  assert.equal(tokens.at(-1).column, 7);
});

test('double quotes interpolate and accept escaped markers while single quotes stay literal', () => {
  const source = 'var a = "x ${call({key: "}"})} \\${literal(}"\nvar b = \'${literal(} it\\\'s\\\\ok\'\n';
  const { tokens, diagnostics } = lossless(source);
  assert.deepEqual(diagnostics, []);
  assert.equal(tokens.filter(token => token.kind === 'string').length, 2);
  assert.equal(tokenize('"${unclosed(}"').diagnostics[0].ruleId, 'syntax/unmatched-delimiter');
  const invalid = tokenize('"bad\\n"').diagnostics;
  assert.equal(invalid.length, 1);
  assert.equal(invalid[0].ruleId, 'syntax/invalid-escape');
  assert.deepEqual([invalid[0].line, invalid[0].column, invalid[0].endColumn], [1, 5, 7]);
});

test('unterminated quoted strings recover on a newline and preserve locations', () => {
  const source = 'var s = "broken\r\nvar n = (2]\n';
  const { tokens, diagnostics } = lossless(source);
  assert.equal(tokens.find(token => token.text === 'n').line, 2);
  assert.deepEqual(diagnostics.map(item => [item.ruleId, item.line, item.column]), [
    ['syntax/unterminated-string', 1, 9],
    ['syntax/unmatched-delimiter', 2, 9],
    ['syntax/unmatched-delimiter', 2, 11],
  ]);
});

test('delimiter errors are diagnosed in interpolations, with template text ignored', () => {
  const { diagnostics } = lossless('/say ([ raw ${f(1]} tail\n');
  assert.deepEqual(diagnostics.map(item => [item.ruleId, item.column]), [
    ['syntax/unmatched-delimiter', 16],
    ['syntax/unmatched-delimiter', 18],
  ]);
  const missing = lossless('var s = """${f(1)');
  assert.deepEqual(missing.diagnostics.map(item => item.ruleId), [
    'syntax/unterminated-string', 'syntax/unterminated-interpolation',
  ]);
});

test('numeric boundaries, coordinate prefixes, selector and multi-character operators', () => {
  const source = 'var n = [1..3, 0xFF, 1.25e-2f, 3L, ~1.5, ^, ~-2]\n@e[tag="x"]\na::b => c ... d <= e ~= f';
  const { tokens, diagnostics } = lossless(source);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(tokens.filter(token => token.kind === 'number').map(token => token.text), ['1', '3', '0xFF', '1.25e-2f', '3L', '~1.5', '^', '~', '2']);
  for (const text of ['..', '::', '=>', '...', '<=', '~=']) assert.ok(tokens.some(token => token.text === text && token.kind === 'operator'));
  assert.equal(tokens.find(token => token.text === '@e').kind, 'identifier');
});

test('arbitrary inputs and bare CR remain lossless and unknown astral errors span two units', () => {
  assert.deepEqual(tokenize(''), { tokens: [], diagnostics: [] });
  const { tokens, diagnostics } = lossless('var x = 😀\r#tag\n');
  assert.deepEqual([diagnostics[0].column, diagnostics[0].endColumn], [9, 11]);
  assert.deepEqual([tokens.find(token => token.text === '#').line, tokens.find(token => token.text === '#').column], [2, 1]);
  assert.throws(() => tokenize(null), TypeError);
});

test('escaped quotes, adjacent quote runs, EOF commands and nested interpolation failures', () => {
  const source = 'var a = "quote: \\" and slash: \\\\"\nvar b = """one " two "" three""""\n  /say ${"""nested ${call({a: 1})}"""}';
  const { tokens, diagnostics } = lossless(source);
  assert.deepEqual(diagnostics, []);
  assert.ok(tokens.find(token => token.kind === 'multiline-string').text.endsWith('""""'));
  assert.equal(tokens.at(-1).kind, 'command');
  assert.deepEqual(lossless('([)]').diagnostics.map(item => item.column), [2, 4]);
  const dangling = lossless('"abc\\\n/say still a command\n');
  assert.equal(dangling.diagnostics[0].ruleId, 'syntax/unterminated-string');
  assert.equal(dangling.tokens.find(token => token.kind === 'command').line, 2);
});

test('NBT suffixes and relative coordinates respect distinct grammar boundaries', () => {
  const { tokens, diagnostics } = lossless('1e2b ~1L ^1e2 ~1.5e2f 2.5L -1 - -2');
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(tokens.filter(token => token.kind !== 'whitespace').map(token => token.text), [
    '1e2', 'b', '~1', 'L', '^1', 'e2', '~1.5e2f', '2.5', 'L', '-', '1', '-', '-', '2',
  ]);
});

test('version branches opening a shared scope remain opaque without false delimiter errors', () => {
  const source = '#if MC >= 26.1\nfunc newer() {\n#else\nfunc legacy() {\n#endif\n  /say ok\n}\n';
  const { tokens, diagnostics } = lossless(source);
  assert.deepEqual(diagnostics, []);
  assert.equal(tokens[0].kind, 'conditional');
  assert.equal(tokens[0].text, source.slice(0, source.indexOf('\n  /say')));
  assert.equal(tokens.find(token => token.kind === 'command').line, 6);
  assert.deepEqual(lossless('func shared() {\n#if MC >= 26.1\n}\n#else\n}\n#endif\n').diagnostics, []);
});

test('nested inactive invalid source is preserved while unconditional lexical errors are reported', () => {
  const source = 'var before = 1\r\n#if MC >= 26.1\r\n#if MC < 26.3\r\ninvalid {{{ 😀\r\n#else\r\n/say ok\r\n#endif\r\n#else\r\ninvalid ]]]\r\n#endif\r\nvar after = 😀\r\n';
  const { tokens, diagnostics } = lossless(source);
  assert.equal(tokens.filter(token => token.kind === 'conditional').length, 1);
  assert.deepEqual(diagnostics.map(item => [item.ruleId, item.line, item.column]), [
    ['syntax/unexpected-character', 11, 13],
  ]);
  assert.equal(tokens.find(token => token.text === 'after').line, 11);
});

test('version directives follow compiler string/comment/command state even in inactive branches', () => {
  const source = 'var text = """\n#if MC >= 26.1\n"""\n// #endif\n/say #else\n#if MC < 26.1\nvar skipped = """\n#if MC >= 26.3\n"""\n#else\nfunc retained(){}\n#endif\n';
  const { tokens, diagnostics } = lossless(source);
  assert.deepEqual(diagnostics, []);
  assert.equal(tokens.filter(token => token.kind === 'conditional').length, 1);
  assert.equal(tokens.find(token => token.kind === 'conditional').line, 6);
  assert.deepEqual(tokenize('var text = """\n#if MC >= 26.1\n"""\n(').diagnostics.map(item => item.ruleId), ['syntax/unmatched-delimiter']);
});

test('unbalanced and malformed version directives have precise diagnostic lines', () => {
  const examples = [
    ['#endif\n', [1]],
    ['#else\n', [1]],
    ['#elif MC >= 26.1\n', [1]],
    ['#if MC >= 26.1\n#else\n#else\n#endif\n', [3]],
    ['#if MC >= 26.1\n#else\n#elif MC < 26.2\n#endif\n', [3]],
    ['#if MC >= 26.1\n#if MC < 26.3\ninvalid {{{\n', [2]],
    ['#if MCVERSION >= 26.1\n#endif\n', [1]],
    ['#if MC >= 21.6\n#endif\n', [1]],
    ['#if MC >= 26.1\n#else MC >= 26.2\n#endif extra\n', [2, 3]],
  ];
  for (const [source, lines] of examples) {
    const { diagnostics } = lossless(source);
    assert.deepEqual(diagnostics.map(item => item.ruleId), lines.map(() => 'syntax/invalid-directive'));
    assert.deepEqual(diagnostics.map(item => item.line), lines);
  }
});
