import fastifySwagger from '@fastify/swagger';
import { configOverrides, createLogger } from '@appweaver/common';
import { context } from '@appweaver/core/internal';
import { resetContext } from '@appweaver/testing';
import { createRoutes, Server } from '@appweaver/web';
import {
  FakePaymentGateway,
  onFakePaymentEvent
} from '../../gateway/fake-gateway';
import { registerPaymentGateway } from '../../gateway/gateway-registry';
import {
  admin,
  authHeader,
  clearPaymentOverrides,
  otherUser,
  PaymentsApp,
  startPaymentsServer,
  usePayments,
  user
} from '../fixtures/payments-app';

// The routes of the records are the resource routes of the web module, tested there
jest.mock('@appweaver/web', () => ({
  ...jest.requireActual('@appweaver/web'),
  createRoutes: jest.fn()
}));

const logger = createLogger('payments');

class OtherGateway extends FakePaymentGateway {}

describe('payment-routes', () => {
  let app: PaymentsApp;
  let server: Server;

  const start = async (overrides: Record<string, unknown> = {}) => {
    app = await usePayments({ PAYMENTS_ROUTES_ENABLED: true, ...overrides });
    server = await startPaymentsServer();
  };

  const post = (url: string, authUser?: object, payload?: object) =>
    server.inject({
      method: 'POST',
      url,
      headers: authUser ? authHeader(authUser) : {},
      payload
    });

  /** A plan, and a card saved by the user. */
  const withPlan = async () => {
    app.gateway.addPrice({ id: 'price_pro', key: 'pro', name: 'Pro' });
    app.gateway.addPrice({ id: 'price_team', key: 'team', amount: 4000 });
    await app.subscriptions.syncPlans();
    const customer = await app.payments.ensureCustomer({
      userId: user.id,
      email: user.email
    });
    await app.gateway.attachPaymentMethod(customer.providerCustomerId);
    await app.settle();
    return app.tables.PaymentMethod.one()!;
  };

  beforeEach(() => {
    jest.spyOn(logger, 'warn').mockImplementation();
    jest.spyOn(logger, 'error').mockImplementation();
    jest.mocked(createRoutes).mockClear();
  });

  afterEach(async () => {
    await server?.close();
    jest.restoreAllMocks();
    clearPaymentOverrides();
    delete configOverrides.APP_ENV;
    registerPaymentGateway('other', undefined);
  });

  afterAll(() => {
    resetContext();
  });

  describe('POST /payments/webhooks/:gateway', () => {
    const paidEvent = async () => {
      onFakePaymentEvent(undefined);
      const { payment } = await app.payments.createPayment({ amount: 1000 });
      await app.gateway.confirmPayment(payment.providerPaymentId!);
      return app.gateway.events.at(-1)!;
    };

    test('stores a signed event and answers before it is processed', async () => {
      await start({ PAYMENTS_ROUTES_ENABLED: false });
      const { body, headers } = app.gateway.signWebhook(await paidEvent());

      const response = await server.inject({
        method: 'POST',
        url: '/payments/webhooks/fake',
        headers,
        payload: body
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ received: true });
      expect(app.tables.PaymentWebhookEvent.one()).toMatchObject({
        status: 'received'
      });
      expect(app.tables.Payment.one()).toMatchObject({ status: 'pending' });

      await app.queue.run();
      expect(app.tables.Payment.one()).toMatchObject({ status: 'succeeded' });
    });

    test('verifies the signature over the bytes of any content type', async () => {
      await start();
      const { body, headers } = app.gateway.signWebhook(await paidEvent());

      const response = await server.inject({
        method: 'POST',
        url: '/payments/webhooks/fake',
        headers: { ...headers, 'content-type': 'text/plain' },
        payload: body
      });

      expect(response.statusCode).toBe(200);
    });

    test('refuses a wrong signature, a missing body and an unknown gateway', async () => {
      await start();
      const { body, headers } = app.gateway.signWebhook(await paidEvent());

      const tampered = await server.inject({
        method: 'POST',
        url: '/payments/webhooks/fake',
        headers,
        payload: Buffer.concat([body, Buffer.from(' ')])
      });
      const empty = await server.inject({
        method: 'POST',
        url: '/payments/webhooks/fake'
      });
      const unknown = await server.inject({
        method: 'POST',
        url: '/payments/webhooks/missing',
        headers,
        payload: body
      });

      expect(tampered.statusCode).toBe(400);
      expect(tampered.json()).toMatchObject({
        code: 'PAYMENT_WEBHOOK_INVALID'
      });
      expect(empty.statusCode).toBe(400);
      expect(unknown.statusCode).toBe(404);
      expect(app.tables.PaymentWebhookEvent.rows).toHaveLength(0);
    });

    test('refuses a body above the limit', async () => {
      await start({ PAYMENTS_WEBHOOKS_BODY_MAX_SIZE: 100 });

      const response = await server.inject({
        method: 'POST',
        url: '/payments/webhooks/fake',
        headers: { 'content-type': 'application/json' },
        payload: Buffer.alloc(200, 'a')
      });

      expect(response.statusCode).toBe(413);
    });
  });

  describe('GET /payments/return/:id', () => {
    test('reads the payment and sends the customer to the success URL', async () => {
      await start({ PAYMENTS_SUCCESS_URL: 'https://shop.test/thanks?order=7' });
      const { payment } = await app.payments.createCheckout({ amount: 500 });
      onFakePaymentEvent(undefined);
      await app.gateway.completeCheckout(payment.providerCheckoutId!);

      const response = await server.inject({
        method: 'GET',
        url: `/payments/return/${payment.id}`
      });

      expect(response.statusCode).toBe(302);
      expect(response.headers.location).toBe(
        `https://shop.test/thanks?order=7&paymentId=${payment.id}&status=succeeded`
      );
      expect(app.tables.Payment.one()).toMatchObject({ status: 'succeeded' });
    });

    test('sends the customer of an unpaid or unknown payment to the cancel URL', async () => {
      await start({
        PAYMENTS_SUCCESS_URL: 'https://shop.test/thanks',
        PAYMENTS_CANCEL_URL: 'https://shop.test/cart'
      });
      const { payment } = await app.payments.createCheckout({ amount: 500 });

      const unpaid = await server.inject({
        method: 'GET',
        url: `/payments/return/${payment.id}`
      });
      const unknown = await server.inject({
        method: 'GET',
        url: '/payments/return/none'
      });

      expect(unpaid.headers.location).toBe(
        `https://shop.test/cart?paymentId=${payment.id}&status=pending`
      );
      expect(unknown.headers.location).toBe(
        'https://shop.test/cart?paymentId=none&status=unknown'
      );
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ payment: 'none' }),
        'Returned payment not read'
      );
    });

    test('falls back to the address of the application', async () => {
      await start();

      const response = await server.inject({
        method: 'GET',
        url: '/payments/return/none'
      });

      expect(response.headers.location).toMatch(
        /^http:\/\/localhost:\d+\/\?paymentId=none&status=unknown$/
      );
    });
  });

  describe('GET /payments/fake/checkout/:gateway/:id', () => {
    test('shows the page of a checkout, then pays it', async () => {
      await start();
      const { payment, nextAction } = await app.payments.createCheckout({
        amount: 500,
        currency: 'EUR',
        description: 'Order <7>'
      });
      const url = new URL((nextAction as { url: string }).url);

      const page = await server.inject({ method: 'GET', url: url.pathname });
      expect(page.statusCode).toBe(200);
      expect(page.headers['content-type']).toContain('text/html');
      expect(page.body).toContain('Order &lt;7&gt;');
      expect(page.body).toContain('500 EUR');

      const paid = await server.inject({
        method: 'GET',
        url: `${url.pathname}?outcome=pay`
      });
      await app.settle();

      expect(paid.statusCode).toBe(302);
      expect(paid.headers.location).toBe(app.payments.returnUrl(payment.id));
      expect(app.tables.Payment.one()).toMatchObject({ status: 'succeeded' });
    });

    test('leaves a checkout unpaid', async () => {
      await start({ PAYMENTS_CANCEL_URL: 'https://shop.test/cart' });
      const { payment, nextAction } = await app.payments.createCheckout({
        amount: 500
      });
      const url = new URL((nextAction as { url: string }).url);

      const response = await server.inject({
        method: 'GET',
        url: `${url.pathname}?outcome=cancel`
      });
      await app.settle();

      expect(response.statusCode).toBe(302);
      expect(app.tables.Payment.one({ id: payment.id })).toMatchObject({
        status: 'canceled'
      });
    });

    test('shows the plan of a subscription checkout', async () => {
      await start();
      await withPlan();
      const { nextAction } = await app.subscriptions.createCheckout({
        userId: user.id,
        plan: 'pro'
      });

      const page = await server.inject({
        method: 'GET',
        url: new URL((nextAction as { url: string }).url).pathname
      });

      expect(page.body).toContain('<p>price_pro</p><p></p>');
    });

    test('answers 404 for a gateway that is not a fake one', async () => {
      registerPaymentGateway('other', OtherGateway);
      await start({ PAYMENTS_GATEWAYS: { other: {} } });
      jest
        .spyOn(app.payments, 'gateway')
        .mockResolvedValue({} as FakePaymentGateway);

      const other = await server.inject({
        method: 'GET',
        url: '/payments/fake/checkout/other/cs_1'
      });
      const missing = await server.inject({
        method: 'GET',
        url: '/payments/fake/checkout/missing/cs_1'
      });

      expect(other.statusCode).toBe(404);
      expect(missing.statusCode).toBe(404);
    });

    test('is not registered in production', async () => {
      app = await usePayments();
      configOverrides.APP_ENV = 'prod';
      server = await startPaymentsServer();

      const response = await server.inject({
        method: 'GET',
        url: '/payments/fake/checkout/fake/cs_1'
      });

      expect(response.statusCode).toBe(404);
    });
  });

  describe('registerPaymentRoutes', () => {
    test('registers the routes of the API only when they are enabled', async () => {
      await start({ PAYMENTS_ROUTES_ENABLED: false });

      const response = await post('/api/payment-methods/setup', user, {});

      expect(response.statusCode).toBe(404);
      expect(createRoutes).not.toHaveBeenCalled();
    });

    test('defines the read routes of the records the application left out', async () => {
      app = await usePayments({ PAYMENTS_ROUTES_ENABLED: true });
      context.resource.routes.set('PaymentPlan', {} as never);
      server = await startPaymentsServer();

      expect(
        jest.mocked(createRoutes).mock.calls.map(([config]) => config)
      ).toEqual(
        [
          'Payment',
          'PaymentMethod',
          'PaymentTransaction',
          'PaymentSubscription',
          'PaymentInvoice'
        ].map((modelName) => ({
          modelName,
          actions: ['find', 'query'],
          defaults: { errorCodes: [], audit: false }
        }))
      );
    });

    test('documents the routes for the payments helper of the generated client', async () => {
      app = await usePayments({ PAYMENTS_ROUTES_ENABLED: true });
      server = await startPaymentsServer((instance) =>
        instance.register(fastifySwagger, {
          openapi: {
            components: {
              securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } }
            }
          }
        })
      );

      const document = (
        server as unknown as { swagger(): Record<string, any> }
      ).swagger();
      const operations = Object.entries<Record<string, any>>(
        document.paths
      ).flatMap(([path, item]) =>
        Object.entries(item).map(([method, operation]) => ({
          route: `${method} ${path}`,
          module: operation['x-appweaver-module']
        }))
      );
      const titles = Object.values<{ title: string }>(
        document.components.schemas
      ).map((schema) => schema.title);

      // The webhook and return routes are no part of the API
      expect(operations.map(({ route }) => route).sort()).toEqual([
        'delete /api/payment-methods/{id}',
        'post /api/payment-methods/setup',
        'post /api/payment-methods/{id}/default',
        'post /api/payment-subscriptions/checkout',
        'post /api/payment-subscriptions/subscribe',
        'post /api/payment-subscriptions/{id}/cancel',
        'post /api/payment-subscriptions/{id}/plan',
        'post /api/payment-subscriptions/{id}/resume',
        'post /api/payments/portal',
        'post /api/payments/{id}/accept',
        'post /api/payments/{id}/cancel',
        'post /api/payments/{id}/capture',
        'post /api/payments/{id}/refund',
        'post /api/payments/{id}/sync'
      ]);
      expect(operations.every(({ module }) => module === 'payments')).toBe(
        true
      );
      expect(titles.sort()).toEqual([
        'PaymentsCancelSubscriptionRequest',
        'PaymentsCaptureRequest',
        'PaymentsChangePlanRequest',
        'PaymentsCheckoutRequest',
        'PaymentsNextAction',
        'PaymentsPortalRequest',
        'PaymentsPortalResponse',
        'PaymentsRefundRequest',
        'PaymentsSetupRequest',
        'PaymentsSetupResponse',
        'PaymentsSubscribeRequest',
        'PaymentsSubscriptionResponse'
      ]);
    });

    test('leaves out the routes of the subscriptions when they are off', async () => {
      app = await usePayments({
        PAYMENTS_ROUTES_ENABLED: true,
        PAYMENTS_SUBSCRIPTIONS_ENABLED: false,
        PAYMENTS_SUCCESS_URL: 'https://shop.test/account'
      });
      server = await startPaymentsServer((instance) =>
        instance.register(fastifySwagger, {
          openapi: {
            components: {
              securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } }
            }
          }
        })
      );

      const document = (
        server as unknown as { swagger(): Record<string, any> }
      ).swagger();
      const routes = Object.entries<Record<string, any>>(
        document.paths
      ).flatMap(([path, item]) =>
        Object.keys(item).map((method) => `${method} ${path}`)
      );
      const titles = Object.values<{ title: string }>(
        document.components.schemas
      ).map((schema) => schema.title);
      const subscribe = await post(
        '/api/payment-subscriptions/subscribe',
        user,
        {
          plan: 'pro'
        }
      );
      const portal = await post('/api/payments/portal', user, {});

      expect(routes.sort()).toEqual([
        'delete /api/payment-methods/{id}',
        'post /api/payment-methods/setup',
        'post /api/payment-methods/{id}/default',
        'post /api/payments/portal',
        'post /api/payments/{id}/accept',
        'post /api/payments/{id}/cancel',
        'post /api/payments/{id}/capture',
        'post /api/payments/{id}/refund',
        'post /api/payments/{id}/sync'
      ]);
      expect(titles.sort()).toEqual([
        'PaymentsCaptureRequest',
        'PaymentsNextAction',
        'PaymentsPortalRequest',
        'PaymentsPortalResponse',
        'PaymentsRefundRequest',
        'PaymentsSetupRequest',
        'PaymentsSetupResponse'
      ]);
      expect(
        jest.mocked(createRoutes).mock.calls.map(([config]) => config.modelName)
      ).toEqual(['Payment', 'PaymentMethod', 'PaymentTransaction']);
      expect(subscribe.statusCode).toBe(404);
      expect(portal.json()).toEqual({ url: 'https://shop.test/account' });
    });

    test('asks for a user', async () => {
      await start();

      const response = await post('/api/payment-methods/setup', undefined, {});

      expect(response.statusCode).toBe(401);
    });
  });

  describe('payment methods', () => {
    test('starts saving a payment method of the user', async () => {
      await start({ PAYMENTS_GATEWAYS: { fake: { publicKey: 'pk_fake' } } });

      const response = await post('/api/payment-methods/setup', user, {
        country: 'US'
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        nextAction: {
          type: 'confirm',
          clientSecret: expect.any(String),
          publicKey: 'pk_fake'
        }
      });
      expect(app.tables.PaymentCustomer.one()).toMatchObject({
        userId: '1',
        email: 'ana@test.com'
      });
    });

    test('refuses an unknown gateway and a country that is no code', async () => {
      await start();

      const unknown = await post('/api/payment-methods/setup', user, {
        gateway: 'missing'
      });
      const invalid = await post('/api/payment-methods/setup', user, {
        country: 'USA'
      });

      expect(unknown.json()).toMatchObject({ code: 'PAYMENT_GATEWAY_UNKNOWN' });
      expect(invalid.statusCode).toBe(400);
    });

    test('sets the default method and removes one, of the user only', async () => {
      await start();
      const method = await withPlan();

      const foreign = await post(
        `/api/payment-methods/${method.id}/default`,
        otherUser
      );
      const own = await post(`/api/payment-methods/${method.id}/default`, user);
      const byAdmin = await post(
        `/api/payment-methods/${method.id}/default`,
        admin
      );
      const unknown = await post('/api/payment-methods/none/default', user);

      expect(foreign.statusCode).toBe(404);
      expect(foreign.json()).toMatchObject({
        code: 'PAYMENT_METHOD_NOT_FOUND'
      });
      expect(own.statusCode).toBe(200);
      expect(own.json()).toMatchObject({ id: method.id, isDefault: true });
      expect(byAdmin.statusCode).toBe(200);
      expect(unknown.statusCode).toBe(404);

      const refused = await server.inject({
        method: 'DELETE',
        url: `/api/payment-methods/${method.id}`,
        headers: authHeader(otherUser)
      });
      const removed = await server.inject({
        method: 'DELETE',
        url: `/api/payment-methods/${method.id}`,
        headers: authHeader(user)
      });

      expect(refused.statusCode).toBe(404);
      expect(removed.statusCode).toBe(204);
      expect(app.tables.PaymentMethod.rows).toHaveLength(0);
    });
  });

  describe('subscriptions', () => {
    const subscribe = async () => {
      const response = await post(
        '/api/payment-subscriptions/subscribe',
        user,
        {
          plan: 'pro'
        }
      );
      await app.settle();
      return response.json().subscription as { id: string };
    };

    test('subscribes the user to a plan', async () => {
      await start();
      const method = await withPlan();

      const response = await post(
        '/api/payment-subscriptions/subscribe',
        user,
        {
          plan: 'pro',
          quantity: 2,
          paymentMethodId: method.id
        }
      );

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        subscription: {
          status: 'active',
          userId: '1',
          planKey: 'pro',
          quantity: 2
        },
        nextAction: { type: 'none' }
      });
    });

    test.each(['subscribe', 'checkout'])(
      'answers a repeated %s with the same key with the same subscription',
      async (route) => {
        await start();
        await withPlan();
        const send = (as: typeof user) =>
          post(`/api/payment-subscriptions/${route}`, as, {
            plan: 'pro',
            idempotencyKey: 'form-1'
          });

        const first = (await send(user)).json().subscription;
        const second = (await send(user)).json().subscription;

        expect(second.id).toBe(first.id);
        expect(first).not.toHaveProperty('idempotencyKey');
        expect(app.tables.PaymentSubscription.one()!.idempotencyKey).toBe(
          '1:form-1'
        );
      }
    );

    test('refuses an unknown plan and a body without one', async () => {
      await start();
      await withPlan();

      const unknown = await post('/api/payment-subscriptions/subscribe', user, {
        plan: 'none'
      });
      const invalid = await post('/api/payment-subscriptions/subscribe', user, {
        quantity: 0
      });

      expect(unknown.statusCode).toBe(404);
      expect(unknown.json()).toMatchObject({ code: 'PAYMENT_PLAN_UNKNOWN' });
      expect(invalid.statusCode).toBe(400);
    });

    test('starts a subscription on the page of the gateway', async () => {
      await start();
      await withPlan();

      const response = await post('/api/payment-subscriptions/checkout', user, {
        plan: 'pro'
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        subscription: { status: 'incomplete' },
        nextAction: { type: 'redirect', url: expect.any(String) }
      });
    });

    test('cancels, resumes and changes a subscription of the user only', async () => {
      await start();
      await withPlan();
      const { id } = await subscribe();
      const url = `/api/payment-subscriptions/${id}`;

      const foreign = await Promise.all([
        post(`${url}/cancel`, otherUser, {}),
        post(`${url}/resume`, otherUser),
        post(`${url}/plan`, otherUser, { plan: 'team' })
      ]);
      for (const response of foreign) {
        expect(response.statusCode).toBe(404);
        expect(response.json()).toMatchObject({
          code: 'PAYMENT_SUBSCRIPTION_NOT_FOUND'
        });
      }

      const canceling = await post(`${url}/cancel`, user, {});
      expect(canceling.json()).toMatchObject({
        status: 'active',
        cancelAtPeriodEnd: true
      });

      const resumed = await post(`${url}/resume`, user);
      expect(resumed.json()).toMatchObject({ cancelAtPeriodEnd: false });

      const changed = await post(`${url}/plan`, user, {
        plan: 'team',
        quantity: 3
      });
      expect(changed.json()).toMatchObject({ planKey: 'team', quantity: 3 });

      const canceled = await post(`${url}/cancel`, admin, {
        atPeriodEnd: false
      });
      expect(canceled.json()).toMatchObject({ status: 'canceled' });

      const again = await post(`${url}/cancel`, user, {});
      expect(again.statusCode).toBe(409);
      expect(again.json()).toMatchObject({ code: 'PAYMENT_INVALID_STATE' });
    });

    test('opens the billing page of the gateway', async () => {
      await start({ PAYMENTS_SUCCESS_URL: 'https://shop.test/account' });

      const byDefault = await post('/api/payments/portal', user, {});
      const given = await post('/api/payments/portal', user, {
        returnUrl: 'https://shop.test/billing'
      });

      expect(byDefault.json()).toEqual({ url: 'https://shop.test/account' });
      expect(given.json()).toEqual({ url: 'https://shop.test/billing' });
    });
  });

  describe('admin routes', () => {
    const paid = async (captureMethod?: 'manual') => {
      const method = await withPlan();
      const { payment } = await app.payments.createPayment({
        amount: 1000,
        userId: user.id,
        paymentMethodId: method.id,
        captureMethod
      });
      await app.settle();
      return payment;
    };

    test('are refused to a user without an admin role', async () => {
      await start();
      const payment = await paid();

      for (const action of ['refund', 'capture', 'cancel', 'sync']) {
        const response = await post(
          `/api/payments/${payment.id}/${action}`,
          user,
          {}
        );
        expect(response.statusCode).toBe(403);
      }
      expect(app.tables.Payment.one()).toMatchObject({ amountRefunded: 0 });
    });

    test('refund a payment, a part or what is left of it', async () => {
      await start();
      const payment = await paid();
      const url = `/api/payments/${payment.id}/refund`;

      const partial = await post(url, admin, { amount: 300, reason: 'Late' });
      const rest = await post(url, admin, {});
      const exceeded = await post(url, admin, { amount: 1 });
      const invalid = await post(url, admin, { amount: 0 });
      const unknown = await post('/api/payments/none/refund', admin, {});

      expect(partial.statusCode).toBe(200);
      expect(partial.json()).toMatchObject({
        type: 'refund',
        amount: 300,
        reason: 'Late'
      });
      expect(rest.json()).toMatchObject({ amount: 700 });
      expect(exceeded.statusCode).toBe(409);
      expect(exceeded.json()).toMatchObject({
        code: 'PAYMENT_REFUND_EXCEEDED'
      });
      expect(invalid.statusCode).toBe(400);
      expect(unknown.statusCode).toBe(404);
      expect(unknown.json()).toMatchObject({ code: 'PAYMENT_NOT_FOUND' });
    });

    test('capture and cancel an authorized payment', async () => {
      await start();
      const authorized = await paid('manual');
      const { payment: open } = await app.payments.createPayment({
        amount: 400
      });

      const captured = await post(
        `/api/payments/${authorized.id}/capture`,
        admin,
        { amount: 600 }
      );
      const canceled = await post(`/api/payments/${open.id}/cancel`, admin);
      const refused = await post(`/api/payments/${open.id}/capture`, admin, {});

      expect(captured.json()).toMatchObject({
        status: 'succeeded',
        amountCaptured: 600
      });
      expect(canceled.json()).toMatchObject({ status: 'canceled' });
      expect(refused.statusCode).toBe(409);
    });

    test('accept only a held payment, for the admin roles', async () => {
      await start();
      const { payment } = await app.payments.createPayment({ amount: 400 });

      const forbidden = await post(`/api/payments/${payment.id}/accept`, user);
      const refused = await post(`/api/payments/${payment.id}/accept`, admin);

      expect(forbidden.statusCode).toBe(403);
      expect(refused.statusCode).toBe(409);
      expect(refused.json()).toMatchObject({ code: 'PAYMENT_INVALID_STATE' });
    });

    test('read a payment from its gateway again', async () => {
      await start();
      onFakePaymentEvent(undefined);
      const { payment } = await app.payments.createPayment({ amount: 400 });
      await app.gateway.confirmPayment(payment.providerPaymentId!);

      const response = await post(`/api/payments/${payment.id}/sync`, admin);

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        id: payment.id,
        status: 'succeeded',
        amount: 400
      });
    });
  });
});
