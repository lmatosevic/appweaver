import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { readTsconfigLayout, type TsconfigLayout } from './tsconfig-util';

/** How the imports of the compiled files are resolved. */
export interface ResolvePathAliasesParams {
  /** Whether a relative import gets the file it stands for, `./user.js` or `./user/index.js`, as ES modules need. */
  fullPaths?: boolean;
}

interface PathAlias {
  prefix: string;
  suffix: string;
  wildcard: boolean;
  targets: string[];
}

// An import, export, require or dynamic import of a compiled file, with the module it names
const IMPORT =
  /\b(?:(?:import|require)\s*\(\s*(?:\/\*.*\*\/\s*)?["']([^"'\r\n]+)["']\s*\)|(?:(?:import|from)\s*|module\s+)["']([^"'\r\n]+)["'])/g;

// The files the compiler emits, the declarations included
const COMPILED_FILE = /\.(?:[cm]?js|jsx|d\.[cm]?tsx?)$/;

// What a module without an extension may be in the output
const OUTPUT_EXTENSIONS = [
  'js',
  'json',
  'jsx',
  'cjs',
  'mjs',
  'd.ts',
  'd.tsx',
  'd.cts',
  'd.mts'
];

const OPENED_FILES = 100;

/**
 * Replaces the path aliases in the compiled files of a project with the relative paths Node can load: the aliases of
 * the `paths` of its TypeScript config file, and the imports from its `baseUrl`. An import whose file is not in the
 * output, a package for example, is left as it is.
 *
 * @param {string} configFile - The TypeScript config file path (tsconfig.json) the project was compiled with.
 * @param {ResolvePathAliasesParams} [params={}] - How the imports are resolved.
 * @return {Promise<number>} The number of files changed.
 * @throws {Error} When the config file cannot be read or sets no `outDir`.
 */
export async function resolvePathAliases(
  configFile: string,
  params: ResolvePathAliasesParams = {}
): Promise<number> {
  const layout = readTsconfigLayout(configFile);
  if (!layout.outDir) {
    throw new Error(`compilerOptions.outDir is not set in ${configFile}`);
  }

  let changed = 0;
  for (const outDir of new Set([layout.outDir, layout.declarationDir])) {
    if (outDir) {
      changed += await resolveOutputAliases(layout, outDir, params);
    }
  }
  return changed;
}

async function resolveOutputAliases(
  layout: TsconfigLayout,
  outDir: string,
  params: ResolvePathAliasesParams
): Promise<number> {
  const resolver = new ImportResolver(layout, outDir);
  const files = findCompiledFiles(outDir);
  let changed = 0;

  for (let start = 0; start < files.length; start += OPENED_FILES) {
    await Promise.all(
      files.slice(start, start + OPENED_FILES).map(async (file) => {
        const code = await fsp.readFile(file, 'utf8');
        const resolved = resolver.resolveCode(code, file, params.fullPaths);
        if (resolved !== code) {
          await fsp.writeFile(file, resolved, 'utf8');
          changed++;
        }
      })
    );
  }
  return changed;
}

function findCompiledFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) {
    return [];
  }

  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') {
        files.push(...findCompiledFiles(entryPath));
      }
    } else if (entry.isFile() && COMPILED_FILE.test(entry.name)) {
      files.push(entryPath);
    }
  }
  return files;
}

/** Resolves the imports of the files of one output directory. */
class ImportResolver {
  private readonly aliases: PathAlias[];
  private readonly existing = new Map<string, boolean>();

  constructor(
    private readonly layout: TsconfigLayout,
    private readonly outDir: string
  ) {
    this.aliases = Object.entries(layout.paths).map(([pattern, targets]) => {
      const star = pattern.indexOf('*');
      return {
        prefix: star === -1 ? pattern : pattern.slice(0, star),
        suffix: star === -1 ? '' : pattern.slice(star + 1),
        wildcard: star !== -1,
        targets
      };
    });
  }

  resolveCode(code: string, file: string, fullPaths?: boolean): string {
    const fileDir = path.dirname(file);
    return code.replace(
      IMPORT,
      (statement: string, called?: string, named?: string) => {
        const module = (called ?? named) as string;
        let resolved = this.resolveModule(module, fileDir);
        if (fullPaths) {
          resolved = this.resolveFullPath(resolved, fileDir);
        }
        if (resolved === module) {
          return statement;
        }

        // The module is the last text of its statement, after a comment that may name it too
        const start = statement.lastIndexOf(module);
        return (
          statement.slice(0, start) +
          resolved +
          statement.slice(start + module.length)
        );
      }
    );
  }

  /** @internal */
  private resolveModule(module: string, fileDir: string): string {
    const alias = this.findAlias(module);
    if (alias) {
      const matched = alias.wildcard
        ? module.slice(alias.prefix.length, module.length - alias.suffix.length)
        : '';
      for (const target of alias.targets) {
        const resolved = this.resolveTarget(target, matched, fileDir);
        if (resolved) {
          return resolved;
        }
      }
    }

    // An import from the base directory, which the compiler looks up before the packages
    const { baseUrl } = this.layout;
    if (baseUrl && !module.startsWith('.')) {
      const baseDir = this.locate(baseUrl, path.join(baseUrl, module));
      if (baseDir) {
        return this.relativeModule(fileDir, baseDir, module);
      }
    }
    return module;
  }

