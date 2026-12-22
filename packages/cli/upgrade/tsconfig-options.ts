import fs from 'node:fs';
import path from 'node:path';
import type * as TypeScript from 'typescript';

/** A `tsconfig*.json` of a project with options TypeScript 6 no longer takes as earlier versions did. */
export type OutdatedTsconfig = {
  /** The name of the file */
  file: string;
  /** Whether it sets the deprecated `baseUrl`, which fails the compilation */
  baseUrl: boolean;
  /** Whether it sets no `types`, which TypeScript 6 reads as none instead of every installed `@types` package */
  types: boolean;
};

type TextEdit = { start: number; end: number; text: string };

/** The `types` including every installed `@types` package, the default before TypeScript 6. */
const ALL_TYPES = '"types": ["*"]';

/**
 * Lists the `tsconfig*.json` files of a project written for a TypeScript older than 6, i.e. by an earlier
 * `create-appweaver`, when the project is on TypeScript 6.
 *
 * @param {string} projectDir - The root directory of the project.
 * @return {Promise<OutdatedTsconfig[]>} The outdated files, none on another version of TypeScript.
 */
export async function findOutdatedTsconfigs(
  projectDir: string
): Promise<OutdatedTsconfig[]> {
  const ts = await loadTypeScript6();
  if (!ts) {
    return [];
  }
  return tsconfigFiles(projectDir)
    .map((file) => {
      const { baseUrl, types } = readOptions(ts, path.join(projectDir, file));
      return { file, baseUrl: !!baseUrl, types };
    })
    .filter(({ baseUrl, types }) => baseUrl || types);
}

/**
 * Updates the outdated `tsconfig*.json` files of a project for TypeScript 6, keeping their comments and formatting:
 * `baseUrl` is removed, with the `paths` made relative to the file, and a missing `types` includes every installed
 * `@types` package, as before.
 *
 * @param {string} projectDir - The root directory of the project.
 * @return {Promise<string[]>} The names of the updated files.
 */
export async function updateOutdatedTsconfigs(
  projectDir: string
): Promise<string[]> {
  const ts = await loadTypeScript6();
  const outdated = await findOutdatedTsconfigs(projectDir);
  if (!ts) {
    return [];
  }
  for (const { file } of outdated) {
    updateTsconfig(ts, path.join(projectDir, file));
  }
  return outdated.map(({ file }) => file);
}

/**
 * Prints how to update the `tsconfig*.json` files failing a compilation, since the `weaver upgrade` moving a project
 * to TypeScript 6 is the one of the release it leaves, which does not update them.
 *
 * @param {string} projectDir - The root directory of the project.
 */
export async function printTsconfigHint(projectDir: string): Promise<void> {
  const files = (await findOutdatedTsconfigs(projectDir)).map(
    ({ file }) => file
  );
  if (files.length > 0) {
    console.error(
      `\n${files.join(', ')} is written for a TypeScript older than 6: run \`weaver upgrade\` to update it.`
    );
  }
}

/** The TypeScript of the project when it is version 6: an earlier one needs no update, a later one has no such API. */
async function loadTypeScript6(): Promise<typeof TypeScript | undefined> {
  const ts = await import('typescript');
  return ts.versionMajorMinor.startsWith('6.') ? ts : undefined;
}

function tsconfigFiles(projectDir: string): string[] {
  return fs
    .readdirSync(projectDir)
    .filter((file) => /^tsconfig(\..+)?\.json$/.test(file))
    .sort();
}

function readOptions(ts: typeof TypeScript, file: string) {
  const source = ts.parseJsonText(file, fs.readFileSync(file, 'utf8'));
  const root = source.statements[0]?.expression;
  const value = property(ts, root, 'compilerOptions')?.initializer;
  const options =
    value && ts.isObjectLiteralExpression(value) ? value : undefined;
  const baseUrl = property(ts, options, 'baseUrl');
  return {
    source,
    options,
    baseUrl:
      baseUrl && ts.isStringLiteral(baseUrl.initializer) ? baseUrl : undefined,
    paths: property(ts, options, 'paths')?.initializer,
    // A config extending another one may inherit them
    types:
      !!options &&
      !property(ts, options, 'types') &&
      !property(ts, root, 'extends')
  };
}

function updateTsconfig(ts: typeof TypeScript, file: string): void {
  const { source, options, baseUrl, paths, types } = readOptions(ts, file);
  const edits: TextEdit[] = [];

  if (baseUrl) {
    const start = baseUrl.getStart(source);
    edits.push(
      types
        ? { start, end: baseUrl.end, text: ALL_TYPES }
        : removeProperty(source.text, start, baseUrl.end)
    );
    const base = (baseUrl.initializer as TypeScript.StringLiteral).text;
    for (const target of pathTargets(ts, paths)) {
      const text = JSON.stringify(relativePath(base, target.text));
      edits.push({ start: target.getStart(source), end: target.end, text });
    }
  } else if (types && options) {
    const start = options.getStart(source) + 1;
    const indent = /^\s*/.exec(source.text.slice(start))![0];
    const empty = source.text[start + indent.length] === '}';
    const text = `${indent}${ALL_TYPES}${empty ? '' : ','}`;
    edits.push({ start, end: start, text });
  }

  // From the last one, so an edit does not move the ones left
  const updated = edits
    .sort((a, b) => b.start - a.start)
    .reduce(
      (text, edit) =>
        text.slice(0, edit.start) + edit.text + text.slice(edit.end),
      source.text
    );
  fs.writeFileSync(file, updated);
}

/** Removes a property with the comma and the line break after it, or the comma before it when it is the last one. */
function removeProperty(text: string, start: number, end: number): TextEdit {
  const after = /^\s*,[^\S\n]*(\r?\n)?[^\S\n]*/.exec(text.slice(end));
  if (after) {
    return { start, end: end + after[0].length, text: '' };
  }
  const before = /,?\s*$/.exec(text.slice(0, start))!;
  return { start: before.index, end, text: '' };
}

function property(
  ts: typeof TypeScript,
  node: TypeScript.Node | undefined,
  name: string
): TypeScript.PropertyAssignment | undefined {
  if (!node || !ts.isObjectLiteralExpression(node)) {
    return undefined;
  }
  return node.properties
    .filter(ts.isPropertyAssignment)
    .find(({ name: key }) => ts.isStringLiteral(key) && key.text === name);
}

function pathTargets(
  ts: typeof TypeScript,
  paths: TypeScript.Node | undefined
): TypeScript.StringLiteral[] {
  if (!paths || !ts.isObjectLiteralExpression(paths)) {
    return [];
  }
  return paths.properties
    .filter(ts.isPropertyAssignment)
    .map(({ initializer }) => initializer)
    .filter(ts.isArrayLiteralExpression)
    .flatMap(({ elements }) => elements.filter(ts.isStringLiteral));
}

/** A path relative to `baseUrl` as one relative to the config file. */
function relativePath(baseUrl: string, target: string): string {
  if (path.posix.isAbsolute(target)) {
    return target;
  }
  const joined = path.posix.join(baseUrl, target);
  return /^(\.\.?)?\//.test(joined) ? joined : `./${joined}`;
}
