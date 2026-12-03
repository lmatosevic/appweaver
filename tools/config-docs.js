#!/usr/bin/env node
// Writes the type and the default of the config keys in skill/references/configuration.md from the schemas of the
// config sections of the framework packages (V3-DOC-02 of PLAN-v3.md), so the reference follows the code. The
// descriptions, the prose and the order of the tables stay as written for the agents; a key without a row is
// reported, to be placed by hand. A default the schema computes (no literal) keeps the value written in its row.
//
//   node tools/config-docs.js           # rewrites the rows
//   node tools/config-docs.js --check   # exits with 1 when a row differs from its key, or a key has no row
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const rootDir = path.join(__dirname, '..');
const docPath = path.join(rootDir, 'skill', 'references', 'configuration.md');

/** The flattened name of a camelCase or dotted section path segment, i.e. `twoFactor` -> `TWO_FACTOR`. */
const upperSnake = (name) => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();

/** The type column of a schema expression: `Type.Optional(Duration())` -> `duration?`. */
function typeOf(node) {
  if (!ts.isCallExpression(node)) {
    return 'unknown';
  }
  const callee = node.expression.getText();
  const name = callee.replace(/^Type\./, '');
  if (name === 'Optional') {
    return `${typeOf(node.arguments[0])}?`;
  }
  if (name === 'Array' && node.arguments[0]) {
    const item = typeOf(node.arguments[0]);
    return item === 'unknown' || item.endsWith('?') ? 'array' : `${item}[]`;
  }
  const types = {
    Boolean: 'boolean',
    String: 'string',
    Integer: 'integer',
    Number: 'number',
    Enum: 'enum',
    Union: 'enum',
    Literal: 'enum',
    Duration: 'duration',
    Size: 'size',
    Array: 'array',
    Record: 'record',
    Object: 'object'
  };
  return types[name] ?? name.charAt(0).toLowerCase() + name.slice(1);
}

/**
 * The default column of a schema expression: the literal `default` of its options, `-` for an optional key without
 * one, or undefined when the schema computes it (an enum member, a constant, a transform).
 */
function defaultOf(node) {
  if (!ts.isCallExpression(node)) {
    return undefined;
  }
  if (node.expression.getText() === 'Type.Optional') {
    // An optional key without a literal default is described by its row (`host of APP_HOSTNAME`, `by the CPUs`)
    const inner = defaultOf(node.arguments[0]);
    return inner === null ? undefined : inner;
  }
  const options = [...node.arguments].reverse().find(ts.isObjectLiteralExpression);
  const property = options?.properties.find(
    (candidate) => ts.isPropertyAssignment(candidate) && candidate.name.getText() === 'default'
  );
  if (!property) {
    return null;
  }
  const value = property.initializer;
  if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) {
    // An empty string stands for a value the section computes, i.e. from another key
    if (value.text === '') {
      return undefined;
    }
    return `\`'${value.text}'\``;
  }
  if (ts.isNumericLiteral(value) || ts.isPrefixUnaryExpression(value)) {
    return `\`${value.getText().replace(/_/g, '')}\``;
  }
  if ([ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(value.kind)) {
    return `\`${value.getText()}\``;
  }
  if (
    (ts.isArrayLiteralExpression(value) || ts.isObjectLiteralExpression(value)) &&
    !/[A-Za-z_]\w*\.\w/.test(value.getText())
  ) {
    return `\`${value.getText().replace(/\s+/g, ' ').replace(/"/g, "'")}\``;
  }
  return undefined;
}

/** The keys of every `defineConfig` call of the package sources, by their flattened name. */
function collectKeys() {
  const keys = new Map();
  const packagesDir = path.join(rootDir, 'packages');
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!['node_modules', 'dist', 'test', 'templates', 'prisma'].includes(entry.name)) {
          walk(file);
        }
      } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
        const text = fs.readFileSync(file, 'utf8');
        if (text.includes('defineConfig(')) {
          readFile(file, text, keys);
        }
      }
    }
  };
  walk(packagesDir);
  return keys;
}

