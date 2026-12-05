import { define } from '@appweaver/core';
import { resetContext } from '@appweaver/testing';
import { SubscriptionsService } from '../../service/subscriptions-service';
import task from '../../tasks/payments-sync-plans';

describe('payments-sync-plans', () => {
  let log: jest.SpyInstance;

  beforeEach(() => {
    resetContext();
    log = jest.spyOn(console, 'log').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(() => {
    resetContext();
  });

  test('reads the plans of a gateway and prints them', async () => {
    const syncPlans = jest.fn(async () => [
      {
        provider: 'stripe',
        key: 'pro',
        amount: 1000,
        currency: 'USD',
        interval: 'month',
        intervalCount: 1,
        active: true
      },
      {
        provider: 'stripe',
        key: 'old',
        amount: 500,
        currency: 'EUR',
        interval: 'year',
        intervalCount: 2,
        active: false
      }
    ]);
    define({ syncPlans }, SubscriptionsService);

    await expect(
      task.run({ args: { gateway: 'stripe' }, options: {}, argv: [] })
    ).resolves.toBe(0);

    expect(syncPlans).toHaveBeenCalledWith('stripe');
    expect(log.mock.calls.map(([line]) => line)).toEqual([
      'stripe pro: 1000 USD every 1 month',
      'stripe old: 500 EUR every 2 year (inactive)',
      '2 plans read'
    ]);
  });

  test('reads the plans of every gateway without a name', async () => {
    const syncPlans = jest.fn(async () => []);
    define({ syncPlans }, SubscriptionsService);

    await task.run({ args: { gateway: undefined }, options: {}, argv: [] });

    expect(syncPlans).toHaveBeenCalledWith(undefined);
    expect(log).toHaveBeenCalledWith('0 plans read');
  });
});
