import { AsyncLocalStorage } from 'node:async_hooks';
import { Queue } from '@appweaver/common';
import { currentAuthUser, runAs } from '@appweaver/core';
import { ContractFactory, runner, wait } from './contract-util';

/**
 * Tests a `Queue` driver against the behavior every driver shares, with the `describe` and `test` globals of Jest,
 * Vitest or Bun. Each test gets a fresh instance, whose queues are closed after it.
 *
 * @param {string} name - The name of the driver, i.e. `BullQueue`.
 * @param {ContractFactory<Queue>} create - Creates the driver.
 */
export function testQueueContract(
  name: string,
  create: ContractFactory<Queue>
): void {
  const { describe, test, expect, beforeEach, afterEach } = runner();

  describe(`${name} implements the Queue contract`, () => {
    let queue: Queue;

    beforeEach(async () => {
      queue = await create();
    });

    afterEach(async () => {
      await queue.closeAll();
    });

    test('processes a job with a worker and reports its result', async () => {
      const processor = queue.get<{ value: number }, number>('contract-jobs');
      const completed = new Promise<number>((resolve) => {
        processor.onCompleted((_, result) => resolve(result));
      });

      processor.addWorker(async (job) => job.data.value * 2);
      await processor.sendJob({ value: 21 }, 'double');

      await expect(completed).resolves.toBe(42);
    });

    test('reports a failed job', async () => {
      const processor = queue.get('contract-failures');
      const failed = new Promise<string>((resolve) => {
        processor.onFailed((_, error) => resolve(error.message));
      });

      processor.addWorker(async () => {
        throw new Error('broken');
      });
      await processor.sendJob({}, 'fail', { attempts: 1 });

      await expect(failed).resolves.toBe('broken');
    });

    test('processes the jobs of a worker at once up to its concurrency', async () => {
      const processor = queue.get('contract-concurrency');
      let running = 0;
      let most = 0;
      let done = 0;
      const completed = new Promise<void>((resolve) => {
        processor.onCompleted(() => {
          done++;
          if (done === 6) {
            resolve();
          }
        });
      });

      processor.addWorker(
        async () => {
          running++;
          most = Math.max(most, running);
          await wait(50);
          running--;
        },
        { concurrency: 3 }
      );
      await processor.sendBulkJobs(
        Array.from({ length: 6 }, (_, index) => ({ data: { index } }))
      );

      await completed;
      expect(most).toBe(3);
    });

    test('processes a job outside of the context of its sender', async () => {
      const processor = queue.get<string, unknown>('contract-contexts');
      const marker = new AsyncLocalStorage<string>();
      const contexts: unknown[] = [];
      const completed = new Promise<void>((resolve) => {
        processor.onCompleted(() => resolve());
      });
      processor.addWorker(async () => {
        contexts.push(currentAuthUser(), marker.getStore());
      });
      await wait(20);

      // The sender starts the processing of the idle queue
      await marker.run('sender', () =>
        runAs({ id: 'sender' } as never, () => processor.sendJob('job'))
      );
      await completed;

      expect(contexts).toEqual([undefined, undefined]);
    });

    test('keeps a given job id', async () => {
      const processor = queue.get('contract-ids');

      const job = await processor.sendJob({}, 'named', {
        jobId: 'contract-job-1'
      });

      expect(job.id).toBe('contract-job-1');
    });

    test('ignores a send of a job id still in the queue', async () => {
      const processor = queue.get('contract-duplicates');
      await processor.sendJob({ value: 1 }, 'first', {
        jobId: 'contract-job-2',
        delay: 60_000
      });

      const job = await processor.sendJob({ value: 2 }, 'second', {
        jobId: 'contract-job-2'
      });

      expect(job.data).toEqual({ value: 1 });
    });

    test('closes a queue by its name', async () => {
      queue.get('contract-closed');

      await expect(queue.close('contract-closed')).resolves.toBe(true);
    });

    test('refuses a job of a closed queue', async () => {
      const processor = queue.get('contract-refused');
      await Promise.all([processor.close(), processor.close()]);

      await expect(processor.sendJob({})).rejects.toMatchObject({
        code: 'QUEUE_CLOSED'
      });
    });

    test('reports its health', async () => {
      await expect(queue.checkHealth()).resolves.toMatchObject({
        success: true
      });
    });
  });
}
