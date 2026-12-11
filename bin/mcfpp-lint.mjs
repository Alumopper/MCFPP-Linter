#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { lint, applyFixes } from '../src/lint.mjs';
import { loadConfig, createIgnoreMatcher } from '../src/config.mjs';
import { collectFiles, readSource, writeSource, decodeSource } from '../src/files.mjs';

const help = `Usage: mcfpp-lint [options] [files or directories...]

With no paths, recursively check .mcfpp files in the current directory.
Explicit files may have any extension. Symlinks are reported as IO errors.

  --stdin, -                 Read source from standard input; cannot mix with paths
  --stdin-filename PATH      Label for stdin diagnostics (default: <stdin>)
  --format text|json         Output format (default: text); --json is an alias
  --config PATH             Read an explicit JSON config
  --no-config               Disable automatic config discovery
  --fix                     Apply safe fixes and report remaining diagnostics
  --max-warnings N          Exit 1 when remaining warnings exceed N (default: unlimited)
  --help, -h                Show this help
  --version, -v             Show package version
  --                        Treat all remaining arguments as paths

Config: discover mcfpp-lint.config.json from cwd upwards. Keys: rules and ignore.
Ignore globs support *, ** and ? relative to the config directory; no negation.
Default ignored directories: .git, node_modules, .hg, .svn.
Exit status: 0 passes; 1 lint errors or warning limit exceeded; 2 usage/config/IO error.
Stdin --fix: text mode writes only fixed source to stdout, diagnostics to stderr.
JSON mode always writes one object; stdin --fix includes the fixed output string.
`;

function parseArguments(argv) {
  const options = { paths: [], format: 'text', maxWarnings: Infinity };
  const valued = new Map([['--format', 'format'], ['--config', 'configPath'],
    ['--stdin-filename', 'stdinFilename'], ['--max-warnings', 'maxWarnings']]);
  let positionalOnly = false;
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (positionalOnly) { options.paths.push(argument); continue; }
    if (argument === '--') { positionalOnly = true; continue; }
    const equals = argument.startsWith('--') ? argument.indexOf('=') : -1;
    const name = equals < 0 ? argument : argument.slice(0, equals);
    if (valued.has(name)) {
      const value = equals < 0 ? argv[++index] : argument.slice(equals + 1);
      if (!value || equals < 0 && value.startsWith('--')) throw new Error(`Missing value for ${name}.`);
      options[valued.get(name)] = value;
      continue;
    }
    if (equals >= 0) throw new Error(`Unknown option '${argument}'.`);
    if (name === '--stdin' || name === '-') options.stdin = true;
    else if (name === '--json') options.format = 'json';
    else if (name === '--fix') options.fix = true;
    else if (name === '--no-config') options.noConfig = true;
    else if (name === '--help' || name === '-h') options.help = true;
    else if (name === '--version' || name === '-v') options.version = true;
    else if (name.startsWith('-')) throw new Error(`Unknown option '${name}'.`);
    else options.paths.push(name);
  }
  if (!['text', 'json'].includes(options.format)) throw new Error('--format must be text or json.');
  if (options.maxWarnings !== Infinity) {
    if (!/^[0-9]+$/.test(options.maxWarnings) || !Number.isSafeInteger(Number(options.maxWarnings))) {
      throw new Error('--max-warnings must be a nonnegative safe integer.');
    }
    options.maxWarnings = Number(options.maxWarnings);
  }
  if (options.stdin && options.paths.length) throw new Error('--stdin cannot be combined with file paths.');
  if (options.stdinFilename && !options.stdin) throw new Error('--stdin-filename requires --stdin.');
  if (options.configPath && options.noConfig) throw new Error('--config and --no-config cannot be combined.');
  return options;
}

function renderText(report) {
  let output = '';
  for (const result of report.results) {
    for (const item of result.diagnostics) {
      output += `${result.filePath}:${item.line}:${item.column}: ${item.severity} ${item.message} (${item.ruleId})\n`;
    }
  }
  for (const error of report.errors) output += `Error: ${error.message}\n`;
  output += `Checked ${report.results.length} file(s): ${report.errorCount} error(s), ${report.warningCount} warning(s).\n`;
  if (report.maxWarningsExceeded) output += 'Warning count exceeds --max-warnings.\n';
  return output;
}

const argv = process.argv.slice(2);
// Even malformed argument lists requested as JSON must produce machine-readable output.
let jsonRequested = argv.includes('--json') || argv.includes('--format=json')
  || argv.some((argument, index) => argument === '--format' && argv[index + 1] === 'json');
const report = { results: [], errorCount: 0, warningCount: 0, maxWarningsExceeded: false, errors: [] };
let options;
try {
  options = parseArguments(argv);
  jsonRequested = options.format === 'json';
  if (options.help) { process.stdout.write(jsonRequested ? `${JSON.stringify({ help })}\n` : help); process.exitCode = 0; }
  else if (options.version) {
    const metadata = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    process.stdout.write(jsonRequested ? `${JSON.stringify({ version: metadata.version })}\n` : `${metadata.version}\n`);
    process.exitCode = 0;
  } else {
    const configuration = await loadConfig(options);
    // Validate ignore syntax for stdin too, so configuration errors never disappear.
    createIgnoreMatcher(configuration.ignore, configuration.baseDir);
    async function check(filePath, source, bytes) {
      let diagnostics = lint(source, configuration.options);
      let output = source;
      if (options.fix) output = applyFixes(source, diagnostics);
      const fixed = output !== source;
      if (fixed && bytes) await writeSource(filePath, bytes, output);
      if (fixed) diagnostics = lint(output, configuration.options);
      const errorCount = diagnostics.filter(item => item.severity === 'error').length;
      const warningCount = diagnostics.filter(item => item.severity === 'warning').length;
      report.results.push({ filePath, diagnostics, errorCount, warningCount, fixed,
        ...(options.stdin && options.fix ? { output } : {}) });
      report.errorCount += errorCount;
      report.warningCount += warningCount;
    }
    if (options.stdin) {
      const chunks = [];
      for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const label = options.stdinFilename ? path.resolve(options.stdinFilename) : '<stdin>';
      await check(label, decodeSource(Buffer.concat(chunks), label));
    } else {
      const selected = await collectFiles(options.paths, configuration);
      report.errors.push(...selected.errors);
      for (const filename of selected.files) {
        try {
          const { source, bytes } = await readSource(filename);
          await check(filename, source, bytes);
        } catch (error) { report.errors.push({ filePath: filename, message: `Cannot process '${filename}': ${error.message}` }); }
      }
    }
    report.maxWarningsExceeded = report.warningCount > options.maxWarnings;
    process.exitCode = report.errors.length ? 2 : report.errorCount || report.maxWarningsExceeded ? 1 : 0;
    if (jsonRequested) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    else if (options.stdin && options.fix) {
      process.stdout.write(report.results[0].output);
      process.stderr.write(renderText(report));
    } else process.stdout.write(renderText(report));
  }
} catch (error) {
  report.errors.push({ message: error.message });
  if (jsonRequested) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else process.stderr.write(`Error: ${error.message}\n`);
  process.exitCode = 2;
}
