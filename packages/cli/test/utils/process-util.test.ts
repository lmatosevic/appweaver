// fkill is an ESM only package that cannot be loaded by the CommonJS test
// runtime, so process killing is stubbed and asserted through the mock.
jest.mock('fkill', () => ({
  __esModule: true,
  default: jest.fn(async (pid: number) => {
    try {
      // Windows has no exec, the command runs as a child of the shell, so kill
      // the tree the way fkill does
      if (process.platform === 'win32') {
        const { execSync } =
          jest.requireActual<typeof import('node:child_process')>(
            'node:child_process'
          );
        execSync(`taskkill /pid ${pid} /t /f`, { stdio: 'ignore' });
      } else {
        process.kill(pid);
      }
    } catch {
      // the process already exited
    }
  })
}));

import childProcess, { type SpawnSyncReturns } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import fkill from 'fkill';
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

    test('kills the running process and resolves with 0 on abort', async () => {
      const controller = new AbortController();

      const promise = runProcess(
        'node',
        ['-e', '"setTimeout(() => process.exit(7), 1000)"'],
        { quiet: true, signal: controller.signal }
      );

      setTimeout(() => controller.abort(), 200);

      await expect(promise).resolves.toBe(0);
      expect(fkill).toHaveBeenCalledWith(expect.any(Number), {
        force: true,
        tree: true
      });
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
      const running = (controller: AbortController) =>
        runProcess(
          'node',
          ['-e', '"setTimeout(() => process.exit(7), 1000)"'],
          {
            quiet: true,
            signal: controller.signal
          }
        );

      const failKill = (reason: string) =>
        jest
          .mocked(fkill)
          .mockRejectedValueOnce(
            new AggregateError(
              [`Killing process 1 failed: ${reason}`],
              'Failed to kill processes'
            )
          );

      test('stays quiet when the process is already gone', async () => {
        // As on Windows, where Ctrl+C also stops the child itself
        failKill("Process doesn't exist");
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        const controller = new AbortController();

        const promise = running(controller);
        setTimeout(() => controller.abort(), 200);

        await expect(promise).resolves.toBe(0);
        expect(error).not.toHaveBeenCalled();
      }, 30000);

      test('stays quiet when taskkill no longer finds the process', async () => {
        // The process exited between the existence check of fkill and taskkill
        failKill('ERROR: The process "1" not found.');
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        const controller = new AbortController();

        const promise = running(controller);
        setTimeout(() => controller.abort(), 200);

        await expect(promise).resolves.toBe(0);
        expect(error).not.toHaveBeenCalled();
      }, 30000);

      test('stays quiet when a kill failing with any message left the process gone', async () => {
        // A localized taskkill message, once the process has exited
        const killTree = jest.mocked(fkill).getMockImplementation()!;
        jest.mocked(fkill).mockImplementationOnce(async (pid, options) => {
          await killTree(pid, options);
          await waitForExit(pid as number);
          throw new AggregateError(
            ['Killing process 1 failed: FEHLER: Prozess nicht gefunden.'],
            'Failed to kill processes'
          );
        });
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        const controller = new AbortController();

        const promise = running(controller);
        setTimeout(() => controller.abort(), 200);

        await expect(promise).resolves.toBe(0);
        expect(error).not.toHaveBeenCalled();
      }, 30000);

      test('still reports a process it failed to kill', async () => {
        failKill('Access is denied');
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        const controller = new AbortController();

        const promise = running(controller);
        setTimeout(() => controller.abort(), 200);

        await expect(promise).resolves.toBe(0);
        expect(error).toHaveBeenCalledWith(
          'Failed to kill process:',
          expect.any(AggregateError)
        );
      }, 30000);

      test('kills nothing once the process has exited', async () => {
        const controller = new AbortController();

        await runProcess('node', ['-e', '"process.exit(0)"'], {
          quiet: true,
          signal: controller.signal
        });
        jest.mocked(fkill).mockClear();
        controller.abort();

        expect(fkill).not.toHaveBeenCalled();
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
