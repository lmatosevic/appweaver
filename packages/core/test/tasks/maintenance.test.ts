import { configOverrides } from '@appweaver/common';
import { resetContext } from '@appweaver/testing';
import { define } from '../../context';
import { defineMaintenanceJob } from '../../maintenance/define-maintenance-job';
import { MaintenanceService } from '../../maintenance/maintenance-service';
import maintenance from '../../tasks/maintenance';

describe('maintenance', () => {
  let log: jest.SpyInstance;

  beforeEach(() => {
    resetContext();
    define(MaintenanceService);
    log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    defineMaintenanceJob({
      name: 'tokens',
      description: 'Deletes the expired tokens.',
      schedule: '1h',
      run: async () => 2
    });
    defineMaintenanceJob({
      name: 'audit',
      schedule: '1d',
      applies: () => false,
      run: async () => 0
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete configOverrides.MAINTENANCE_JOBS;
  });

  const run = (job?: string) =>
    maintenance.run({ args: { job }, options: {}, argv: [] });

  test('lists the jobs with their schedule without a job', async () => {
    configOverrides.MAINTENANCE_JOBS = { tokens: { schedule: '30m' } };

    await expect(run()).resolves.toBe(0);

    expect(log.mock.calls.map(([line]) => line)).toEqual([
      'audit (off)',
      'tokens (every 30m): Deletes the expired tokens.'
    ]);
  });

  test('runs a job once', async () => {
    await expect(run('tokens')).resolves.toBe(0);

    expect(log.mock.calls[0][0]).toMatch(
      /^tokens: removed 2 records in \d+ ms$/
    );
  });

  test('tells a job another instance runs', async () => {
    jest.spyOn(MaintenanceService.prototype, 'run').mockResolvedValue({
      job: 'tokens',
      ran: false,
      removed: 0,
      duration: 0
    });

    await run('tokens');

    expect(log).toHaveBeenCalledWith(
      'tokens: running in another instance, skipped'
    );
  });
});
