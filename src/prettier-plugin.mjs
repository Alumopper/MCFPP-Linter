import { parseMCFPP, printMCFPP } from './format.mjs';

// Prettier 3's language/parser/printer contract:
// https://prettier.io/docs/plugins#developing-plugins
export const languages = [{
  name: 'MCFPP',
  parsers: ['mcfpp'],
  extensions: ['.mcfpp'],
  vscodeLanguageIds: ['mcfpp'],
}];

export const parsers = {
  mcfpp: {
    parse: parseMCFPP,
    astFormat: 'mcfpp-source',
    locStart: node => node.start,
    locEnd: node => node.end,
  },
};

export const printers = {
  'mcfpp-source': {
    print: (path, options) => printMCFPP(path.node, options),
    getVisitorKeys: () => [],
  },
};

export default { languages, parsers, printers };
