import path from 'node:path';
import { configOverrides, Runtime } from '@appweaver/common';
import { startProject } from '../../start/start-project';
import { type TscWatchHandlers, watchTsc } from '../../start/tsc-watcher';
import { watchPaths } from '../../start/watch-paths';
import { isBunProcess, resolvePathAliases, runProcess } from '../../utils';

jest.mock('../../start/tsc-watcher', () => ({ watchTsc: jest.fn() }));

jest.mock('../../start/watch-paths', () => ({ watchPaths: jest.fn() }));

jest.mock('../../utils', () => ({
  ...jest.requireActual('../../utils'),
  isBunProcess: jest.fn(() => false),
  resolvePathAliases: jest.fn(async () => 0),
  runProcess: jest.fn(async () => 0)
}));

const mockRunProcess = runProcess as jest.MockedFunction<typeof runProcess>;
const mockIsBunProcess = isBunProcess as jest.MockedFunction<
  typeof isBunProcess
>;
const mockResolveAliases = resolvePathAliases as jest.MockedFunction<
  typeof resolvePathAliases
>;
const mockWatchTsc = watchTsc as jest.MockedFunction<typeof watchTsc>;
const mockWatchPaths = watchPaths as jest.MockedFunction<typeof watchPaths>;

describe('start-project', () => {
  const mainFile = path.join('dist', 'src', 'main.js');

  afterEach(() => {
    jest.clearAllMocks();
    mockIsBunProcess.mockReturnValue(false);
    for (const key of Object.keys(configOverrides)) {
      delete configOverrides[key];
    }
  });

  describe('startProject', () => {
    test('runs the built main file with Node', async () => {
      const code = await startProject('tsconfig.build.json', false);

      expect(mockRunProcess).toHaveBeenCalledWith('node', [mainFile], {
        forwardTermination: true
      });
      expect(code).toBe(0);
    });

    test('returns the exit code of an application that failed', async () => {
      mockRunProcess.mockResolvedValueOnce(1);

      expect(await startProject('tsconfig.build.json', false)).toBe(1);
    });

    test('runs the built main file with Bun in a Bun process of a Bun project', async () => {
      configOverrides.APP_RUNTIME = Runtime.Bun;
      mockIsBunProcess.mockReturnValue(true);
      mockRunProcess.mockResolvedValueOnce(3);

      const code = await startProject('tsconfig.build.json', false);

      expect(mockRunProcess).toHaveBeenCalledWith('bun', [mainFile], {
        forwardTermination: true
      });
      expect(code).toBe(3);
    });

    test('runs a Bun project started with Node on Node', async () => {
      configOverrides.APP_RUNTIME = Runtime.Bun;

      await startProject('tsconfig.build.json', false);

      expect(mockRunProcess).toHaveBeenCalledWith('node', [mainFile], {
        forwardTermination: true
      });
    });
  });

  describe('startProject in watch mode', () => {
    const signals = ['SIGINT', 'SIGTERM', 'exit'] as const;
    let listeners: Record<string, unknown[]>;
    let compiler: TscWatchHandlers;
    let killCompiler: jest.Mock;
    let fileWatcher: AbortController;
    let changeFile: (fileName: string) => void;
    let exitCode: typeof process.exitCode;
    let startCode: number;

    const settle = () => new Promise((resolve) => setImmediate(resolve));

    // The signals of the started applications, each running until it is aborted
    const applications = (): AbortSignal[] =>
      mockRunProcess.mock.calls.map(([, , params]) => params!.signal!);

    // The cleanup the watching registered on the process
    const cleanup = (): (() => void) =>
      process
        .listeners('SIGINT')
        .find((listener) => !listeners.SIGINT.includes(listener)) as () => void;

    beforeEach(async () => {
      exitCode = process.exitCode;
      listeners = Object.fromEntries(
        signals.map((signal) => [signal, process.listeners(signal as 'exit')])
      );
      killCompiler = jest.fn();
      mockWatchTsc.mockImplementation((_projectFile, handlers) => {
        compiler = handlers;
        return { kill: killCompiler };
      });
      mockWatchPaths.mockImplementation((_paths, onChange) => {
        changeFile = onChange;
        fileWatcher = new AbortController();
        return fileWatcher;
      });
      mockRunProcess.mockImplementation(
        (_cmd, _args, params) =>
          new Promise((resolve) =>
            params!.signal!.addEventListener('abort', () => resolve(0))
          )
      );

      startCode = await startProject('tsconfig.build.json', true);
    });

    afterEach(() => {
      for (const signal of signals) {
        for (const listener of process.listeners(signal as 'exit')) {
          if (!listeners[signal].includes(listener)) {
            process.removeListener(signal, listener);
          }
        }
      }
      process.exitCode = exitCode;
      mockRunProcess.mockImplementation(async () => 0);
    });

    test('compiles the project file and watches the runtime directories', () => {
      expect(mockWatchTsc).toHaveBeenCalledWith(
        'tsconfig.build.json',
        expect.any(Object)
      );
      expect(mockWatchPaths).toHaveBeenCalledWith(
        ['templates', 'locales'].map((dir) => expect.stringContaining(dir)),
        expect.any(Function)
      );
      expect(mockRunProcess).not.toHaveBeenCalled();
      expect(startCode).toBe(0);
    });

    test('resolves the aliases of a compilation, then starts the application', async () => {
      const order: string[] = [];
      mockResolveAliases.mockImplementationOnce(async () => {
        order.push('aliases');
        return 1;
      });

      compiler.onStarted();
      compiler.onSuccess();
      await settle();
      order.push(`start ${mockRunProcess.mock.calls.length}`);

      expect(order).toEqual(['aliases', 'start 1']);
      expect(mockResolveAliases).toHaveBeenCalledWith('tsconfig.build.json');
      expect(mockRunProcess).toHaveBeenCalledWith('node', [mainFile], {
        signal: expect.any(AbortSignal)
      });
      expect(applications()[0].aborted).toBe(false);
    });

    test('restarts the application on the next compilation', async () => {
      compiler.onSuccess();
      await settle();
      compiler.onStarted();
      compiler.onSuccess();
      await settle();

      expect(applications().map((signal) => signal.aborted)).toEqual([
        true,
        false
      ]);
      expect(mockResolveAliases).toHaveBeenCalledTimes(2);
    });

    test('stops the application on a compilation with errors', async () => {
      compiler.onSuccess();
      await settle();
      compiler.onStarted();
      compiler.onErrors();
      await settle();

      expect(applications().map((signal) => signal.aborted)).toEqual([true]);
    });

    test('does not start the application of a compilation another one replaced', async () => {
      let resolved: () => void = () => undefined;
      mockResolveAliases.mockImplementationOnce(
        () => new Promise<number>((resolve) => (resolved = () => resolve(0)))
      );

      compiler.onSuccess();
      await settle();
      compiler.onStarted();
      resolved();
      await settle();

      expect(mockRunProcess).not.toHaveBeenCalled();
    });

    test('does not start an application whose aliases could not be resolved', async () => {
      const error = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      mockResolveAliases.mockRejectedValueOnce(
        new Error('compilerOptions.outDir is not set in tsconfig.build.json')
      );

      compiler.onSuccess();
      await settle();

      expect(error).toHaveBeenCalledWith(
        'compilerOptions.outDir is not set in tsconfig.build.json'
      );
      expect(mockRunProcess).not.toHaveBeenCalled();
      error.mockRestore();

      compiler.onStarted();
      compiler.onSuccess();
      await settle();
      expect(mockRunProcess).toHaveBeenCalledTimes(1);
    });

    test('restarts the application on a change of a runtime file', async () => {
      compiler.onSuccess();
      await settle();
      changeFile('templates/mail.hbs');
      await settle();

      expect(applications().map((signal) => signal.aborted)).toEqual([
        true,
        false
      ]);
      expect(mockResolveAliases).toHaveBeenCalledTimes(1);
    });

    test('ignores a change of a runtime file while the compilation failed', async () => {
      changeFile('templates/mail.hbs');
      compiler.onErrors();
      changeFile('templates/mail.hbs');
      await settle();

      expect(mockRunProcess).not.toHaveBeenCalled();
    });

    test('stops everything once when the process is terminated', async () => {
      compiler.onSuccess();
      await settle();

      cleanup()();
      cleanup()();

      expect(killCompiler).toHaveBeenCalledTimes(1);
      expect(fileWatcher.signal.aborted).toBe(true);
      expect(applications()[0].aborted).toBe(true);

      compiler.onSuccess();
      await settle();
      expect(mockRunProcess).toHaveBeenCalledTimes(1);
    });

    test('stops everything and fails with the exit code of a compiler that stopped', async () => {
      compiler.onSuccess();
      await settle();

      compiler.onExit(2);

      expect(fileWatcher.signal.aborted).toBe(true);
      expect(applications()[0].aborted).toBe(true);
      expect(process.exitCode).toBe(2);
    });

    test('watches nothing without a compiler to run', async () => {
      mockWatchPaths.mockClear();
      mockWatchTsc.mockImplementationOnce(() => {
        throw new Error("Cannot find module 'typescript/bin/tsc'");
      });

      await expect(startProject('tsconfig.build.json', true)).rejects.toThrow(
        "Cannot find module 'typescript/bin/tsc'"
      );
      expect(mockWatchPaths).not.toHaveBeenCalled();
    });

    test('keeps the exit code when a signal stopped the compiler', () => {
      compiler.onExit(null);

      expect(fileWatcher.signal.aborted).toBe(true);
      expect(process.exitCode).toBe(exitCode);
    });
  });
});
