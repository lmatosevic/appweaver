import {
  LEASE_DURATION,
  leaseEnd,
  leaseFree,
  withLease
} from '../../utils/lease-util';

describe('lease-util', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  describe('leaseEnd', () => {
    test('returns the time a lease taken now runs out', () => {
      const now = new Date('2026-05-01T10:00:00.000Z');

      expect(leaseEnd(now)).toEqual(new Date('2026-05-01T10:01:00.000Z'));
      expect(leaseEnd().getTime()).toBeGreaterThan(Date.now());
    });
  });

  describe('leaseFree', () => {
    test('matches a record never taken, or one whose lease ran out', () => {
      const now = new Date('2026-05-01T10:00:00.000Z');

      expect(leaseFree(now)).toEqual({
        OR: [{ leasedUntil: null }, { leasedUntil: { lt: now } }]
      });
      expect(leaseFree().OR[1].leasedUntil.lt).toBeInstanceOf(Date);
    });
  });

  describe('withLease', () => {
    test('renews the lease while the handler runs, and no longer once it returned', async () => {
      jest.useFakeTimers();
      const renew = jest.fn(async (_until: Date) => undefined);
      let finish: (value: string) => void = () => undefined;

      const result = withLease(
        renew,
        () => new Promise<string>((resolve) => (finish = resolve))
      );
      await jest.advanceTimersByTimeAsync(LEASE_DURATION);

      expect(renew).toHaveBeenCalledTimes(3);
      expect(renew.mock.calls[0][0].getTime()).toBe(
        Date.now() - LEASE_DURATION + LEASE_DURATION / 3 + LEASE_DURATION
      );
      finish('done');
      await expect(result).resolves.toBe('done');
      await jest.advanceTimersByTimeAsync(LEASE_DURATION);
      expect(renew).toHaveBeenCalledTimes(3);
    });

    test('waits for a renewal on its way before it returns, so it cannot follow the release of the record', async () => {
      jest.useFakeTimers();
      const order: string[] = [];
      let finish: () => void = () => undefined;
      const renew = jest.fn(
        () =>
          new Promise<void>((resolve) =>
            setTimeout(() => {
              order.push('renewed');
              resolve();
            }, 500)
          )
      );

      const result = withLease(
        renew,
        () => new Promise<void>((resolve) => (finish = resolve))
      ).then(() => order.push('returned'));
      await jest.advanceTimersByTimeAsync(LEASE_DURATION / 3);
      finish();
      await jest.advanceTimersByTimeAsync(1000);
      await result;

      expect(order).toEqual(['renewed', 'returned']);
    });

    test('throws the error of the handler, and leaves a failed renewal to the next one', async () => {
      jest.useFakeTimers();
      const renew = jest.fn().mockRejectedValue(new Error('database down'));
      let fail: (error: Error) => void = () => undefined;

      const result = withLease(
        renew,
        () => new Promise<void>((_resolve, reject) => (fail = reject))
      );
      const failed = result.catch((e: Error) => e.message);
      await jest.advanceTimersByTimeAsync(LEASE_DURATION);
      fail(new Error('handler failed'));

      await expect(failed).resolves.toBe('handler failed');
      expect(renew).toHaveBeenCalledTimes(3);
    });
  });
});