  /**
   * The alias of a module as the compiler picks it: the one naming it exactly, or else the pattern with the longest
   * prefix.
   *
   * @internal
   */
  private findAlias(module: string): PathAlias | undefined {
    let found: PathAlias | undefined;
    for (const alias of this.aliases) {
      if (!alias.wildcard) {
        if (alias.prefix === module) {
          return alias;
        }
      } else if (
        module.length >= alias.prefix.length + alias.suffix.length &&
        module.startsWith(alias.prefix) &&
        module.endsWith(alias.suffix) &&
        (!found || alias.prefix.length > found.prefix.length)
      ) {
        found = alias;
      }
    }
    return found;
  }

  /**
   * The relative path of the module a target of an alias stands for, when its file is found.
   *
   * @internal
   */
  private resolveTarget(
    target: string,
    matched: string,
    fileDir: string
  ): string | undefined {
    const star = target.indexOf('*');
    let fixed = toOutputExtension(star === -1 ? target : target.slice(0, star));
    let rest =
      star === -1 ? '' : matched + toOutputExtension(target.slice(star + 1));

    // `./lib/user-*` stands for files of `./lib`, not for a directory `./lib/user-`
    if (star !== -1 && fixed !== '' && !/[\\/]$/.test(fixed)) {
      const nameStart = Math.max(fixed.lastIndexOf('/'), 0);
      rest = fixed.slice(nameStart) + rest;
      fixed = fixed.slice(0, nameStart);
    }

    const sourceDir = path.resolve(this.layout.pathsBaseDir, fixed);
    const baseDir = this.locate(sourceDir, path.join(sourceDir, rest));
    return baseDir && this.relativeModule(fileDir, baseDir, rest);
  }

  /**
   * Where a directory of the sources is in the output, when the module of it is found there. A module outside of
   * the compiled sources, of a package or of another project, is found where it is.
   *
   * @internal
   */
  private locate(sourceDir: string, sourceModule: string): string | undefined {
    const modulePath = path.relative(sourceDir, sourceModule);
    for (const candidate of this.outputCandidates(sourceDir)) {
      if (this.exists(path.join(candidate, modulePath))) {
        return candidate;
      }
    }
    return undefined;
  }

  /** @internal */
  private outputCandidates(sourceDir: string): string[] {
    const { rootDir, rootDirSet, configDir } = this.layout;
    const fromRoot = path.relative(rootDir, sourceDir);
    const outside = fromRoot.startsWith('..') || path.isAbsolute(fromRoot);
    const candidates: string[] = [];

    if (!outside) {
      candidates.push(path.join(this.outDir, fromRoot));
      // Without a root directory the compiler may have used the one all the sources share
      if (!rootDirSet) {
        const segments = fromRoot.split(path.sep);
        const start = segments.findIndex((segment) =>
          this.exists(path.join(this.outDir, segment))
        );
        candidates.push(
          path.join(this.outDir, ...(start === -1 ? [] : segments.slice(start)))
        );
      }
    } else if (!rootDirSet) {
      // Sources outside of the project move the shared root directory up to them
      const sharedDir = commonDir(configDir, sourceDir);
      candidates.push(
        path.join(this.outDir, path.relative(sharedDir, sourceDir))
      );
    }

    if (outside || fromRoot.split(path.sep).includes('node_modules')) {
      candidates.push(sourceDir);
    }
    return candidates;
  }

  /**
   * Whether a module is a file or a directory, an import of it may name its JavaScript file.
   *
   * @internal
   */
  private exists(modulePath: string): boolean {
    let exists = this.existing.get(modulePath);
    if (exists === undefined) {
      const bare = modulePath.replace(/\.(?:js|ts|json)$/, '');
      exists =
        fs.existsSync(modulePath) ||
        OUTPUT_EXTENSIONS.some((extension) =>
          fs.existsSync(`${bare}.${extension}`)
        );
      this.existing.set(modulePath, exists);
    }
    return exists;
  }

  /** @internal */
  private relativeModule(
    fileDir: string,
    baseDir: string,
    rest: string
  ): string {
    let relative = toPosix(path.relative(fileDir, baseDir));
    if (!relative.startsWith('.')) {
      relative = `./${relative}`;
    }
    return toPosix(`${relative}/${rest}`);
  }

  /**
   * The file a relative import stands for, with its extension.
   *
   * @internal
   */
  private resolveFullPath(module: string, fileDir: string): string {
    if (!module.startsWith('.')) {
      return module;
    }
    if (!/[\\/]$/.test(module)) {
      const file = `${module}.js`;
      if (fs.existsSync(path.resolve(fileDir, file))) {
        return toPosix(file);
      }
    }

    let index = path.join(module, 'index.js');
    if (
      (module.startsWith('./') || module === '.') &&
      !index.startsWith('./')
    ) {
      index = `./${index}`;
    }
    return fs.existsSync(path.resolve(fileDir, index))
      ? toPosix(index)
      : module;
  }
}

// `user.ts` of the sources is `user.js` of the output, a declaration file stays what it is
function toOutputExtension(target: string): string {
  return /\.d(\..*)?\.[mc]?tsx?$/.test(target)
    ? target
    : target.replace(/\.([mc])?ts(x)?$/, '.$1js$2');
}

// Forward slashes only, none repeated or trailing
function toPosix(modulePath: string): string {
  const posix = modulePath.replace(/[\\/]+/g, '/');
  return posix.length > 1 ? posix.replace(/\/$/, '') : posix;
}

// The closest directory holding both
function commonDir(first: string, second: string): string {
  let dir = first;
  while (path.relative(dir, second).startsWith('..')) {
    dir = path.dirname(dir);
  }
  return dir;
}
