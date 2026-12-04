jest.mock('../../run/run-task', () => ({
  listTasks: jest.fn(async () => 'Tasks:'),
  listTaskEntries: jest.fn(async () => ({ tasks: [], failed: [] })),
  runTask: jest.fn(async () => 3)
}));

import { Command } from 'commander';
import {
  TaskError,
  listTaskEntries,
  listTasks,
  runCommand,
  runTask
} from '../../run';

/** Parses the arguments of `weaver run`, resolving the exit code. */
async function weaverRun(...args: string[]): Promise<number> {
  const program = new Command('weaver');
  runCommand(program);
  return new Promise((resolve) => {
    jest
      .spyOn(process, 'exit')
      .mockImplementation(((code: number) => resolve(code)) as never);
    void program.parseAsync(['run', ...args], { from: 'user' });
  });
}

describe('run-command', () => {
  let log: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  describe('runCommand', () => {
    test('lists the tasks without a task', async () => {
      expect(await weaverRun()).toBe(0);
      expect(listTasks).toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith('Tasks:');
    });

    test('lists the tasks as JSON with --json', async () => {
      expect(await weaverRun('--json')).toBe(0);
      expect(listTaskEntries).toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith('{"tasks":[],"failed":[]}');
    });

    test('writes what the task files print to stderr with --json', async () => {
      jest.mocked(listTaskEntries).mockImplementationOnce(async () => {
        console.log('Loading the tasks');
        return { tasks: [], failed: [] };
      });

      expect(await weaverRun('--json')).toBe(0);
      // The mocked process.exit returns, so the listing goes on after the JSON
      expect(log.mock.calls[0]).toEqual(['{"tasks":[],"failed":[]}']);
      expect(error).toHaveBeenCalledWith('Loading the tasks');
    });

    test('refuses --json before a task, an option of the task going after it', async () => {
      expect(await weaverRun('--json', 'report')).toBe(1);
      expect(runTask).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('goes after its name')
      );
    });

    test('passes --json after the task on to the task', async () => {
      expect(await weaverRun('report', '--json')).toBe(3);
      expect(runTask).toHaveBeenCalledWith('report', ['--json']);
      expect(listTaskEntries).not.toHaveBeenCalled();
    });

    test('runs a task named list', async () => {
      expect(await weaverRun('list')).toBe(3);
      expect(runTask).toHaveBeenCalledWith('list', []);
      expect(listTasks).not.toHaveBeenCalled();
    });

    test('runs a task with the options after it, exiting with its code', async () => {
      expect(await weaverRun('report', '2026-10', '--help', '-v')).toBe(3);
      expect(runTask).toHaveBeenCalledWith('report', [
        '2026-10',
        '--help',
        '-v'
      ]);
    });

    test('reports a task not found by its message alone', async () => {
      jest
        .mocked(runTask)
        .mockRejectedValueOnce(new TaskError('No task report'));

      expect(await weaverRun('report')).toBe(1);
      expect(error).toHaveBeenCalledWith('No task report');
    });

    test('reports a failed task with its error', async () => {
      const failure = new Error('Broken');
      jest.mocked(runTask).mockRejectedValueOnce(failure);

      expect(await weaverRun('report')).toBe(1);
      expect(error).toHaveBeenCalledWith('Task failed', failure);
    });
  });
});
