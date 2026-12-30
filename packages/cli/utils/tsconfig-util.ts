import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

/** The compiler options of a TypeScript config file that place its sources and its output, as absolute paths. */
export interface TsconfigLayout {
  /** The directory of the config file. */
  configDir: string;
  /** The directory of the sources the output mirrors, the one of the config file unless set. */
  rootDir: string;
  /** Whether the config file, or one it extends, sets `rootDir`. */
  rootDirSet: boolean;
  /** The path aliases, each with the paths it stands for. */
  paths: Record<string, string[]>;
  /** The directory the paths of the aliases are relative to. */
  pathsBaseDir: string;
  outDir?: string;
  declarationDir?: string;
  baseUrl?: string;
}

type CompilerOptions = Record<string, unknown>;

// The options holding a path, each relative to the config file setting it
const PATH_OPTIONS = ['outDir', 'rootDir', 'declarationDir', 'baseUrl'];

/**
 * Parses JSON with comments and trailing commas, as the TypeScript config files are written.
 *
 * @param {string} text - The content of the file.
 * @return {unknown} The parsed value.
 * @throws {SyntaxError} When the content is not valid JSON once the comments and the trailing commas are removed.
 */
export function parseJsonc(text: string): unknown {
  let json = '';
  let index = text.charCodeAt(0) === 0xfeff ? 1 : 0;

  while (index < text.length) {
    const char = text[index];
    if (char === '"') {
      const start = index++;
      while (index < text.length && text[index] !== '"') {
        index += text[index] === '\\' ? 2 : 1;
      }
      json += text.slice(start, ++index);
    } else if (char === '/' && text[index + 1] === '/') {
      const end = text.indexOf('\n', index);
      index = end === -1 ? text.length : end;
    } else if (char === '/' && text[index + 1] === '*') {
      const end = text.indexOf('*/', index + 2);
      index = end === -1 ? text.length : end + 2;
    } else {
      if (char === '}' || char === ']') {
        json = json.replace(/,\s*$/, '');
      }
      json += char;
      index++;
    }
  }

  return JSON.parse(json);
}

/**
 * Reads where a TypeScript config file places the sources and the output of its project, with the options of the
 * config files it extends.
 *
 * @param {string} configFile - The path of the config file (tsconfig.json).
 * @return {TsconfigLayout} The directories and the path aliases of the project.
 * @throws {Error} When the config file, or one it extends, cannot be read.
 */
export function readTsconfigLayout(configFile: string): TsconfigLayout {
  const configPath = path.resolve(configFile);
  const configDir = path.dirname(configPath);
  const options = readCompilerOptions(configPath, configDir, []);
  const directory = (name: string): string | undefined => {
    const value = options[name];
    return typeof value === 'string' ? value : undefined;
  };
  const baseUrl = directory('baseUrl');

  return {
    configDir,
    rootDir: directory('rootDir') ?? configDir,
    rootDirSet: directory('rootDir') !== undefined,
    paths: (options.paths ?? {}) as Record<string, string[]>,
    pathsBaseDir: baseUrl ?? (options.pathsBaseDir as string) ?? configDir,
    outDir: directory('outDir'),
    declarationDir: directory('declarationDir'),
    baseUrl
  };
}

// The compiler options of a config file over the ones of the files it extends, the later of them over the earlier
function readCompilerOptions(
  configPath: string,
  projectDir: string,
  seen: string[]
): CompilerOptions {
  if (seen.includes(configPath)) {
    throw new Error(`Circular extends of the config file ${configPath}`);
  }

  let config: { extends?: string | string[]; compilerOptions?: unknown };
  try {
    config = parseJsonc(fs.readFileSync(configPath, 'utf8')) ?? {};
  } catch (e) {
    throw new Error(
      `Unable to read the config file ${configPath}: ${(e as Error).message}`,
      { cause: e }
    );
  }

  const configDir = path.dirname(configPath);
  const options: CompilerOptions = {};
  for (const extended of [config.extends ?? []].flat()) {
    Object.assign(
      options,
      readCompilerOptions(
        resolveExtendedConfig(extended, configPath),
        projectDir,
        [...seen, configPath]
      )
    );
  }

  const own = (config.compilerOptions ?? {}) as CompilerOptions;
  // With forward slashes on Windows too, as the compiler writes it: the targets of the aliases are split at them
  const fromProject = (value: string) =>
    value.replaceAll('${configDir}', projectDir.split(path.sep).join('/'));

  for (const [name, value] of Object.entries(own)) {
    if (PATH_OPTIONS.includes(name) && typeof value === 'string') {
      options[name] = path.resolve(configDir, fromProject(value));
    }
  }
  if (own.paths && typeof own.paths === 'object') {
    options.paths = Object.fromEntries(
      Object.entries(own.paths as Record<string, string[]>).map(
        ([alias, targets]) => [alias, targets.map(fromProject)]
      )
    );
    options.pathsBaseDir = configDir;
  }
  return options;
}

// A relative or absolute path, with or without `.json`, or else a config file of a package
function resolveExtendedConfig(extended: string, configPath: string): string {
  const configDir = path.dirname(configPath);
  if (/^\.{0,2}[\\/]/.test(extended) || path.isAbsolute(extended)) {
    const extendedPath = path.resolve(configDir, extended);
    return fs.existsSync(extendedPath) || extendedPath.endsWith('.json')
      ? extendedPath
      : `${extendedPath}.json`;
  }

  const projectRequire = createRequire(configPath);
  const candidates = extended.endsWith('.json')
    ? [extended]
    : [`${extended}.json`, `${extended}/tsconfig.json`, extended];
  for (const candidate of candidates) {
    try {
      return projectRequire.resolve(candidate);
    } catch {
      // the next candidate
    }
  }
  throw new Error(
    `Unable to find the config file ${extended} extended by ${configPath}`
  );
}
