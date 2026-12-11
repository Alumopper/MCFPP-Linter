const name = token => token && /^[\p{L}_][\p{L}\p{Nd}_]*$/u.test(token.text);
const genericTypes = new Set(['list', 'ImmutableList', 'map', 'dict', 'entity', 'NBTRef']);
const declarations = new Set(['var', 'const', 'external', 'data', 'enum']);

export function formattingContext(allTokens) {
  const tokens = allTokens.filter(t => !['whitespace', 'newline', 'comment', 'doc-comment'].includes(t.kind));
  const generic = new Set(), comparison = new Set(), namespace = new Set(), foreach = new Set();
  const angles = [];
  for (let i=0;i<tokens.length;i++) {
    const text=tokens[i].text;
    if(text==='<') angles.push(i);
    if(text==='>' && angles.length) {
      const open=angles.pop(), before=tokens[open-1], after=tokens[i+1];
      const annotation=tokens[open-2]?.text==='@';
      const declared=['func','data','as'].includes(tokens[open-2]?.text);
      const type=genericTypes.has(before?.text) || /^[A-Z]/.test(before?.text || '');
      if(name(before) && (annotation || declared || type || after?.text==='(')) {
        generic.add(tokens[open].start); generic.add(tokens[i].start);
      }
    }
  }
  const stack=[], annotationClosers = new Set();
  for(let i=0;i<tokens.length;i++) {
    const token=tokens[i], before=tokens[i-1], after=tokens[i+1];
    if(token.text===':') {
      const enclosing=stack.at(-1), opener=enclosing===undefined ? '' : tokens[enclosing].text;
      if(opener==='(' && tokens[enclosing-1]?.text==='for') foreach.add(token.start);
      else {
        let annotation=before?.text===')' || declarations.has(tokens[i-2]?.text) || annotationClosers.has(i-2);
        if(!annotation && ['(',',','<','var'].includes(tokens[i-2]?.text)) {
          for(let cursor=i-2;cursor>=0;cursor--) {
            const text=tokens[cursor].text;
            if(['func','constructor','new','data','context'].includes(text)) { annotation=true; break; }
            if(['{','}',';'].includes(text)) break;
          }
        }
        if(!annotation && name(before) && (after?.text==='*' || name(after) && (opener!=='{' || tokens[i+2]?.text==='(')))
          namespace.add(token.start);
      }
    }
    if(['<','>'].includes(token.text) && !generic.has(token.start)) {
      let condition=false;
      for(let cursor=i-1;cursor>=0;cursor--) {
        if(['{','}',';'].includes(tokens[cursor].text)) break;
        if(['if','while'].includes(tokens[cursor].text)) { condition=true; break; }
      }
      if(condition || before?.kind==='number' || after?.kind==='number') comparison.add(token.start);
    }
    if(['(','[','{','/{'].includes(token.text)) stack.push(i);
    if([')',']','}'].includes(token.text)) {
      const open=stack.pop();
      if(token.text===')' && tokens[open-2]?.text==='@' && name(tokens[open-1])) annotationClosers.add(i);
    }
  }
  return { generic, comparison, namespace, foreach };
}

export function separateEnumMembers(source, allTokens, generic) {
  const tokens = allTokens.filter(token => !['whitespace', 'newline', 'comment', 'doc-comment'].includes(token.kind));
  const stack = [];
  const commas = [];
  for (const [index, token] of tokens.entries()) {
    const text = token.text;
    if (text === '{') stack.push(tokens[index - 2]?.text === 'enum' ? 'enum' : '{');
    else if (text === '(' || text === '[' || text === '/{' || text === '<' && generic.has(token.start)) stack.push(text);
    else if (text === '}' || text === ')' || text === ']' || text === '>' && generic.has(token.start)) stack.pop();
    else if (text === ',' && stack.at(-1) === 'enum') {
      const next = tokens[index + 1];
      if (!next) continue;
      const gap = source.slice(token.end, next.start);
      const separate = next.text !== '}' && !/[\r\n]/.test(gap);
      commas.push({ start: token.start, end: token.end, separate });
    }
  }
  if (!commas.length) return source;
  const chunks = [];
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  let from = 0;
  for (const { start, end, separate } of commas) {
    chunks.push(source.slice(from, start));
    if (separate) chunks.push(newline);
    from = end;
  }
  return chunks.join('') + source.slice(from);
}