function readFile(file, text, keys) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText() === 'defineConfig' &&
      node.arguments.length >= 2 &&
      ts.isStringLiteral(node.arguments[0]) &&
      ts.isObjectLiteralExpression(node.arguments[1])
    ) {
      const prefix = node.arguments[0].text.split('.').map(upperSnake).join('_');
      for (const property of node.arguments[1].properties) {
        if (!ts.isPropertyAssignment(property)) {
          continue;
        }
        const key = `${prefix}_${property.name.getText()}`;
        const defaultValue = defaultOf(property.initializer);
        keys.set(key, {
          type: typeOf(property.initializer),
          // A required key without a default has none to show
          defaultValue: defaultValue === null ? '-' : defaultValue,
          file: path.relative(rootDir, file)
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

/** Aligns the columns of a Markdown table, keeping the style of its separator row. */
function alignTable(rows) {
  const cells = rows.map((row) =>
    row
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split(/(?<!\\)\|/)
      .map((cell) => cell.trim())
  );
  const separator = 1;
  const spaced = /^\| -/.test(rows[separator]);
  const widths = cells[0].map((_, column) =>
    Math.max(3, ...cells.map((row, index) => (index === separator ? 3 : (row[column] ?? '').length)))
  );
  return cells.map((row, index) =>
    index === separator
      ? spaced
        ? `| ${widths.map((width) => '-'.repeat(width)).join(' | ')} |`
        : `|${widths.map((width) => '-'.repeat(width + 2)).join('|')}|`
      : `| ${row.map((cell, column) => cell.padEnd(widths[column])).join(' | ')} |`
  );
}

function main() {
  const check = process.argv.includes('--check');
  const keys = collectKeys();
  const lines = fs.readFileSync(docPath, 'utf8').split('\n');
  const documented = new Set();
  const output = [];

  for (let i = 0; i < lines.length; ) {
    if (!lines[i].startsWith('|')) {
      output.push(lines[i++]);
      continue;
    }
    const table = [];
    while (i < lines.length && lines[i].startsWith('|')) {
      table.push(lines[i++]);
    }
    const header = table[0].split('|').map((cell) => cell.trim());
    const isKeyTable = header[1] === 'Property' && header[2] === 'Type' && header[3] === 'Default';
    if (!isKeyTable) {
      output.push(...table);
      continue;
    }
    const rewritten = table.map((row, index) => {
      const match = index > 1 && row.match(/^\|\s*`([A-Z0-9_]+)`\s*\|/);
      const key = match && keys.get(match[1]);
      if (!key) {
        return row;
      }
      documented.add(match[1]);
      const cells = row
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split(/(?<!\\)\|/)
        .map((cell) => cell.trim());
      const defaultValue = key.defaultValue ?? cells[2];
      return `| \`${match[1]}\` | ${key.type} | ${defaultValue} | ${cells.slice(3).join(' | ')} |`;
    });
    output.push(...alignTable(rewritten));
  }

  const content = output.join('\n');
  const missing = [...keys.keys()].filter((key) => !documented.has(key)).sort();
  const changed = content !== fs.readFileSync(docPath, 'utf8');
  if (check) {
    if (changed) {
      console.error('skill/references/configuration.md differs from the config keys, run node tools/config-docs.js');
    }
    for (const key of missing) {
      console.error(`${key} (${keys.get(key).file}) has no row in skill/references/configuration.md`);
    }
    process.exit(changed || missing.length ? 1 : 0);
  }
  fs.writeFileSync(docPath, content);
  console.log(`${documented.size} keys written${changed ? '' : ', unchanged'}`);
  for (const key of missing) {
    console.log(`${key} (${keys.get(key).file}) has no row, add one to its table`);
  }
}

main();
