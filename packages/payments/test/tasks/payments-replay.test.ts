import { createLogger } from '@appweaver/common';
import { resetContext } from '@appweaver/testing';
import { onFakePaymentEvent } from '../../gateway/fake-gateway';
import task from '../../tasks/payments-replay';
import {
  clearPaymentOverrides,
  PaymentsApp,
  usePayments
} from '../fixtures/payments-app';

const logger = createLogger('payments');

describe('payments-replay', () => {
  let app: PaymentsApp;
  let log: jest.SpyInstance;
  let error: jest.SpyInstance;

  /** A paid payment whose webhook event failed for good. */
  const failedEvent = async () => {
    onFakePaymentEvent(undefined);
    const { payment } = await app.payments.createPayment({ amount: 1000 });
    await app.gateway.confirmPayment(payment.providerPaymentId!);
    const { body, headers } = app.gateway.signWebhook(
      app.gateway.events.at(-1)!
    );
    const record = (await app.events.receiveWebhook('fake', body, headers))!;
    jest
      .spyOn(app.gateway, 'getPayment')
      .mockRejectedValueOnce(new Error('gateway down'));
    await app.queue.run();
    return record.id;
  };

  beforeEach(async () => {
    jest.spyOn(logger, 'error').mockImplementation();
    log = jest.spyOn(console, 'log').mockImplementation();
    error = jest.spyOn(console, 'error').mockImplementation();
    app = await usePayments({ PAYMENTS_WEBHOOKS_MAX_ATTEMPTS: 1 });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    clearPaymentOverrides();
  });

  afterAll(() => {
    resetContext();
  });

  test('processes every failed event again', async () => {
    const id = await failedEvent();
    expect(app.tables.PaymentWebhookEvent.one()).toMatchObject({
      status: 'failed'
    });

    await expect(
      task.run({ args: { id: undefined }, options: {}, argv: [] })
    ).resolves.toBe(0);

    expect(app.tables.Payment.one()).toMatchObject({ status: 'succeeded' });
    expect(log.mock.calls.map(([line]) => line)).toEqual([
      `${id} payment.succeeded: processed`,
      '1 of 1 events processed'
    ]);
  });

  test('processes one event, and fails for the one that cannot be', async () => {
    const id = await failedEvent();

    await expect(
      task.run({ args: { id: 'none' }, options: {}, argv: [] })
    ).resolves.toBe(1);
    expect(error).toHaveBeenCalledWith(
      "none: No webhook event 'none' to replay"
    );
    expect(log).toHaveBeenCalledWith('0 of 1 events processed');

    await expect(
      task.run({ args: { id }, options: {}, argv: [] })
    ).resolves.toBe(0);
    expect(app.tables.PaymentWebhookEvent.one()).toMatchObject({
      status: 'processed'
    });
  });
});
