import {
  Database,
  MaintenanceJob,
  SecurityStore,
  SessionStore,
  TimeSeries
} from '@appweaver/common';
import { define, maintenanceJobs } from '@appweaver/core';
import { createDatabaseStub, resetContext } from '@appweaver/testing';
import { AuditService } from '../../audit/audit-service';
import { createModel } from '../../factory/create-model';
import { defineDataMaintenanceJobs } from '../../maintenance/maintenance-jobs';
import { FileProcessingService } from '../../storage/file-processing-service';
import { FileService } from '../../storage/file-service';

describe('maintenance-jobs', () => {
  const now = new Date('2026-12-01T00:00:00.000Z');
  const context = { batchSize: 2, now };

  let jobs: Record<string, MaintenanceJob>;

  beforeEach(() => {
    resetContext();
    defineDataMaintenanceJobs();
    jobs = Object.fromEntries(maintenanceJobs().map((job) => [job.name, job]));
  });

  describe('defineDataMaintenanceJobs', () => {
    test('registers the jobs of the data module', () => {
      expect(Object.keys(jobs)).toEqual([
        'auditRetention',
        'authSessions',
        'fileProcessing',
        'fileVersionsPrune',
        'oneTimeTokens',
        'softDeletePurge',
        'timeseriesRetention'
      ]);
      for (const job of Object.values(jobs)) {
        expect(job.applies!()).toBe(false);
      }
    });

    test('deletes the expired audit log entries and file versions', async () => {
      const audit = {
        hasRetention: () => true,
        purge: jest.fn(async () => 4)
      };
      const files = {
        hasExpiringVersions: () => true,
        pruneExpiredVersions: jest.fn(async () => 1)
      };
      define(audit, AuditService);
      define(files, FileService);

      expect(jobs.auditRetention.applies!()).toBe(true);
      await expect(jobs.auditRetention.run(context)).resolves.toBe(4);
      expect(audit.purge).toHaveBeenCalledWith(now, 2);
      expect(jobs.fileVersionsPrune.applies!()).toBe(true);
      await expect(jobs.fileVersionsPrune.run(context)).resolves.toBe(1);
      expect(files.pruneExpiredVersions).toHaveBeenCalledWith(now, 2);
    });

    test('sends the files left unprocessed to the queue again', async () => {
      const processing = {
        hasBackgroundFields: jest.fn().mockReturnValue(true),
        canDefer: jest.fn().mockReturnValue(true),
        recover: jest.fn(async () => 3)
      };
      define(processing, FileProcessingService);

      expect(jobs.fileProcessing.applies!()).toBe(true);
      await expect(jobs.fileProcessing.run(context)).resolves.toBe(3);
      expect(processing.recover).toHaveBeenCalledWith(now, 2);

      processing.canDefer.mockReturnValue(false);
      expect(jobs.fileProcessing.applies!()).toBe(false);

      processing.hasBackgroundFields.mockReturnValue(false);
      processing.canDefer.mockClear();
      expect(jobs.fileProcessing.applies!()).toBe(false);
      expect(processing.canDefer).not.toHaveBeenCalled();
    });

    test('deletes the expired points and tokens of the providers keeping them', async () => {
      const series = {
        hasRetention: () => true,
        purge: jest.fn(async () => 7)
      };
      const tokens = { deleteExpiredTokens: jest.fn(async () => 5) };
      define(series, TimeSeries);
      define(tokens, SecurityStore);
      createModel({ name: 'OneTimeToken' });

      expect(jobs.timeseriesRetention.applies!()).toBe(true);
      await expect(jobs.timeseriesRetention.run(context)).resolves.toBe(7);
      expect(series.purge).toHaveBeenCalledWith(now, 2);
      expect(jobs.oneTimeTokens.applies!()).toBe(true);
      await expect(jobs.oneTimeTokens.run(context)).resolves.toBe(5);
      expect(tokens.deleteExpiredTokens).toHaveBeenCalledWith(now, 2);
    });

    test('skips the one-time tokens of an application without their model', () => {
      define({ deleteExpiredTokens: jest.fn() }, SecurityStore);

      expect(jobs.oneTimeTokens.applies!()).toBe(false);
    });

    test('deletes the expired sessions of the store keeping them in the database', async () => {
      const sessions = { deleteExpiredSessions: jest.fn(async () => 6) };
      define(sessions, SessionStore);
      createModel({ name: 'AuthSession' });

      expect(jobs.authSessions.applies!()).toBe(true);
      await expect(jobs.authSessions.run(context)).resolves.toBe(6);
      expect(sessions.deleteExpiredSessions).toHaveBeenCalledWith(now, 2);
    });

    test('skips the sessions of an application without their model, or kept in the memory', () => {
      define({ deleteExpiredSessions: jest.fn() }, SessionStore);

      expect(jobs.authSessions.applies!()).toBe(false);

      resetContext();
      defineDataMaintenanceJobs();
      define({ start: jest.fn(), update: jest.fn() }, SessionStore);
      createModel({ name: 'AuthSession' });

      expect(
        maintenanceJobs().find(({ name }) => name === 'authSessions')!
          .applies!()
      ).toBe(false);
    });

    test('removes the records soft deleted before the purgeAfter of their model, in batches', async () => {
      const db = createDatabaseStub(['Note']);
      define(db.database, Database as any);
      createModel({ name: 'Note', softDelete: { purgeAfter: '30d' } });
      createModel({ name: 'Kept', softDelete: true });
      let calls = 0;
      db.setResult('Note', 'findMany', () =>
        calls++ === 0 ? [{ id: 1 }, { id: 2 }] : [{ id: 3 }]
      );
      db.setResult('Note', 'deleteMany', (args: any) => ({
        count: args.where.id.in.length
      }));

      expect(jobs.softDeletePurge.applies!()).toBe(true);
      await expect(jobs.softDeletePurge.run(context)).resolves.toBe(3);
      expect(db.lastQuery('findMany').args).toEqual({
        where: { deletedAt: { lt: new Date('2026-11-01T00:00:00.000Z') } },
        select: { id: true },
        take: 2
      });
    });

    test('deletes the files of the purged records', async () => {
      const db = createDatabaseStub(['Note', 'Plain']);
      define(db.database, Database as any);
      const files = { deleteResourcesFiles: jest.fn(async () => []) };
      define(files, FileService);
      createModel({
        name: 'Note',
        softDelete: { purgeAfter: '30d' },
        files: { attachment: { mimeType: 'text/plain' } }
      });
      createModel({ name: 'Plain', softDelete: { purgeAfter: '30d' } });
      db.setResult('Note', 'findMany', [{ id: 1 }, { id: 2 }]);
      db.setResult('Note', 'deleteMany', { count: 2 });
      db.setResult('Plain', 'findMany', [{ id: 9 }]);
      db.setResult('Plain', 'deleteMany', { count: 1 });

      await expect(
        jobs.softDeletePurge.run({ ...context, batchSize: 5 })
      ).resolves.toBe(3);
      expect(files.deleteResourcesFiles).toHaveBeenCalledTimes(1);
      expect(files.deleteResourcesFiles).toHaveBeenCalledWith('Note', [1, 2]);
    });

    test('removes nothing without a record to purge', async () => {
      const db = createDatabaseStub(['Note']);
      define(db.database, Database as any);
      createModel({ name: 'Note', softDelete: { purgeAfter: 1000 } });
      db.setResult('Note', 'findMany', []);

      await expect(jobs.softDeletePurge.run(context)).resolves.toBe(0);
    });
  });
});
