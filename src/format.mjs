import { doc } from 'prettier';
import { tokenize } from './lexer.mjs';
import { formattingContext, separateEnumMembers } from './format-context.mjs';

// Docs, groups and literal lines follow Prettier's public builder contract:
// https://github.com/prettier/prettier/blob/main/commands.md
const { group, indent, line, softline, literalline, join } = doc.builders;
const trivia = new Set(['whitespace', 'newline']);
const opaque = new Set(['string', 'multiline-string', 'command', 'comment', 'doc-comment', 'conditional']);
const pairs = new Map([['(', ')'], ['[', ']'], ['{', '}']]);
const closing = new Set(pairs.values());
const tight = new Set(['.', '?.', '::', '..', '...', '@', '#', '?']);
const unaryContext = new Set(['(', '[', '{', ',', ':', ';', 'return']);

/** A concrete token tree: this parser validates scanner errors, not full MCFPP syntax. */
export function parseMCFPP(source) {
  const { tokens, diagnostics } = tokenize(source);
  if (diagnostics.length) {
    const first = diagnostics[0];
    const error = new SyntaxError(`[${first.ruleId}] ${first.message} (${first.line}:${first.column})`);
    // Keep locations on the error without triggering Prettier's colorized code
    // frame path, whose styleText array call fails on Node 20.12 with Prettier 3.9.
    error.lineNumber = first.line;
    error.columnNumber = first.column;
    error.diagnostics = diagnostics;
    throw error;
  }
  return { type: 'MCFPPSource', source, tokens, start: 0, end: source.length };
}

function literal(text) {
  // Literal lines preserve whitespace and avoid indenting template/command content.
  return join(literalline, text.split(/\r\n|\r|\n/));
}

function withIndent(contents, depth) {
  for (let index = 0; index < depth; index++) contents = indent(contents);
  return contents;
}

function isUnary(tokens, index) {
  const token = tokens[index];
  if (!['-', '+', '!'].includes(token?.text)) return false;
  const previous = tokens[index - 1];
  return !previous || unaryContext.has(previous.text) || previous.kind === 'operator';
}

function gapFor(tokens, index, source, context) {
  const previous = tokens[index - 1];
  const current = tokens[index];
  const before = previous.text;
  const after = current.text;
  const original = source.slice(previous.end, current.start);

  // Angle brackets can mean comparisons, generic types, or read-only arguments.
  // Relative coordinate components and number suffix boundaries stay as written.
  if (previous.kind === 'number' && current.kind === 'number'
    || /^[~^]/.test(before) && ['-', '+'].includes(after)) return original;
  if (current.kind === 'comment' || current.kind === 'doc-comment') return ' ';
  let gap;
  const previousAngle = ['<', '>'].includes(before), currentAngle = ['<', '>'].includes(after);
  if ((previousAngle && !context.generic.has(previous.start) && !context.comparison.has(previous.start)) ||
      (currentAngle && !context.generic.has(current.start) && !context.comparison.has(current.start))) return original;
  if (after === '!!') gap = '';
  else if (before === '?:' || after === '?:') gap = ' ';
  else if (after === ':') gap = context.foreach.has(current.start) ? ' ' : '';
  else if (before === ':') gap = context.namespace.has(previous.start) ? '' : ' ';
  else if (currentAngle && context.generic.has(current.start)) gap = '';
  else if (before === '<' && context.generic.has(previous.start)) gap = '';
  else if (before === '>' && context.generic.has(previous.start) && ['(', '.', '>', ',', ')', ':', ']'].includes(after)) gap = '';
  else if ([',', ';', ')', ']'].includes(after)) gap = '';
  else if (tight.has(before) || tight.has(after)) gap = '';
  else if (isUnary(tokens, index - 1)) gap = '';
  else if (previous.kind === 'operator' || current.kind === 'operator') gap = ' ';
  else if (before === '(' || before === '[') gap = '';
  else if (after === '(') gap = ['if', 'while', 'for', 'execute', 'store'].includes(before) ? ' ' : '';
  else if (after === '[') gap = '';
  else if ((before === '{' || before === '/{') && after === '}') gap = '';
  else gap = ' ';

  // Changing whitespace must never fuse numbers, selectors or adjacent operators.
  // Prefixing an identifier keeps division slashes out of command mode.
  if (gap !== original && !opaque.has(previous.kind) && !opaque.has(current.kind)) {
    const result = tokenize(`x ${before}${gap}${after}`).tokens.filter(token => !trivia.has(token.kind)).slice(1);
    if (result.length !== 2 || result[0].kind !== previous.kind || result[0].text !== before
      || result[1].kind !== current.kind || result[1].text !== after) return original;
  }
  return gap;
}

