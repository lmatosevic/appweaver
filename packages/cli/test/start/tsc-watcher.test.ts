import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import {
  colorTscLine,
  readTscLine,
  watchTsc,
  type TscWatchHandlers
} from '../../start/tsc-watcher';

jest.mock('node:child_process', () => ({
  ...jest.requireActual('node:child_process'),
  spawn: jest.fn()
}));

const mockSpawn = childProcess.spawn as jest.MockedFunction<
  typeof childProcess.spawn
>;

const CLEAR = '\u001B[2J\u001B[3J\u001B[H';

describe('tsc-watcher', () => {
  describe('readTscLine', () => {
    const idle = { started: false, completed: false, failed: false };

    test.each([
      '9:41:21 AM - Starting compilation in watch mode...',
      `${CLEAR}9:41:21 AM - File change detected. Starting incremental compilation...`,
      '[\u001B[90m9:42:44 AM\u001B[0m] Starting compilation in watch mode...',
      'build starting at 9:41:21 AM'
    ])('reads the start of a compilation from %j', (line) => {
      expect(readTscLine(line)).toEqual({ ...idle, started: true });
    });

    test.each([
      '9:41:21 AM - Found 0 errors. Watching for file changes.',
      '9:41:21 AM - Compilation complete. Watching for file changes.',
      '[\u001B[90m9:42:44 AM\u001B[0m] Found 0 errors. Watching for file changes.',
      'build finished in 0.12s'
    ])('reads a compilation completed without errors from %j', (line) => {
      expect(readTscLine(line)).toEqual({ ...idle, completed: true });
    });

    test.each([
      '9:41:21 AM - Found 1 error. Watching for file changes.',
      '9:41:21 AM - Found 12 errors. Watching for file changes.',
      '[\u001B[90m9:42:44 AM\u001B[0m] Found 2 errors. Watching for file changes.'
    ])('reads a compilation completed with errors from %j', (line) => {
      expect(readTscLine(line)).toEqual({
        started: false,
        completed: true,
        failed: true
      });
    });

    test.each([
      "src/a.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.",
      "src/a.ts:1:14 - error TS2322: Type 'string' is not assignable to type 'number'.",
      "\u001B[96msrc/a.ts\u001B[0m:\u001B[93m1\u001B[0m:\u001B[93m14\u001B[0m - \u001B[91merror\u001B[0m\u001B[90m TS2322: \u001B[0mType 'string' is not assignable to type 'number'.",
      'Found 1 error in src/a.ts:1'
    ])('reads an error from %j', (line) => {
      expect(readTscLine(line)).toEqual({ ...idle, failed: true });
    });

    test.each(['', 'export const a: number = "x";', 'Found errors', 'error'])(
      'reads nothing from %j',
      (line) => {
        expect(readTscLine(line)).toEqual(idle);
      }
    );
  });

  describe('colorTscLine', () => {
    test('colors the location of an error', () => {
      expect(colorTscLine('src/a.ts(1,14): error TS2322: Wrong type.')).toBe(
        'src/a.ts\u001B[36m(1,14): error TS2322: \u001B[39mWrong type.'
      );
      expect(colorTscLine('src/a.ts:1:14 - error TS2322: Wrong type.')).toBe(
        'src/a.ts\u001B[36m:1:14 - error TS2322: \u001B[39mWrong type.'
      );
    });

    test('colors the result of a compilation', () => {
      expect(
        colorTscLine('9:41 AM - Found 0 errors. Watching for file changes.')
      ).toBe(
        '9:41 AM -\u001B[32m Found 0 errors. Watching for file changes.\u001B[39m'
      );
      expect(
        colorTscLine('9:41 AM - Found 2 errors. Watching for file changes.')
      ).toBe(
        '9:41 AM -\u001B[31m Found 2 errors. Watching for file changes.\u001B[39m'
      );
      expect(colorTscLine('Found 1 error in src/a.ts:1')).toBe(
        '\u001B[31mFound 1 error in \u001B[39msrc/a.ts:1'
      );
    });

    test('leaves any other line as it is', () => {
      const line = `${CLEAR}9:41:21 AM - Starting compilation in watch mode...`;

      expect(colorTscLine(line)).toBe(line);
      expect(colorTscLine('')).toBe('');
    });
  });

  describe('watchTsc', () => {
    let compiler: EventEmitter & { stdout: PassThrough; kill: jest.Mock };
    let handlers: jest.Mocked<TscWatchHandlers>;
    let log: jest.SpyInstance;
    let events: string[];

    // The lines reach the handlers once the stream is read
    const print = async (...lines: string[]) => {
      compiler.stdout.write(lines.map((line) => `${line}\n`).join(''));
      await new Promise((resolve) => setImmediate(resolve));
    };

    beforeEach(() => {
      compiler = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        kill: jest.fn()
      });
      mockSpawn.mockReturnValue(compiler as never);
      events = [];
      handlers = {
        onStarted: jest.fn(() => void events.push('started')),
        onSuccess: jest.fn(() => void events.push('success')),
        onErrors: jest.fn(() => void events.push('errors')),
        onExit: jest.fn()
      };
      log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    });

    afterEach(() => {
      jest.restoreAllMocks();
      mockSpawn.mockReset();
    });

    test('runs the compiler of the project in watch mode', () => {
      const projectDir = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-tsc-'))
      );
      const compilerPath = path.join(
        projectDir,
        'node_modules',
        'typescript',
        'bin',
        'tsc'
      );
      fs.mkdirSync(path.dirname(compilerPath), { recursive: true });
      fs.writeFileSync(compilerPath, '');
      jest.spyOn(process, 'cwd').mockReturnValue(projectDir);

      try {
        watchTsc('tsconfig.build.json', handlers);
      } finally {
        fs.rmSync(projectDir, { recursive: true, force: true });
      }

      expect(mockSpawn).toHaveBeenCalledWith(
        'node',
        [compilerPath, '-p', 'tsconfig.build.json', '--watch'],
        { stdio: ['ignore', 'pipe', 'inherit'] }
      );
    });

    test('runs the compiler installed with the CLI in a project without one', () => {
      const projectDir = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-tsc-'))
      );
      jest.spyOn(process, 'cwd').mockReturnValue(projectDir);

      try {
        watchTsc('tsconfig.json', handlers);
      } finally {
        fs.rmSync(projectDir, { recursive: true, force: true });
      }

      const [compilerPath, ...args] = mockSpawn.mock.calls[0][1];
      expect(compilerPath).toMatch(/typescript[\\/]bin[\\/]tsc$/);
      expect(compilerPath.startsWith(projectDir)).toBe(false);
      expect(fs.existsSync(compilerPath)).toBe(true);
      expect(args).toEqual(['-p', 'tsconfig.json', '--watch']);
    });

    test('reports a compilation without errors', async () => {
      watchTsc('tsconfig.json', handlers);

      await print(
        `${CLEAR}9:41:21 AM - Starting compilation in watch mode...`,
        '',
        '',
        '9:41:21 AM - Found 0 errors. Watching for file changes.'
      );

      expect(events).toEqual(['started', 'success']);
    });

    test('reports a compilation with errors, then the one fixing them', async () => {
      watchTsc('tsconfig.json', handlers);

      await print(
        '9:41:21 AM - File change detected. Starting incremental compilation...',
        '',
        'src/a.ts(1,14): error TS2322: Wrong type.',
        '',
        '9:41:21 AM - Found 1 error. Watching for file changes.'
      );
      expect(events).toEqual(['started', 'errors']);

      await print(
        '9:41:22 AM - File change detected. Starting incremental compilation...',
        '9:41:22 AM - Found 0 errors. Watching for file changes.'
      );
      expect(events).toEqual(['started', 'errors', 'started', 'success']);
    });

    test('reports the errors of a result naming none of them', async () => {
      watchTsc('tsconfig.json', handlers);

      await print(
        '9:41:21 AM - Starting compilation in watch mode...',
        'src/a.ts(1,14): error TS2322: Wrong type.',
        '9:41:21 AM - Compilation complete. Watching for file changes.'
      );

      expect(events).toEqual(['started', 'errors']);
    });

    test('prints the output of the compiler with its colors', async () => {
      watchTsc('tsconfig.json', handlers);

      await print(
        'src/a.ts(1,14): error TS2322: Wrong type.',
        '9:41 AM - Found 1 error. Watching for file changes.'
      );

      expect(log.mock.calls).toEqual([
        ['src/a.ts\u001B[36m(1,14): error TS2322: \u001B[39mWrong type.'],
        [
          '9:41 AM -\u001B[31m Found 1 error. Watching for file changes.\u001B[39m'
        ]
      ]);
    });

    test('reports the exit of the compiler', () => {
      watchTsc('tsconfig.json', handlers);

      compiler.emit('exit', 1, null);
      compiler.emit('exit', null, 'SIGTERM');

      expect(handlers.onExit.mock.calls).toEqual([[1], [null]]);
    });

    test('reports a compiler that could not be started as failed', () => {
      const error = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const failure = new Error('spawn node ENOENT');
      watchTsc('tsconfig.json', handlers);

      compiler.emit('error', failure);

      expect(error).toHaveBeenCalledWith(
        'Failed to start the TypeScript compiler:',
        failure
      );
      expect(handlers.onExit).toHaveBeenCalledWith(1);
    });

    test('kills the compiler', () => {
      const watcher = watchTsc('tsconfig.json', handlers);

      watcher.kill();

      expect(compiler.kill).toHaveBeenCalledTimes(1);
    });
  });
});
