import { PaymentsClient } from '../../../clients/modules/payments-client';
import { createStubClient } from '../../fixtures/stub-client';

describe('payments-client', () => {
  const createPayments = (data?: any) => {
    const stub = createStubClient({ data });
    return { stub, payments: new PaymentsClient<any>(stub.client, '/api') };
  };

  describe('setupPaymentMethod', () => {
    test('posts the gateway of the method', async () => {
      const nextAction = { type: 'confirm', clientSecret: 'seti_secret' };
      const { stub, payments } = createPayments({ nextAction });

      await expect(
        payments.setupPaymentMethod({ country: 'DE' })
      ).resolves.toEqual({ nextAction });

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/payment-methods/setup',
        params: { body: { country: 'DE' } }
      });
    });

    test('posts an empty body for the default gateway', async () => {
      const { stub, payments } = createPayments();

      await payments.setupPaymentMethod();

      expect(stub.lastCall().params.body).toEqual({});
    });
  });

  describe('setDefaultPaymentMethod', () => {
    test('posts the id of the method', async () => {
      const { stub, payments } = createPayments({ id: 'pm1' });

      await expect(payments.setDefaultPaymentMethod('pm1')).resolves.toEqual({
        id: 'pm1'
      });

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/payment-methods/{id}/default',
        params: { params: { path: { id: 'pm1' } } }
      });
    });
  });

  describe('removePaymentMethod', () => {
    test('deletes the method, keeping the other parameters of the request', async () => {
      const { stub, payments } = createPayments();

      await payments.removePaymentMethod('pm1', {
        params: { query: { trace: '1' } },
        headers: { 'x-request-id': 'r1' }
      });

      expect(stub.lastCall()).toMatchObject({
        method: 'delete',
        path: '/api/payment-methods/{id}',
        params: {
          params: { query: { trace: '1' }, path: { id: 'pm1' } },
          headers: { 'x-request-id': 'r1' }
        }
      });
    });
  });

  describe('subscribe', () => {
    test('posts the plan', async () => {
      const result = {
        subscription: { id: 's1', status: 'active' },
        nextAction: { type: 'none' }
      };
      const { stub, payments } = createPayments(result);

      await expect(
        payments.subscribe({ plan: 'pro', quantity: 2 })
      ).resolves.toEqual(result);

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/payment-subscriptions/subscribe',
        params: { body: { plan: 'pro', quantity: 2 } }
      });
    });
  });

  describe('subscribeCheckout', () => {
    test('posts the plan of the hosted page', async () => {
      const { stub, payments } = createPayments();

      await payments.subscribeCheckout({ plan: 'pro' });

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/payment-subscriptions/checkout',
        params: { body: { plan: 'pro' } }
      });
    });
  });

  describe('cancelSubscription', () => {
    test('posts when the subscription ends', async () => {
      const { stub, payments } = createPayments({ id: 's1' });

      await expect(
        payments.cancelSubscription('s1', { atPeriodEnd: false })
      ).resolves.toEqual({ id: 's1' });

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/payment-subscriptions/{id}/cancel',
        params: {
          body: { atPeriodEnd: false },
          params: { path: { id: 's1' } }
        }
      });
    });

    test('posts an empty body to cancel at the end of the period', async () => {
      const { stub, payments } = createPayments();

      await payments.cancelSubscription('s1');

      expect(stub.lastCall().params.body).toEqual({});
    });
  });

  describe('resumeSubscription', () => {
    test('posts the id of the subscription', async () => {
      const { stub, payments } = createPayments();

      await payments.resumeSubscription('s1');

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/payment-subscriptions/{id}/resume',
        params: { params: { path: { id: 's1' } } }
      });
    });
  });

  describe('changePlan', () => {
    test('posts the new plan', async () => {
      const { stub, payments } = createPayments();

      await payments.changePlan('s1', { plan: 'team' });

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/payment-subscriptions/{id}/plan',
        params: { body: { plan: 'team' }, params: { path: { id: 's1' } } }
      });
    });
  });

  describe('portal', () => {
    test('posts where the page sends the user back', async () => {
      const { stub, payments } = createPayments({ url: 'https://billing' });

      await expect(
        payments.portal({ returnUrl: 'https://app.test/account' })
      ).resolves.toEqual({ url: 'https://billing' });

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/payments/portal',
        params: { body: { returnUrl: 'https://app.test/account' } }
      });
    });

    test('posts an empty body by default', async () => {
      const { stub, payments } = createPayments();

      await payments.portal();

      expect(stub.lastCall().params.body).toEqual({});
    });
  });

  describe('refund', () => {
    test('posts the amount and the reason', async () => {
      const { stub, payments } = createPayments({ type: 'refund' });

      await expect(
        payments.refund('p1', { amount: 500, reason: 'Damaged item' })
      ).resolves.toEqual({ type: 'refund' });

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/payments/{id}/refund',
        params: {
          body: { amount: 500, reason: 'Damaged item' },
          params: { path: { id: 'p1' } }
        }
      });
    });

    test('posts an empty body to refund what is left', async () => {
      const { stub, payments } = createPayments();

      await payments.refund('p1');

      expect(stub.lastCall().params.body).toEqual({});
    });
  });

  describe('capture', () => {
    test('posts the amount to capture, all of it by default', async () => {
      const { stub, payments } = createPayments();

      await payments.capture('p1', { amount: 1000 });
      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/payments/{id}/capture',
        params: { body: { amount: 1000 }, params: { path: { id: 'p1' } } }
      });

      await payments.capture('p1');
      expect(stub.lastCall().params.body).toEqual({});
    });
  });

  describe('cancel', () => {
    test('posts the id of the payment', async () => {
      const { stub, payments } = createPayments();

      await payments.cancel('p1');

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/payments/{id}/cancel',
        params: { params: { path: { id: 'p1' } } }
      });
    });
  });

  describe('accept', () => {
    test('posts the id of the payment', async () => {
      const { stub, payments } = createPayments();

      await payments.accept('p1');

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/payments/{id}/accept',
        params: { params: { path: { id: 'p1' } } }
      });
    });
  });

  describe('sync', () => {
    test('posts the id of the payment', async () => {
      const { stub, payments } = createPayments({ status: 'succeeded' });

      await expect(payments.sync('p1')).resolves.toEqual({
        status: 'succeeded'
      });

      expect(stub.lastCall()).toMatchObject({
        method: 'post',
        path: '/api/payments/{id}/sync',
        params: { params: { path: { id: 'p1' } } }
      });
    });
  });

  describe('raw', () => {
    test('resolves the error of a failed operation without throwing', async () => {
      const error = { status: 404, code: 'RESOURCE_NOT_FOUND' };
      const stub = createStubClient({
        error,
        response: new Response(null, { status: 404 })
      });
      const payments = new PaymentsClient<any>(stub.client, '/api');

      const {
        data,
        error: problem,
        response
      } = await payments.raw.cancelSubscription('s1');

      expect(data).toBeUndefined();
      expect(problem).toEqual(error);
      expect(response.status).toBe(404);
    });
  });
});