function rowDoc(tokens, source, context) {
  let gaps = tokens.map((token, index) => index ? gapFor(tokens, index, source, context) : '');
  const candidate = tokens.map((token, index) => gaps[index] + token.text).join('');
  const scanned = tokenize(candidate).tokens.filter(token => !trivia.has(token.kind));
  // Check the complete row too: e.g. removing both gaps in `1 . 2` fuses a
  // number even though neither pair of adjacent tokens fuses on its own.
  if (scanned.length !== tokens.length || scanned.some((token, index) => token.kind !== tokens[index].kind || token.text !== tokens[index].text)) {
    gaps = tokens.map((token, index) => index ? source.slice(tokens[index - 1].end, token.start) : '');
  }
  const matches = new Map();
  const stack = [];
  for (let index = 0; index < tokens.length; index++) {
    const text = tokens[index].text;
    if (pairs.has(text)) stack.push(index);
    else if (closing.has(text) && pairs.get(tokens[stack.at(-1)]?.text) === text) {
      matches.set(stack.pop(), index);
    }
  }

  function sequence(start, end, breakCommas = false, allowWrap = true) {
    const parts = [];
    for (let index = start; index < end; index++) {
      const token = tokens[index];
      if (index > start) parts.push(breakCommas && tokens[index - 1].text === ',' ? line : gaps[index]);
      const close = matches.get(index);
      if (token.text === '{') {
        // Inline scopes and NBT compounds keep their source line structure.
        // Breaking inside an inline scope would require moving its closing brace.
        if (close !== undefined && close < end) {
          parts.push('{', close > index + 1 ? gaps[index + 1] : '',
            sequence(index + 1, close, false, false), close > index + 1 ? gaps[close] : '', '}');
          index = close;
          continue;
        }
        parts.push('{');
        if (index + 1 < end) parts.push(gaps[index + 1], sequence(index + 1, end, false, false));
        break;
      }
      if (close !== undefined && close < end && ['(', '['].includes(token.text)) {
        // Only wrap complete parenthesis/list groups with commas. Existing source
        // newlines remain fixed; no separators or expression breaks are invented.
        let hasComma = false;
        for (let cursor = index + 1; cursor < close; cursor++) {
          if (tokens[cursor].text === ',') hasComma = true;
          if (matches.has(cursor)) cursor = matches.get(cursor);
        }
        const typedArray = token.text === '[' && ['B', 'I', 'L'].includes(tokens[index + 1]?.text)
          && tokens[index + 2]?.text === ';';
        const contentStart = index + (typedArray ? 3 : 1);
        if (allowWrap && hasComma && !tokens.slice(index, close + 1).some(item => opaque.has(item.kind) && /\r|\n/.test(item.text))) {
          const opener = typedArray ? `[${tokens[index + 1].text};` : token.text;
          parts.push(group([opener, indent([typedArray ? line : softline,
            sequence(contentStart, close, true)]), softline, tokens[close].text]));
        } else {
          parts.push(token.text, sequence(index + 1, close, false, false), tokens[close].text);
        }
        index = close;
      } else parts.push(opaque.has(token.kind) ? literal(token.text) : token.text);
    }
    return parts;
  }
  return sequence(0, tokens.length);
}

/** Produce a real Prettier Doc, preserving all original statement newlines. */
export function printMCFPP(ast, options) {
  if (!ast.tokens.length) return '';
  if (ast.tokens.some(token => token.kind === 'conditional')) {
    // Branches may share scopes with surrounding code. Preserve the entire file
    // rather than infer indentation from mutually exclusive brace sequences.
    return [literal(ast.source), /\r?\n$/.test(ast.source) ? '' : literalline];
  }
  const rows = [[]];
  let context = formattingContext(ast.tokens);
  const normalized = separateEnumMembers(ast.source, ast.tokens, context.generic);
  if (normalized !== ast.source) {
    ast = parseMCFPP(normalized);
    context = formattingContext(ast.tokens);
  }
  for (const token of ast.tokens) {
    if (token.kind === 'newline') rows.push([]);
    else if (token.kind !== 'whitespace') rows.at(-1).push(token);
  }
  while (rows.length && !rows.at(-1).length) rows.pop();
  if (!rows.length) return '';
  const scope = [];
  const docs = [];
  const unit = options.useTabs ? '\t' : ' '.repeat(options.tabWidth);
  for (const [index, row] of rows.entries()) {
    let depth = scope.length;
    for (const token of row) {
      if (!closing.has(token.text)) break;
      depth = Math.max(0, depth - 1);
    }
    if (index) docs.push(literalline);
    if (row.length) docs.push(unit.repeat(depth), withIndent(rowDoc(row, ast.source, context), depth));
    for (const token of row) {
      if (pairs.has(token.text) || token.text === '/{') scope.push(token.text);
      else if (closing.has(token.text)) scope.pop();
    }
  }
  return [docs, literalline];
}
