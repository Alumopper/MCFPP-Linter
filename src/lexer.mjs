// A lossless scanner grounded in src/main/antlr/mcfppLexer.g4. It checks lexical
// boundaries and (), [] and {} balance; it does not implement the parser grammar.
const keywords = new Set(`this super if else while for do try store as from context
break continue return static extends native concrete final public protected private
override abstract impl const external import inline object data func enum
operator typealias out in constructor new global var get set namespace vec int entity
bool byte short long float double selector string text nbt any void list ImmutableList
map dict Type ByteArray IntArray LongArray ScoreRef NBTRef NBTView true false null`.split(/\s+/));
const operators = ['...', '++', '--', '&&', '||', '+=', '-=', '*=', '/=', '%=',
  '=>', '->', '..', '::', '?.', '?:', '!!', '<=', '>=', '!=', '==', '~='];
const opening = new Map([['(', ')'], ['[', ']'], ['{', '}']]);
const closing = new Set(opening.values());
const letter = /[\p{L}_]/u;
const identifierPart = /[\p{L}\p{Nd}_]/u;
const numeric = /(?:0x[0-9a-fA-F]+[bBsSlL]?|[0-9]+[bBsSlL]|[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?[fFdD]?)/y;
// RelativeValue permits IntConstant or FloatConstant, not every NBT suffix.
const relativeNumeric = /(?:0x[0-9a-fA-F]+|[0-9]+\.[0-9]+(?:[eE][+-]?[0-9]+)?[fF]?|[0-9]+[fF]?)/y;

function escapedIdentifierEnd(source, start) {
  let end = start + 1;
  while (end < source.length && !"`\r\n\0".includes(source[end])) end++;
  return end;
}

/**
 * Preserve every UTF-16 code unit in contiguous, nonempty tokens. Strings and
 * commands are opaque tokens, including interpolation; interpolation is scanned
 * recursively for diagnostics in commands and double-quoted strings.
 * VersionPreprocessor runs before ANTLR. Without a target Minecraft version,
 * entire #if ... #endif regions are opaque `conditional` tokens. Only directive
 * syntax/nesting is checked there. In files containing such directives, delimiter
 * checking is disabled everywhere: a selected branch can open or close a scope
 * in otherwise unconditional code. Lexical checks outside the regions continue.
 * This deliberately does not select branches or validate their MCFPP semantics.
 * @param {string} source
 * @returns {{tokens: Array<{kind:string,text:string,start:number,end:number,line:number,column:number}>, diagnostics:Array<object>}}
 */
export function tokenize(source) {
  if (typeof source !== 'string') throw new TypeError('source must be a string');
  const tokens = [];
  const diagnostics = [];
  const lineStarts = [0];
  for (let offset = 0; offset < source.length; offset++) {
    if (source[offset] === '\r') {
      if (source[offset + 1] === '\n') offset++;
      lineStarts.push(offset + 1);
    } else if (source[offset] === '\n') lineStarts.push(offset + 1);
  }
  function position(offset) {
    let low = 0;
    let high = lineStarts.length;
    while (low + 1 < high) {
      const middle = (low + high) >>> 1;
      if (lineStarts[middle] <= offset) low = middle;
      else high = middle;
    }
    return { line: low + 1, column: offset - lineStarts[low] + 1 };
  }
  function report(ruleId, message, start, end = Math.min(start + 1, source.length)) {
    const from = position(start);
    const to = position(end);
    diagnostics.push({ ruleId, severity: 'error', message, ...from,
      endLine: to.line, endColumn: to.column, start, end });
  }
  // Match VersionPreprocessor's line-based SourceState, including in inactive
  // branches. Its quote tracking intentionally precedes ANTLR string handling.
  const conditionalRegions = [];
  const branches = [];
  let outerStart;
  let state = 'code';
  let hasDirectives = false;
  function invalidDirective(message, start, end) {
    report('syntax/invalid-directive', message, start, end);
  }
  function validateCondition(argument, start, end) {
    const match = /^MC[ \t]+(?:==|!=|<=|>=|<|>)[ \t]+([0-9]+(?:\.[0-9]+)+)$/.exec(argument);
    if (!match) {
      invalidDirective("Expected condition like '#if MC >= 26.1'.", start, end);
      return;
    }
    const parts = match[1].split('.').map(Number);
    if (parts.some(part => part > 2147483647) || (parts[0] !== 1 && parts[0] < 26)) {
      invalidDirective('Use a full Minecraft version such as 1.21.6 or 26.1.', start, end);
    }
  }
  for (let offset = 0; offset < source.length;) {
    const nextNewline = source.indexOf('\n', offset);
    const lineEnd = nextNewline < 0 ? source.length : nextNewline;
    const text = source.slice(offset, lineEnd);
    const contentEnd = lineEnd > offset && source[lineEnd - 1] === '\r' ? lineEnd - 1 : lineEnd;
    const match = state === 'code' && /^[ \t]*#(if|elif|else|endif)(?=[ \t\r]|$)(.*)\r?$/.exec(text);
    if (match) {
      hasDirectives = true;
      const name = match[1];
      const argument = match[2].trim();
      const branch = branches.at(-1);
      if (name === 'if') {
        validateCondition(argument, offset, contentEnd);
        if (!branches.length) outerStart = offset;
        branches.push({ start: offset, end: contentEnd, hasElse: false });
      } else if (name === 'elif') {
        if (!branch) invalidDirective('#elif without #if.', offset, contentEnd);
        else if (branch.hasElse) invalidDirective('#elif after #else.', offset, contentEnd);
        validateCondition(argument, offset, contentEnd);
      } else if (name === 'else') {
        if (argument) invalidDirective('#else takes no condition.', offset, contentEnd);
        if (!branch) invalidDirective('#else without #if.', offset, contentEnd);
        else if (branch.hasElse) invalidDirective('Duplicate #else.', offset, contentEnd);
        if (branch) branch.hasElse = true;
      } else {
        if (argument) invalidDirective('#endif takes no condition.', offset, contentEnd);
        if (!branch) invalidDirective('#endif without #if.', offset, contentEnd);
        else {
          branches.pop();
          if (!branches.length) conditionalRegions.push({ start: outerStart, end: contentEnd });
        }
      }
      if (name !== 'if' && !branch) conditionalRegions.push({ start: offset, end: contentEnd });
    } else if (!(state === 'code' && text.trimStart().startsWith('/'))) {
      for (let cursor = 0; cursor < text.length; cursor++) {
        if (state === 'code') {
          if (text.startsWith('"""', cursor)) { state = 'multiline'; cursor += 2; }
          else if (text.startsWith('//', cursor)) break;
          else if (text[cursor] === '`') {
            const end = escapedIdentifierEnd(text, cursor);
            cursor = text[end] === '`' ? end : end - 1;
          }
          else if (text[cursor] === '"') state = 'double';
          else if (text[cursor] === "'") state = 'single';
        } else if (state === 'single' && text[cursor] === "'") state = 'code';
        else if (state === 'double' && text[cursor] === '"') state = 'code';
        else if (state === 'multiline' && text.startsWith('"""', cursor)) {
          state = 'code'; cursor += 2;
        }
      }
    }
    offset = lineEnd + 1;
  }
  if (branches.length) {
    const branch = branches.at(-1);
    invalidDirective('Missing #endif.', branch.start, branch.end);
    conditionalRegions.push({ start: outerStart, end: source.length });
  }
  const regionsByStart = new Map(conditionalRegions.map(region => [region.start, region]));
  let index = 0;
  function emit(kind, start, visible) {
    if (visible) tokens.push({ kind, text: source.slice(start, index), start,
      end: index, ...position(start) });
  }
  function isNewline(char) { return char === '\r' || char === '\n'; }
  function isIndent(char) { return char === ' ' || char === '\t' || char === '\f'; }
  function atLineStart() {
    const { line } = position(index);
    for (let offset = lineStarts[line - 1]; offset < index; offset++) {
      if (!isIndent(source[offset])) return false;
    }
    return true;
  }
  function unclosed(entry) {
    if (!hasDirectives) report('syntax/unmatched-delimiter', `Unclosed '${entry.char}'; expected '${opening.get(entry.char)}'.`, entry.start);
  }
  function quoted() {
    const start = index;
    const quote = source[index++];
    while (index < source.length && !isNewline(source[index])) {
      if (source[index] === quote) { index++; return; }
      if (quote === '"' && source.startsWith('${', index)) {
        interpolation();
        continue;
      }
      if (source[index] === '\\') {
        const escapeStart = index++;
        if (source[index] === quote || source[index] === '\\') index++;
        else if (quote === '"' && source.startsWith('${', index)) index += 2;
        else if (index < source.length && !isNewline(source[index])) {
          index += source.codePointAt(index) > 0xffff ? 2 : 1;
          report('syntax/invalid-escape', `Unsupported escape in a ${quote === '"' ? 'double' : 'single'}-quoted string.`, escapeStart, index);
        }
      } else index += source.codePointAt(index) > 0xffff ? 2 : 1;
    }
    report('syntax/unterminated-string', 'Unterminated quoted string.', start, index);
  }
  function interpolation() {
    const start = index;
    index += 2;
    if (!code(false, true)) {
      report('syntax/unterminated-interpolation', "Unterminated interpolation; expected '}'.", start, Math.min(start + 2, source.length));
    }
  }
  function multiline() {
    const start = index;
    index += 3;
    while (index < source.length) {
      if (source.startsWith('"""', index)) {
        // ANTLR's closing token consumes the entire run of three or more quotes.
        while (source[index] === '"') index++;
        return;
      }
      if (source.startsWith('${', index)) interpolation();
      else index++;
    }
    report('syntax/unterminated-string', 'Unterminated triple-quoted string.', start, Math.min(start + 3, source.length));
  }
  function command() {
    while (index < source.length && !isNewline(source[index])) {
      if (source.startsWith('${', index)) interpolation();
      else index++;
    }
  }
  function code(visible, inInterpolation = false) {
    const stack = [];
    while (index < source.length) {
      const start = index;
      const char = source[index];
      const conditional = regionsByStart.get(index);
      if (conditional) {
        index = conditional.end;
        emit('conditional', start, visible);
        continue;
      }
      // The interpolation's own brace belongs to its surrounding opaque token.
      if (inInterpolation && char === '}' && !stack.some(entry => entry.char === '{')) {
        for (const entry of stack) unclosed(entry);
        index++;
        return true;
      }
      if (isNewline(char)) {
        index += char === '\r' && source[index + 1] === '\n' ? 2 : 1;
        emit('newline', start, visible);
      } else if (isIndent(char)) {
        while (isIndent(source[index])) index++;
        emit('whitespace', start, visible);
      } else if (source.startsWith('/{', index) && atLineStart()) {
        index += 2;
        stack.push({ char: '{', start: start + 1, commandBlock: true });
        emit('command', start, visible);
      } else if (stack.at(-1)?.commandBlock && atLineStart() && char !== '}') {
        if (char === '/') {
          index++;
          emit('operator', start, visible);
        } else {
          command();
          emit('command', start, visible);
        }
      } else if (source.startsWith('//', index)) {
        const kind = source.startsWith('///', index) ? 'doc-comment' : 'comment';
        while (index < source.length && !isNewline(source[index])) index++;
        emit(kind, start, visible);
      } else if (source.startsWith('"""', index)) {
        multiline();
        emit('multiline-string', start, visible);
      } else if (char === '"' || char === "'") {
        quoted();
        emit('string', start, visible);
      } else if (char === '`') {
        index = escapedIdentifierEnd(source, start);
        const closed = source[index] === '`';
        const nonempty = index > start + 1;
        if (closed) index++;
        if (!closed || !nonempty) {
          report('syntax/invalid-escaped-identifier', 'Expected a nonempty identifier enclosed in backticks on one line.', start, index);
        }
        emit(closed && nonempty ? 'identifier' : 'unknown', start, visible);
      } else if (char === '/' && source[index + 1] !== '=' && atLineStart()) {
        index++;
        command();
        emit('command', start, visible);
      } else if (letter.test(String.fromCodePoint(source.codePointAt(index)))) {
        do { index += source.codePointAt(index) > 0xffff ? 2 : 1; }
        while (index < source.length && identifierPart.test(String.fromCodePoint(source.codePointAt(index))));
        const text = source.slice(start, index);
        if (text === 'ref') report('syntax/removed-reference-syntax',
          "'ref expression' has been removed. Create a ScoreRef or NBTRef<T> from an explicit Minecraft address and pass it as an ordinary value.", start, index);
        emit(keywords.has(text) || /^vec[0-9]+$/.test(text) ? 'keyword' : 'identifier', start, visible);
      } else if (char === '@' && /[arpse]/.test(source[index + 1] ?? '')) {
        index += 2;
        emit('identifier', start, visible);
      } else {
        const operator = operators.find(value => source.startsWith(value, index));
        if (operator) {
          index += operator.length;
          emit('operator', start, visible);
        } else if (/[0-9~^]/.test(char)) {
          const isRelative = char === '~' || char === '^';
          if (isRelative) index++;
          const pattern = isRelative ? relativeNumeric : numeric;
          pattern.lastIndex = index;
          const match = pattern.exec(source);
          if (match) index = pattern.lastIndex;
          emit('number', start, visible);
        } else if (opening.has(char) || closing.has(char)) {
          index++;
          if (opening.has(char)) stack.push({ char, start });
          else {
            const expectedIndex = stack.findLastIndex(entry => opening.get(entry.char) === char);
            if (expectedIndex < 0) {
              if (!hasDirectives) report('syntax/unmatched-delimiter', `Unexpected '${char}'.`, start);
            }
            else {
              for (const entry of stack.splice(expectedIndex + 1)) unclosed(entry);
              stack.pop();
            }
          }
          emit('punctuation', start, visible);
        } else if ('.:,;#@?'.includes(char)) {
          index++;
          emit('punctuation', start, visible);
        } else if ('*%/+-!=>&|<'.includes(char)) {
          index++;
          emit('operator', start, visible);
        } else {
          index += source.codePointAt(index) > 0xffff ? 2 : 1;
          report('syntax/unexpected-character', `Unexpected character '${source.slice(start, index)}'.`, start, index);
          emit('unknown', start, visible);
        }
      }
    }
    for (const entry of stack) unclosed(entry);
    return !inInterpolation;
  }
  code(true);
  diagnostics.sort((left, right) => left.start - right.start || left.end - right.end);
  return { tokens, diagnostics };
}
