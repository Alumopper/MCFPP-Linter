import { tokenize } from './lexer.mjs';

const definitions = {
  'syntax/unterminated-string': ['error', 'Unterminated ordinary or triple-quoted string.', false],
  'syntax/unterminated-interpolation': ['error', 'Interpolation missing its closing brace.', false],
  'syntax/unmatched-delimiter': ['error', 'Unmatched code delimiter outside version-conditional files.', false],
  'syntax/invalid-escape': ['error', 'Escape unsupported by the current string grammar.', false],
  'syntax/unexpected-character': ['error', 'Character unsupported by the current lexer.', false],
  'syntax/invalid-directive': ['error', 'Invalid version directive or conditional nesting.', false],
  'syntax/removed-reference-syntax': ['error', 'Removed public ref expression; use explicit ScoreRef/NBTRef<T> values.', false],
  'no-duplicate-imports': ['warning', 'Repeated identical import, including alias and source.', false],
  'no-trailing-whitespace': ['warning', 'Trailing whitespace outside protected source tokens.', true],
  'final-newline': ['warning', 'Nonempty source should end with a newline.', true],
  'no-mixed-indentation': ['warning', 'Indentation prefix contains both spaces and tabs.', false],
};

/** Public rule metadata; syntax checks are lexical/structural, not a full parser. */
export const RULES = Object.freeze(Object.fromEntries(Object.entries(definitions).map(
  ([ruleId, [defaultSeverity, description, fixable]]) => [ruleId, Object.freeze({
    defaultSeverity, description, fixable,
  })],
)));

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

/** Validate API options and resolve every known rule to off, warning or error. */
export function validateOptions(options = {}) {
  if (!isRecord(options)) throw new TypeError('Lint options must be an object.');
  for (const key of Object.keys(options)) {
    if (key !== 'rules') throw new TypeError(`Unknown lint option '${key}'.`);
  }
  if (options.rules !== undefined && !isRecord(options.rules)) {
    throw new TypeError('Lint option rules must be an object.');
  }
  const rules = Object.fromEntries(Object.entries(RULES).map(([id, rule]) => [id, rule.defaultSeverity]));
  for (const [id, value] of Object.entries(options.rules ?? {})) {
    if (!Object.hasOwn(RULES, id)) throw new TypeError(`Unknown lint rule '${id}'.`);
    const severity = typeof value === 'number' ? ['off', 'warning', 'error'][value] : value;
    if (!['off', 'warning', 'error'].includes(severity)) {
      throw new TypeError(`Invalid severity for '${id}': expected off, warning, error, 0, 1 or 2.`);
    }
    rules[id] = severity;
  }
  return { rules };
}

function positions(source) {
  const starts = [0];
  const newline = /\r\n|\r|\n/g;
  for (let match; (match = newline.exec(source));) starts.push(newline.lastIndex);
  return offset => {
    let low = 0;
    let high = starts.length;
    while (low + 1 < high) {
      const middle = (low + high) >>> 1;
      if (starts[middle] <= offset) low = middle;
      else high = middle;
    }
    return { line: low + 1, column: offset - starts[low] + 1 };
  };
}

const protectedKinds = new Set(['command', 'string', 'multiline-string', 'conditional', 'comment', 'doc-comment']);
function protectedText(tokens) {
  return tokens.filter(token => protectedKinds.has(token.kind)).map(token => [token.kind, token.text]);
}
function sameProtectedText(before, after) {
  return JSON.stringify(protectedText(before)) === JSON.stringify(protectedText(after));
}

function importSignature(tokens) {
  let cursor = 0;
  const identifier = token => token?.kind === 'identifier' && /^[\p{L}_][\p{L}\p{Nd}_]*$/u.test(token.text);
  const segment = token => identifier(token) || token?.text === 'entity';
  if (tokens[cursor++]?.text !== 'import' || !segment(tokens[cursor++])) return null;
  while (tokens[cursor]?.text === '.') {
    cursor++;
    if (!segment(tokens[cursor++])) return null;
  }
  if (tokens[cursor++]?.text !== ':') return null;
  if (!(identifier(tokens[cursor]) || tokens[cursor]?.text === '*')) return null;
  cursor++;
  if (tokens[cursor]?.text === 'as') {
    cursor++;
    if (!identifier(tokens[cursor++])) return null;
  }
  if (tokens[cursor]?.text === 'from') {
    cursor++;
    if (!identifier(tokens[cursor++])) return null;
  }
  return cursor === tokens.length ? JSON.stringify(tokens.map(token => token.text)) : null;
}

