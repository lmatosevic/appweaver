import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { stripVTControlCharacters } from 'node:util';

/** What the compilations of a watching compiler are reported to. */
export interface TscWatchHandlers {
  /** A compilation started, the first one or the one of a file change. */
  onStarted: () => void;
  /** A compilation completed without an error. */
  onSuccess: () => void;
  /** A compilation completed with errors. */
  onErrors: () => void;
  /** The compiler stopped, with its exit code unless a signal ended it. */
  onExit: (code: number | null) => void;
}

/** A running `tsc --watch`. */
export interface TscWatcher {
  /** Stops the compiler. */
  kill: () => void;
}

/** What a line of the compiler output tells about its compilation. */
export interface TscLineState {
  started: boolean;
  completed: boolean;
  failed: boolean;
}

// The status lines of tsc, followed by the ones of the native compiler
const STARTED =
  / Starting compilation in watch mode\.\.\.| File change detected\. Starting incremental compilation\.\.\.|build starting at /;
const COMPLETED =
  / Compilation complete\. Watching for file changes\.| Found \d+ errors?\. Watching for file changes\.|build finished in /;
const COMPLETED_WITH_ERRORS =
  / Found [^0][0-9]* errors?\. Watching for file changes\./;
const NATIVE_COMPLETED_WITH_ERRORS = /Found [^0]?\d* errors? in /;
const COMPLETED_WITHOUT_ERRORS =
  / Found 0 errors\. Watching for file changes\./;

// The location of an error, as `file.ts(1,2): error` and as `file.ts:1:2 - error` of the pretty output
const ERROR = /\(\d+,\d+\): error TS\d+: /;
const PRETTY_ERROR = /:\d+:\d+ - error TS\d+: /;

const CYAN = '\u001B[36m';
const RED = '\u001B[31m';
const GREEN = '\u001B[32m';
const DEFAULT_COLOR = '\u001B[39m';

/**
 * Reads what a line of the compiler output tells about its compilation, whatever its colors.
 *
 * @param {string} line - A line the compiler printed.
 * @return {TscLineState} Whether a compilation started or completed with the line, and whether it reports an error.
 */
export function readTscLine(line: string): TscLineState {
  const text = stripVTControlCharacters(line);
  return {
    started: STARTED.test(text),
    completed: COMPLETED.test(text),
    failed:
      COMPLETED_WITH_ERRORS.test(text) ||
      NATIVE_COMPLETED_WITH_ERRORS.test(text) ||
      ERROR.test(text) ||
      PRETTY_ERROR.test(text)
  };
}

/**
 * Colors a line of the compiler output: the locations of the errors, and the result of a compilation.
 *
 * @param {string} line - A line the compiler printed.
 * @return {string} The line with its colors.
 */
export function colorTscLine(line: string): string {
  const paint = (color: string) => (match: string) =>
    `${color}${match}${DEFAULT_COLOR}`;

  return line
    .replace(ERROR, paint(CYAN))
    .replace(PRETTY_ERROR, paint(CYAN))
    .replace(COMPLETED_WITH_ERRORS, paint(RED))
    .replace(NATIVE_COMPLETED_WITH_ERRORS, paint(RED))
    .replace(COMPLETED_WITHOUT_ERRORS, paint(GREEN));
}

/**
 * Compiles a project with the TypeScript compiler in watch mode, printing its output and reporting the start and
 * the result of every compilation. The compiler is the one of the project, or else the one installed with the CLI.
 *
 * @param {string} projectFile - The TypeScript config file path (tsconfig.json).
 * @param {TscWatchHandlers} handlers - The functions the compilations are reported to.
 * @return {TscWatcher} The running compiler.
 * @throws {Error} When no TypeScript compiler is installed.
 */
export function watchTsc(
  projectFile: string,
  handlers: TscWatchHandlers
): TscWatcher {
  const compiler = spawn(
    'node',
    [resolveCompiler(), '-p', projectFile, '--watch'],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );
  let failed = false;

  compiler.on('error', (error) => {
    console.error('Failed to start the TypeScript compiler:', error);
    handlers.onExit(1);
  });
  compiler.on('exit', (code) => handlers.onExit(code));

  createInterface({ input: compiler.stdout }).on('line', (line) => {
    console.log(colorTscLine(line));

    const state = readTscLine(line);
    // The errors of a compilation are the ones printed since it started
    failed = (!state.started && failed) || state.failed;

    if (state.started) {
      handlers.onStarted();
    }
    if (state.completed) {
      if (failed) {
        handlers.onErrors();
      } else {
        handlers.onSuccess();
      }
    }
  });

  return { kill: () => void compiler.kill() };
}

// The compiler of the project, or else the one installed with the CLI
function resolveCompiler(): string {
  return require.resolve('typescript/bin/tsc', {
    paths: [process.cwd(), __dirname]
  });
}
