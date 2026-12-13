import {
  configOverrides,
  ConfigurationError,
  ErrorCode,
  LockError,
  Memory,
  Scheduler
} from '@appweaver/common';
import { resetContext } from '@appweaver/testing';
import { currentAuthUser, define, runAs } from '../../context';
import { InMemory } from '../../memory/in-memory';
import {
  defineMaintenanceJob,
  maintenanceJobs
} from '../../maintenance/define-maintenance-job';
import { MaintenanceService } from '../../maintenance/maintenance-service';

describe('maintenance-service', () => {
  let service: MaintenanceService;

  beforeEach(() => {
    resetContext();
    service = new MaintenanceService();
  });

  afterEach(async () => {
    await service.onDestroy();
    for (const key of Object.keys(configOverrides)) {
      delete configOverrides[key];
    }
    jest.useRealTimers();
  });

  const job = (name: string, schedule: string | number = '1h') => {
    const run = jest.fn(async () => 3);
    defineMaintenanceJob({ name, schedule, run });
    return run;
  };

  describe('defineMaintenanceJob', () => {
    test('registers the jobs, listed by their name', () => {
      job('zebra');
      job('alpha');

      expect(maintenanceJobs().map((entry) => entry.name)).toEqual([
        'alpha',
        'zebra'
      ]);
    });
  });

  describe('MaintenanceService', () => {
    test('runs a job at once and on every interval, until destroyed', async () => {
      jest.useFakeTimers();
      const run = job('tokens', '10m');

      service.onReady();
      await jest.advanceTimersByTimeAsync(0);
      expect(run).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(10 * 60_000);
      expect(run).toHaveBeenCalledTimes(2);

      await service.onDestroy();
      await jest.advanceTimersByTimeAsync(10 * 60_000);
      expect(run).toHaveBeenCalledTimes(2);
    });

    test('runs the scheduled runs outside the context of the call starting the service', async () => {
      const users: unknown[] = [];
      defineMaintenanceJob({
        name: 'context',
        schedule: 1000,
        run: async () => {
          users.push(currentAuthUser());
          return 0;
        }
      });

      runAs({ id: 1 } as never, () => service.onReady());
      await new Promise((resolve) => setTimeout(resolve, 1100));

      expect(users.length).toBeGreaterThanOrEqual(2);
      expect(users.slice(1)).toEqual(users.slice(1).map(() => undefined));
    });

    test('chains the timers of an interval longer than a timer can wait', async () => {
      jest.useFakeTimers();
      const run = job('archive', '30d');

      service.onReady();
      await jest.advanceTimersByTimeAsync(1000);
      expect(run).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(25 * 86_400_000);
      expect(run).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(5 * 86_400_000);
      expect(run).toHaveBeenCalledTimes(2);
    });

    test('runs a job once per interval across the instances sharing the memory', async () => {
      jest.useFakeTimers();
      define(new InMemory(), Memory);
      const run = job('tokens', '1h');
      const other = new MaintenanceService();

      try {
        service.onReady();
        await jest.advanceTimersByTimeAsync(5 * 60_000);
        other.onReady();
        await jest.advanceTimersByTimeAsync(0);
        expect(run).toHaveBeenCalledTimes(1);

        // Every hour after the first instance, the other one finding its run
        await jest.advanceTimersByTimeAsync(3 * 3_600_000);
        expect(run).toHaveBeenCalledTimes(4);

        // The other one takes over once the first one stops
        await service.onDestroy();
        await jest.advanceTimersByTimeAsync(2 * 3_600_000);
        expect(run).toHaveBeenCalledTimes(6);
      } finally {
        await other.onDestroy();
      }
    });

    test('runs a long job on every interval, its run recorded from its start', async () => {
      jest.useFakeTimers();
      define(new InMemory(), Memory);
      const run = jest.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        return 3;
      });
      defineMaintenanceJob({ name: 'tokens', schedule: '1h', run });

      service.onReady();
      await jest.advanceTimersByTimeAsync(3 * 3_600_000 + 5000);

      expect(run).toHaveBeenCalledTimes(4);
    });

    test('runs a job asked by name whatever ran it before, and refuses one that does not apply', async () => {
      define(new InMemory(), Memory);
      const run = job('tokens');
      defineMaintenanceJob({
        name: 'idle',
        schedule: '1h',
        applies: () => false,
        run: jest.fn()
      });

      await service.run('tokens');
      await service.run('tokens');

      expect(run).toHaveBeenCalledTimes(2);
      await expect(service.run('idle')).rejects.toThrow(
        'The maintenance job idle has nothing to do in this application'
      );
    });

    test('takes the schedule and the switch of the config', async () => {
      jest.useFakeTimers();
      const tokens = job('tokens', '1h');
      const audit = job('audit');
      configOverrides.MAINTENANCE_JOBS = {
        tokens: { schedule: '1m' },
        audit: { enabled: false }
      };

      service.onReady();
      await jest.advanceTimersByTimeAsync(60_000);

      expect(tokens).toHaveBeenCalledTimes(2);
      expect(audit).not.toHaveBeenCalled();
      expect(service.activeJobs().map((entry) => entry.name)).toEqual([
        'tokens'
      ]);
    });

    test('runs nothing with maintenance disabled, or a job that does not apply', async () => {
      const run = job('tokens');
      defineMaintenanceJob({
        name: 'idle',
        schedule: '1h',
        applies: () => false,
        run: jest.fn()
      });

      service.onReady();
      expect(service.activeJobs().map((entry) => entry.name)).toEqual([
        'tokens'
      ]);
      await service.onDestroy();

      configOverrides.MAINTENANCE_ENABLED = false;
      run.mockClear();
      service.onReady();
      await Promise.resolve();
      expect(run).not.toHaveBeenCalled();
    });

    test('schedules a cron job with the scheduler', async () => {
      const scheduler = {
        addJob: jest.fn(() => 'job-1'),
        startJob: jest.fn(),
        removeJob: jest.fn(async () => true)
      };
      define(scheduler, Scheduler);
      const run = job('purge', '0 3 * * *');

      service.onReady();
      expect(scheduler.addJob).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'maintenance:purge',
          cronTime: '0 3 * * *'
        })
      );
      expect(scheduler.startJob).toHaveBeenCalledWith('job-1');

      await (scheduler.addJob.mock.calls[0] as any)[0].onTick();
      await Promise.resolve();
      expect(run).toHaveBeenCalled();

      await service.onDestroy();
      expect(scheduler.removeJob).toHaveBeenCalledWith('job-1');
    });

    test.each([
      ['*/10 * * * * *', 2],
      ['0,5 * * * * *', 2],
      ['30/10 * * * * *', 2],
      ['0 */1 * * * *', 1],
      ['* * * * *', 1]
    ])(
      'runs the cron schedule %s on each tick 10 seconds apart %s times, once per tick of the cluster',
      async (cronTime, times) => {
        jest.useFakeTimers();
        define(new InMemory(), Memory);
        const scheduler = {
          addJob: jest.fn((_params: { onTick: () => void }) => 'job-1'),
          startJob: jest.fn(),
          removeJob: jest.fn(async () => true)
        };
        define(scheduler, Scheduler);
        const run = job('purge', cronTime);
        service.onReady();
        const { onTick } = scheduler.addJob.mock.calls[0][0];

        onTick();
        await jest.advanceTimersByTimeAsync(100);
        // A second instance fired by the same tick, once the run ended
        onTick();
        await jest.advanceTimersByTimeAsync(9_900);
        onTick();
        await jest.advanceTimersByTimeAsync(0);

        expect(run).toHaveBeenCalledTimes(times);
      }
    );

    test('fails on a cron schedule without a scheduler, or an interval under a second', () => {
      job('purge', '0 3 * * *');
      expect(() => service.onReady()).toThrow(ConfigurationError);

      resetContext();
      job('busy', 500);
      expect(() => service.onReady()).toThrow('is under a second');
    });

    test('runs a job holding its lock, and skips one another instance runs', async () => {
      const release = jest.fn(async () => true);
      const memory = {
        lock: jest
          .fn()
          .mockResolvedValueOnce({ release })
          .mockRejectedValueOnce(
            new LockError(ErrorCode.LockNotAcquired, 'Locked')
          )
          .mockRejectedValueOnce(new Error('Down'))
      };
      define(memory, Memory);
      const run = job('tokens');

      const result = await service.run('tokens', new Date(0));
      expect(result).toMatchObject({ job: 'tokens', ran: true, removed: 3 });
      expect(run).toHaveBeenCalledWith({ batchSize: 1000, now: new Date(0) });
      expect(memory.lock).toHaveBeenCalledWith('maintenance:tokens', {
        expireMs: 3_600_000,
        retryCount: 0
      });
      expect(release).toHaveBeenCalled();

      await expect(service.run('tokens')).resolves.toMatchObject({
        ran: false,
        removed: 0
      });
      await expect(service.run('tokens')).rejects.toThrow('Down');
    });

    test('counts nothing for a job returning no count, and fails for an unknown one', async () => {
      defineMaintenanceJob({ name: 'quiet', schedule: '1h', run: jest.fn() });

      await expect(service.run('quiet')).resolves.toMatchObject({
        removed: 0
      });
      await expect(service.run('loud')).rejects.toThrow(
        'No maintenance job loud, one of quiet'
      );
    });

    test('logs a failed run without stopping the schedule', async () => {
      jest.useFakeTimers();
      defineMaintenanceJob({
        name: 'broken',
        schedule: '1m',
        run: jest.fn(async () => {
          throw new Error('Broken');
        })
      });

      service.onReady();
      await jest.advanceTimersByTimeAsync(60_000);

      expect(service.activeJobs()).toHaveLength(1);
    });
  });
});