/**
 * Lint lexical boundaries, delimiters and small source-style rules. This is not
 * the ANTLR parser, a type checker or a target-version evaluator. Conditional
 * regions are opaque; the lexer conservatively omits delimiter checking in files
 * that contain version directives. UTF-16 ranges use exclusive end positions.
 */
export function lint(source, options = {}) {
  const { rules } = validateOptions(options);
  const { tokens, diagnostics: lexical } = tokenize(source);
  const at = positions(source);
  const diagnostics = lexical.filter(item => rules[item.ruleId] !== 'off')
    .map(item => ({ ...item, severity: rules[item.ruleId] }));
  function add(ruleId, message, start, end, fix) {
    if (rules[ruleId] === 'off') return;
    const from = at(start);
    const to = at(end);
    const diagnostic = { ruleId, severity: rules[ruleId], message, ...from,
      endLine: to.line, endColumn: to.column, start, end };
    if (fix) diagnostic.fix = fix;
    diagnostics.push(diagnostic);
  }
  for (const token of tokens) {
    if (token.kind !== 'whitespace') continue;
    if (token.end === source.length || /[\r\n]/.test(source[token.end])) {
      add('no-trailing-whitespace', 'Remove trailing whitespace.', token.start, token.end,
        { start: token.start, end: token.end, text: '' });
    }
    if (token.column === 1 && token.text.includes(' ') && token.text.includes('\t')) {
      add('no-mixed-indentation', 'Indentation contains both spaces and tabs.', token.start, token.end);
    }
  }
  const imports = new Map();
  let statement = [];
  function finishStatement() {
    const signature = importSignature(statement);
    if (signature !== null) {
      const first = imports.get(signature);
      if (first) add('no-duplicate-imports', `Duplicate import; first imported on line ${first.line}.`,
        statement[0].start, statement.at(-1).end);
      else imports.set(signature, statement[0]);
    }
    statement = [];
  }
  for (const token of tokens) {
    if (token.kind === 'newline' || token.text === ';') finishStatement();
    else if (token.kind === 'conditional') {
      // A branch may introduce an import, but no version was selected here.
      finishStatement();
      imports.clear();
    } else if (!['whitespace', 'comment', 'doc-comment'].includes(token.kind)) statement.push(token);
  }
  finishStatement();
  if (source.length && !/[\r\n]$/.test(source)) {
    const text = /\r\n|\r|\n/.exec(source)?.[0] ?? '\n';
    const proposed = tokenize(source + text);
    const fix = sameProtectedText(tokens, proposed.tokens) ? { start: source.length, end: source.length, text } : undefined;
    add('final-newline', 'Add a newline at the end of the file.', source.length, source.length, fix);
  }
  return diagnostics.sort((left, right) => left.start - right.start
    || left.end - right.end || (left.ruleId < right.ruleId ? -1 : left.ruleId > right.ruleId ? 1 : 0));
}

/** Apply nonoverlapping UTF-16 fixes, rejecting invalid ranges or protected edits. */
export function applyFixes(source, diagnostics) {
  const before = tokenize(source);
  if (!Array.isArray(diagnostics)) throw new TypeError('Diagnostics must be an array.');
  const fixes = diagnostics.filter(item => item?.fix !== undefined).map(item => item.fix);
  for (const fix of fixes) {
    if (!isRecord(fix) || !Number.isInteger(fix.start) || !Number.isInteger(fix.end)
      || fix.start < 0 || fix.end < fix.start || fix.end > source.length || typeof fix.text !== 'string') {
      throw new TypeError('Invalid fix: expected UTF-16 start/end offsets and replacement text.');
    }
  }
  fixes.sort((left, right) => left.start - right.start || left.end - right.end);
  const protectedTokens = before.tokens.filter(token => protectedKinds.has(token.kind));
  let protectedCursor = 0;
  let previous;
  for (const fix of fixes) {
    if (previous && (fix.start < previous.end || fix.start === previous.start)) {
      throw new TypeError('Overlapping fixes cannot be applied together.');
    }
    while (protectedTokens[protectedCursor]?.end <= fix.start) protectedCursor++;
    const token = protectedTokens[protectedCursor];
    if (token && (fix.start < token.end && fix.end > token.start
      || fix.start === fix.end && fix.start > token.start && fix.start < token.end)) {
      throw new TypeError('Fix would modify protected command, string, conditional or comment text.');
    }
    previous = fix;
  }
  let result = '';
  let cursor = 0;
  for (const fix of fixes) {
    result += source.slice(cursor, fix.start) + fix.text;
    cursor = fix.end;
  }
  result += source.slice(cursor);
  if (!sameProtectedText(before.tokens, tokenize(result).tokens)) {
    throw new TypeError('Fix would change a protected token boundary or its text.');
  }
  return result;
}
