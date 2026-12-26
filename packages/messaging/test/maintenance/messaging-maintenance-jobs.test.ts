import { configOverrides, MaintenanceJob } from '@appweaver/common';
import { define, maintenanceJobs } from '@appweaver/core';
import { context } from '@appweaver/core/internal';
import { resetContext } from '@appweaver/testing';
import { MessagingInbox } from '../../inbox/messaging-inbox';
import { defineMessagingMaintenanceJobs } from '../../maintenance/messaging-maintenance-jobs';
import {
  clearMessagingOverrides,
  MemoryTable
} from '../fixtures/messaging-app';

describe('messaging-maintenance-jobs', () => {
  const now = new Date('2026-12-01T00:00:00.000Z');
  const run = { batchSize: 50, now };

  let jobs: Record<string, MaintenanceJob>;

  const useJobs = (overrides: Record<string, unknown> = {}) => {
    resetContext();
    clearMessagingOverrides();
    Object.assign(configOverrides, overrides);
    defineMessagingMaintenanceJobs();
    jobs = Object.fromEntries(maintenanceJobs().map((job) => [job.name, job]));
  };

  const useInbox = (enabled: boolean = true) => {
    const inbox = {
      enabled: jest.fn(() => enabled),
      poll: jest.fn(async () => 3),
      redeliver: jest.fn(async () => 2),
      prune: jest.fn(async () => 4)
    };
    define(inbox as never, MessagingInbox);
    return inbox;
  };

  beforeEach(() => useJobs());

  afterAll(() => {
    clearMessagingOverrides();
    resetContext();
  });

  describe('defineMessagingMaintenanceJobs', () => {
    test('registers the jobs of the module with the intervals of the config', () => {
      useJobs({ MESSAGING_POLLING_INTERVAL: '30s' });

      expect(
        Object.values(jobs)
          .map((job) => [job.name, job.schedule])
          .sort()
      ).toEqual([
        ['messagingPoll', 30000],
        ['messagingRedeliver', 30000],
        ['messagingRetention', '1h'],
        ['messagingSentHistoryRetention', '1h']
      ]);
      for (const job of Object.values(jobs)) {
        expect(job.description).toMatch(/\.$/);
      }
    });

    test('runs no job without the stored inbox', () => {
      for (const job of Object.values(jobs)) {
        expect(job.applies!()).toBe(false);
      }

      useInbox(false);
      for (const job of Object.values(jobs)) {
        expect(job.applies!()).toBe(false);
      }
    });

    test('runs the jobs of the inbox', async () => {
      const inbox = useInbox();

      for (const name of [
        'messagingPoll',
        'messagingRedeliver',
        'messagingRetention'
      ]) {
        expect(jobs[name].applies!()).toBe(true);
      }
      await expect(jobs.messagingPoll.run(run)).resolves.toBe(3);
      await expect(jobs.messagingRedeliver.run(run)).resolves.toBe(2);
      await expect(jobs.messagingRetention.run(run)).resolves.toBe(4);

      expect(inbox.poll).toHaveBeenCalledTimes(1);
      expect(inbox.redeliver).toHaveBeenCalledWith(now, 50);
      expect(inbox.prune).toHaveBeenCalledWith(now);
    });

    test('prunes the sent messages with their table', async () => {
      const table = new MemoryTable('OutboundMessage');
      context.resource.services.set('OutboundMessage', {
        client: table
      } as never);
      await table.create({ data: { channel: 'gone', toAddress: 'a' } });
      table.rows[0].createdAt = new Date('2026-10-01T00:00:00.000Z');

      expect(jobs.messagingSentHistoryRetention.applies!()).toBe(true);
      await expect(jobs.messagingSentHistoryRetention.run(run)).resolves.toBe(
        1
      );
      expect(table.rows).toEqual([]);
    });

    test('polls only in an instance receiving the messages, and prunes only with a retention', () => {
      useJobs({
        MESSAGING_RECEIVE_ENABLED: false,
        MESSAGING_INBOX_RETENTION: 0
      });
      useInbox();

      expect(jobs.messagingPoll.applies!()).toBe(false);
      expect(jobs.messagingRedeliver.applies!()).toBe(true);
      expect(jobs.messagingRetention.applies!()).toBe(false);
    });
  });
});
