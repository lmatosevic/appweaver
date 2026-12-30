import childProcess, { type SpawnSyncReturns } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appConfig } from '@appweaver/common';
import { databaseConfig } from '@appweaver/data/config';
import {
  assertEnv,
  assertEnvs,
  isBunProcess,
  runInBun,
  runProcess,
  runProcessOutput,
  setAiDangerousActionConsent
} from '../../utils/process-util';

describe('process-util', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('runProcess', () => {
    /** Waits for a process to be gone, answering whether it is. */
    const waitForExit = async (pid: number) => {
      for (let i = 0; i < 250; i++) {
        try {
          process.kill(pid, 0);
        } catch {
          return true;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return false;
    };

    test('resolves with the exit code of a successful command', async () => {
      await expect(
        runProcess('node', ['-e', '"process.exit(0)"'], { quiet: true })
      ).resolves.toBe(0);
    });

    test('resolves with a non zero exit code for a failing command', async () => {
      await expect(
        runProcess('node', ['-e', '"process.exit(3)"'], { quiet: true })
      ).resolves.toBe(3);
    });

    test('runs the command in the directory it is given', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-cwd-'));
      try {
        // Exits with 0 only when started in the directory
        const script = `"process.exit(process.cwd() === ${JSON.stringify(fs.realpathSync(dir)).replace(/"/g, "'")} ? 0 : 1)"`;
        await expect(
          runProcess('node', ['-e', script], { quiet: true, cwd: dir })
        ).resolves.toBe(0);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    test('is refused installing packages in the repository under the tests', async () => {
      const root = path.resolve(__dirname, '..', '..', '..', '..');

      await expect(
        runProcess('npm', ['install', 'left-pad'], { quiet: true, cwd: root })
      ).rejects.toThrow('in the repository');
    });

    test('runs a command without arguments', async () => {
      await expect(
        runProcess('node --version', [], { quiet: true })
      ).resolves.toBe(0);
    });

    test('resolves immediately when the signal is already aborted', async () => {
      const controller = new AbortController();
      controller.abort();

      await expect(
        runProcess('node', ['-e', '"process.exit(5)"'], {
          quiet: true,
          signal: controller.signal
        })
      ).resolves.toBe(0);
    });

    // A container stops its main process only: Windows has no SIGTERM to hand over
    const posix = process.platform !== 'win32';

    test('listens for the termination only while the command runs', async () => {
      const listeners = process.listenerCount('SIGTERM');

      const promise = runProcess(
        'node',
        ['-e', '"setTimeout(() => process.exit(3), 300)"'],
        { quiet: true, forwardTermination: true }
      );

      expect(process.listenerCount('SIGTERM')).toBe(
        listeners + (posix ? 1 : 0)
      );
      await expect(promise).resolves.toBe(3);
      expect(process.listenerCount('SIGTERM')).toBe(listeners);
    }, 30000);

    test('leaves the termination to the process without forwarding it', async () => {
      const listeners = process.listenerCount('SIGTERM');

      const promise = runProcess('node', ['-e', '"process.exit(0)"'], {
        quiet: true
      });

      expect(process.listenerCount('SIGTERM')).toBe(listeners);
      await expect(promise).resolves.toBe(0);
    }, 30000);

    (posix ? describe : describe.skip)('on Linux and macOS', () => {
      test('hands the termination to the command and resolves with its exit code', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-term-'));
        const ready = path.join(dir, 'ready');
        const listeners = process.listeners('SIGTERM');
        try {
          // The command writes the file once it handles the signal, which would end it before that
          const promise = runProcess(
            'node',
            [
              '-e',
              "\"process.on('SIGTERM', () => process.exit(5)); require('fs').writeFileSync(process.argv[1], ''); setTimeout(() => process.exit(7), 10000)\"",
              ready
            ],
            { quiet: true, forwardTermination: true }
          );

          // The listener runProcess added, called as the signal would, without ending the tests
          const [terminate] = process
            .listeners('SIGTERM')
            .filter((listener) => !listeners.includes(listener));
          const waiting = setInterval(() => {
            if (fs.existsSync(ready)) {
              clearInterval(waiting);
              terminate('SIGTERM');
            }
          }, 20);

          await expect(promise).resolves.toBe(5);
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      }, 30000);
    });

    test('stops listening for the termination when the command cannot start', async () => {
      const listeners = process.listenerCount('SIGTERM');
      jest.spyOn(childProcess, 'spawn').mockImplementation((() => {
        const child = new EventEmitter();
        setImmediate(() => child.emit('error', new Error('spawn failed')));
        return child;
      }) as unknown as typeof childProcess.spawn);

      await expect(
        runProcess('node', [], { quiet: true, forwardTermination: true })
      ).rejects.toThrow('spawn failed');
      expect(process.listenerCount('SIGTERM')).toBe(listeners);
    });

    test('kills the running process and resolves with 0 on abort', async () => {
      const kill = jest.spyOn(process, 'kill');
      const execFile = jest.spyOn(childProcess, 'execFile');
      const controller = new AbortController();

      const promise = runProcess(
        'node',
        ['-e', '"setTimeout(() => process.exit(7), 1000)"'],
        { quiet: true, signal: controller.signal }
      );

      setTimeout(() => controller.abort(), 200);

      await expect(promise).resolves.toBe(0);
      // Windows has no exec, the command runs as a child of the shell, so the tree is killed there
      const windows = process.platform === 'win32';
      expect(
        windows
          ? execFile.mock.calls.map(([file, args]) => [file, ...args!.slice(2)])
          : kill.mock.calls.map(([, signal]) => signal)
      ).toEqual(windows ? [['taskkill', '/t', '/f']] : ['SIGKILL']);
    }, 30000);

    test('kills the command itself rather than only its shell on abort', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-process-'));
      const pidFile = path.join(dir, 'pid');
      const controller = new AbortController();
      let pid: number | undefined;

      // The command tells its PID, then runs far longer than the test waits for it to be gone. Nothing is timed
      // against the kill, which takes long on a busy machine
      const promise = runProcess(
        'node',
        [
          '-e',
          `"require('fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 20000)"`,
          pidFile
        ],
        { quiet: true, signal: controller.signal }
      );
      try {
        for (let i = 0; i < 500 && !pid; i++) {
          await new Promise((resolve) => setTimeout(resolve, 20));
          pid =
            (fs.existsSync(pidFile) &&
              Number(fs.readFileSync(pidFile, 'utf8'))) ||
            undefined;
        }
        expect(pid).toBeDefined();

        controller.abort();
        await promise;

        expect(await waitForExit(pid!)).toBe(true);
      } finally {
        controller.abort();
        if (pid) {
          try {
            process.kill(pid);
          } catch {
            // killed by the abort
          }
        }
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }, 30000);

    describe('when the abort races the exit of the process', () => {
      const platform = process.platform;
      const realKill = process.kill.bind(process);

      afterEach(() => {
        Object.defineProperty(process, 'platform', { value: platform });
      });

      const running = (controller: AbortController) =>
        runProcess(
          'node',
          ['-e', '"setTimeout(() => process.exit(7), 1000)"'],
          {
            quiet: true,
            signal: controller.signal
          }
        );

      /** Fails the kill with the error code, the process running or gone to the check after it. */
      const failKill = (code: string, gone: boolean) =>
        jest.spyOn(process, 'kill').mockImplementation((pid, signal) => {
          if (signal === 'SIGKILL' || (signal === 0 && gone)) {
            throw Object.assign(new Error(`kill ${code}`), { code });
          }
          return realKill(pid, signal);
        });

      /**
       * Aborts as on Linux and macOS, where `process.kill` kills the process and not the `taskkill` of Windows.
       * The platform changes only once the command runs, since Node reads it to choose the shell.
       */
      const abortOnPosix = (controller: AbortController) => {
        setTimeout(() => {
          if (platform === 'win32') {
            Object.defineProperty(process, 'platform', { value: 'linux' });
          }
          controller.abort();
        }, 200);
      };

      /**
       * Aborts as on Windows, where `taskkill` kills the process. The platform changes only once the command
       * runs, since Node reads it to choose the shell.
       */
      const abortOnWindows = (
        controller: AbortController,
        taskkill: (pid: number) => Promise<string | undefined>
      ) => {
        const execFile = jest
          .spyOn(childProcess, 'execFile')
          .mockImplementation(((
            _file: string,
            args: string[],
            _options: object,
            callback: (
              error: Error | null,
              stdout: string,
              stderr: string
            ) => void
          ) => {
            void taskkill(Number(args[1])).then((stderr) =>
              callback(
                stderr === undefined ? null : new Error('Command failed'),
                '',
                stderr ?? ''
              )
            );
          }) as unknown as typeof childProcess.execFile);
        setTimeout(() => {
          Object.defineProperty(process, 'platform', { value: 'win32' });
          controller.abort();
        }, 200);
        return execFile;
      };

      test('stays quiet when the process is already gone', async () => {
        failKill('ESRCH', true);
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        const controller = new AbortController();

        const promise = running(controller);
        abortOnPosix(controller);

        await expect(promise).resolves.toBe(0);
        expect(error).not.toHaveBeenCalled();
      }, 30000);

      test('still reports a process it failed to kill', async () => {
        failKill('EPERM', false);
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        const controller = new AbortController();

        const promise = running(controller);
        abortOnPosix(controller);

        await expect(promise).resolves.toBe(0);
        expect(error).toHaveBeenCalledWith(
          'Failed to kill process:',
          expect.objectContaining({ code: 'EPERM' })
        );
      }, 30000);

      test('kills the process with the ones it started on Windows', async () => {
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        const controller = new AbortController();
        let killed: number | undefined;

        const promise = running(controller);
        const execFile = abortOnWindows(controller, async (pid) => {
          killed = pid;
          realKill(pid);
          return undefined;
        });

        await expect(promise).resolves.toBe(0);
        expect(execFile).toHaveBeenCalledWith(
          'taskkill',
          ['/pid', String(killed), '/t', '/f'],
          { windowsHide: true },
          expect.any(Function)
        );
        expect(await waitForExit(killed!)).toBe(true);
        expect(error).not.toHaveBeenCalled();
      }, 30000);

      test('stays quiet when taskkill no longer finds the process', async () => {
        // Ctrl+C also stops the child itself there
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        const controller = new AbortController();

        const promise = running(controller);
        abortOnWindows(
          controller,
          async () => 'ERROR: The process "1" not found.\r\n'
        );

        await expect(promise).resolves.toBe(0);
        expect(error).not.toHaveBeenCalled();
      }, 30000);

      test('stays quiet when taskkill finds no running instance of a child', async () => {
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        const controller = new AbortController();

        const promise = running(controller);
        abortOnWindows(
          controller,
          async () =>
            'ERROR: The process with PID 2 (child process of PID 1) could not be terminated.\r\n' +
            'Reason: There is no running instance of the task.\r\n'
        );

        await expect(promise).resolves.toBe(0);
        expect(error).not.toHaveBeenCalled();
      }, 30000);

      test('stays quiet when a kill failing with any message left the process gone', async () => {
        // A localized taskkill message, once the process has exited
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        const controller = new AbortController();

        const promise = running(controller);
        abortOnWindows(controller, async (pid) => {
          realKill(pid);
          await waitForExit(pid);
          return 'FEHLER: Prozess nicht gefunden.';
        });

        await expect(promise).resolves.toBe(0);
        expect(error).not.toHaveBeenCalled();
      }, 30000);

      test('still reports a process taskkill failed to kill', async () => {
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        const controller = new AbortController();

        const promise = running(controller);
        abortOnWindows(controller, async () => 'ERROR: Access is denied.\r\n');

        await expect(promise).resolves.toBe(0);
        expect(error).toHaveBeenCalledWith(
          'Failed to kill process:',
          expect.objectContaining({ message: 'ERROR: Access is denied.' })
        );
      }, 30000);

      test('reports the failure of running taskkill itself', async () => {
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        const controller = new AbortController();

        const promise = running(controller);
        abortOnWindows(controller, async () => '');

        await expect(promise).resolves.toBe(0);
        expect(error).toHaveBeenCalledWith(
          'Failed to kill process:',
          expect.objectContaining({ message: 'Command failed' })
        );
      }, 30000);

      test('kills nothing once the process has exited', async () => {
        const kill = jest.spyOn(process, 'kill');
        const execFile = jest.spyOn(childProcess, 'execFile');
        const controller = new AbortController();

        await runProcess('node', ['-e', '"process.exit(0)"'], {
          quiet: true,
          signal: controller.signal
        });
        controller.abort();

        expect(kill).not.toHaveBeenCalled();
        expect(execFile).not.toHaveBeenCalled();
      }, 30000);
    });
  });

  describe('runProcessOutput', () => {
    test('collects the standard and error output with the exit code', async () => {
      await expect(
        runProcessOutput('node', [
          '-e',
          "\"process.stdout.write('out'); process.stderr.write('err'); process.exit(2)\""
        ])
      ).resolves.toEqual({ code: 2, stdout: 'out', stderr: 'err' });
    });
  });

  describe('assertEnv', () => {
    test('does nothing when the environment matches', () => {
      const exit = jest.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit called');
      });
      expect(() => assertEnv(appConfig.ENV, 'Wrong environment')).not.toThrow();
      expect(exit).not.toHaveBeenCalled();
    });

    test('logs the message and exits when the environment differs', () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => {});
      const exit = jest.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit called');
      });

      expect(() => assertEnv('other-env', 'Wrong environment')).toThrow(
        'process.exit called'
      );
      expect(error).toHaveBeenCalledWith('Wrong environment');
      expect(exit).toHaveBeenCalledWith(1);
    });
  });

  describe('assertEnvs', () => {
    test('does nothing when the environment is in the list', () => {
      const exit = jest.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit called');
      });
      expect(() =>
        assertEnvs(['other-env', appConfig.ENV], 'Wrong environment')
      ).not.toThrow();
      expect(exit).not.toHaveBeenCalled();
    });

    test('logs the message and exits when no environment matches', () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => {});
      const exit = jest.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit called');
      });

      expect(() =>
        assertEnvs(['other-env', 'another-env'], 'Wrong environment')
      ).toThrow('process.exit called');
      expect(error).toHaveBeenCalledWith('Wrong environment');
      expect(exit).toHaveBeenCalledWith(1);
    });

    test('exits for an empty list of environments', () => {
      jest.spyOn(console, 'error').mockImplementation(() => {});
      const exit = jest.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit called');
      });

      expect(() => assertEnvs([], 'Wrong environment')).toThrow(
        'process.exit called'
      );
      expect(exit).toHaveBeenCalledWith(1);
    });
  });

  describe('setAiDangerousActionConsent', () => {
    const consentEnv = 'PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION';
    const initialConsent = process.env[consentEnv];

    beforeEach(() => {
      delete process.env[consentEnv];
    });

    afterAll(() => {
      if (initialConsent === undefined) {
        delete process.env[consentEnv];
      } else {
        process.env[consentEnv] = initialConsent;
      }
    });

    test('gives the consent by default', () => {
      expect(databaseConfig.AI_DANGEROUS_ACTIONS_ENABLED).toBe(true);
      setAiDangerousActionConsent();
      expect(process.env[consentEnv]).toBeTruthy();
    });

    test('keeps a consent the environment already holds', () => {
      process.env[consentEnv] = 'I consent';
      setAiDangerousActionConsent(true);
      expect(process.env[consentEnv]).toBe('I consent');
    });

    test('replaces an empty consent', () => {
      process.env[consentEnv] = '';
      setAiDangerousActionConsent(true);
      expect(process.env[consentEnv]).toBeTruthy();
    });

    test('withdraws the consent when the reset is disabled', () => {
      process.env[consentEnv] = 'I consent';
      setAiDangerousActionConsent(false);
      expect(process.env[consentEnv]).toBe('');
    });
  });

  describe('isBunProcess', () => {
    test('returns false when the Bun global is not defined', () => {
      expect(isBunProcess()).toBe(false);
    });

    test('returns true when the Bun global is defined', () => {
      (globalThis as any).Bun = { version: '1.0.0' };
      try {
        expect(isBunProcess()).toBe(true);
      } finally {
        delete (globalThis as any).Bun;
      }
    });
  });

  describe('runInBun', () => {
    const spawned = (status: number | null) =>
      ({ status }) as SpawnSyncReturns<NonSharedBuffer>;

    afterEach(() => {
      jest.restoreAllMocks();
    });

    test('runs the arguments as they are, with the environment of the shell and no .env file', () => {
      const spawnSync = jest
        .spyOn(childProcess, 'spawnSync')
        .mockReturnValueOnce(spawned(0))
        .mockReturnValueOnce(spawned(3));

      const status = runInBun(['weaver.js', 'run', 'task', 'a b'], {
        PATH: '/bin'
      });

      expect(status).toBe(3);
      const [command, args, options] = spawnSync.mock.calls[1] as any[];
      expect(command).toBe('bun');
      const quoted = process.platform === 'win32';
      expect(args).toEqual(
        ['--no-env-file', 'weaver.js', 'run', 'task', 'a b'].map((arg) =>
          quoted ? `"${arg}"` : arg
        )
      );
      expect(options.env).toEqual({ PATH: '/bin' });
    });

    test('returns nothing when Bun is not installed', () => {
      const spawnSync = jest
        .spyOn(childProcess, 'spawnSync')
        .mockReturnValueOnce(spawned(127));

      expect(runInBun(['weaver.js'])).toBeUndefined();
      expect(spawnSync).toHaveBeenCalledTimes(1);
    });
  });
});
