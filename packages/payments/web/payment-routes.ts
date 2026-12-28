import { FastifyReply, FastifyRequest, RouteOptions } from 'fastify';
import { Type } from 'typebox';
import {
  appConfig,
  AuthUser,
  CONFIG_NAME,
  createLogger,
  ErrorCode,
  PaymentError,
  ResourceId,
  ROUTE
} from '@appweaver/common';
import { currentAuthUser, define, inject } from '@appweaver/core';
import { context } from '@appweaver/core/internal';
import { createRoutes, registerRoute, Router, Server } from '@appweaver/web';
import {
  paymentsConfig,
  paymentsRoutesConfig,
  paymentsSubscriptionsConfig,
  paymentsWebhooksConfig
} from '../config';
import { FakePaymentGateway } from '../gateway/fake-gateway';
import { FAKE_GATEWAY } from '../gateway/gateway-registry';
import { isPaymentAdmin } from '../resources/policies';
import { PaymentEvents } from '../service/payment-events';
import { PaymentsService } from '../service/payments-service';
import { SubscriptionsService } from '../service/subscriptions-service';
import { PaymentSubscriptionRecord } from '../types';
import {
  paymentRouteSchemas,
  subscriptionRouteSchemas
} from './payment-schemas';

const logger = createLogger('payments');

/** Marks the routes the payments helper of the generated client calls, among the ones of the application. */
const OPERATION = {
  tags: ['Payments'],
  [`x-${CONFIG_NAME}-module`]: 'payments'
};

/** The codes the routes calling a gateway answer with. */
const GATEWAY_ERRORS = [
  ErrorCode.PaymentGatewayUnknown,
  ErrorCode.PaymentGatewayFailed,
  ErrorCode.PaymentGatewayUnavailable,
  ErrorCode.PaymentRequestInvalid,
  ErrorCode.PaymentCapabilityUnsupported
];

const SUBSCRIPTION_ERRORS = [
  ...GATEWAY_ERRORS,
  ErrorCode.PaymentSubscriptionNotFound,
  ErrorCode.PaymentInvalidState
];

/** The read-only routes of the records of the payments, with the policies showing a user their own. */
const RESOURCES = ['Payment', 'PaymentMethod', 'PaymentTransaction'];

/** The ones of the subscriptions, registered with `payments.subscriptions.enabled`. */
const SUBSCRIPTION_RESOURCES = [
  'PaymentSubscription',
  'PaymentInvoice',
  'PaymentPlan'
];

type IdParams = { id: string };

/**
 * Registers the web part of the payments: the webhook endpoint of every gateway (`POST /payments/webhooks/<gateway>`)
 * and the return route of the hosted pages (`GET /payments/return/<id>`), both at the root of the server, and with
 * `payments.routes.enabled` the routes of the records and of the actions of a user and of the admin roles, the ones
 * of the subscriptions with `payments.subscriptions.enabled` only.
 */
export function registerPaymentRoutes(): void {
  define(Object.assign(webhookRoutes, { apiPrefix: false }), ROUTE, 'append');
  if (!paymentsRoutesConfig.ENABLED) {
    return;
  }
  const resources = paymentsSubscriptionsConfig.ENABLED
    ? [...RESOURCES, ...SUBSCRIPTION_RESOURCES]
    : RESOURCES;
  for (const modelName of resources) {
    // The application may define the routes of a model itself
    if (context.resource.routes.has(modelName)) {
      continue;
    }
    createRoutes({
      modelName,
      actions: ['find', 'query'],
      defaults: { errorCodes: [], audit: false }
    });
  }
  registerUserRoutes();
  if (paymentsSubscriptionsConfig.ENABLED) {
    registerSubscriptionRoutes();
  }
  registerAdminRoutes();
}

/**
 * The routes the gateways call, in a scope of their own: the body of a webhook is kept as it was received, since its
 * signature is computed over its bytes.
 */
async function webhookRoutes(server: Server): Promise<void> {
  server.removeAllContentTypeParsers();
  server.addContentTypeParser(
    '*',
    { parseAs: 'buffer', bodyLimit: paymentsWebhooksConfig.BODY_MAX_SIZE },
    (_request, body, done) => done(null, body)
  );
  const route = (
    method: 'GET' | 'POST',
    url: string,
    handler: (request: FastifyRequest, reply: FastifyReply) => unknown
  ) =>
    server.route({
      method,
      url,
      handler,
      // Called by the gateways and their pages, not a part of the API of the application
      schema: { hide: true },
      config: { audit: false, compress: false }
    } as RouteOptions);

  route('POST', '/payments/webhooks/:gateway', async (request, reply) => {
    const { gateway } = request.params as { gateway: string };
    if (!inject(PaymentsService).gateways().includes(gateway)) {
      return reply.callNotFound();
    }
    // Answered once the event is stored: its processing never delays the gateway, which sends it again otherwise
    await inject(PaymentEvents).receiveWebhook(
      gateway,
      Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0),
      request.headers
    );
    return reply.code(200).send({ received: true });
  });

  route('GET', '/payments/return/:id', async (request, reply) => {
    const { id } = request.params as IdParams;
    let status = 'unknown';
    try {
      // The customer may be back before the webhook of their payment
      status = (await inject(PaymentsService).syncPayment(id)).payment.status;
    } catch (e) {
      logger.warn({ err: e, payment: id }, 'Returned payment not read');
    }
    const paid = ['succeeded', 'authorized', 'processing'].includes(status);
    const target = new URL(
      (paid ? undefined : paymentsConfig.CANCEL_URL) ??
        paymentsConfig.SUCCESS_URL ??
        appConfig.HOSTNAME
    );
    target.searchParams.set('paymentId', id);
    target.searchParams.set('status', status);
    return reply.redirect(target.toString());
  });

  if (inject(PaymentsService).gateways().includes(FAKE_GATEWAY)) {
    route('GET', '/payments/fake/checkout/:gateway/:id', fakeCheckout);
  }
}

/**
 * The page of the `fake` gateway standing in for the hosted page of a provider: it pays or leaves the checkout, then
 * sends the customer where the provider would.
 */
async function fakeCheckout(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<unknown> {
  const { gateway: name, id } = request.params as {
    gateway: string;
    id: string;
  };
  const { outcome } = request.query as { outcome?: string };
  const payments = inject(PaymentsService);
  const gateway = payments.gateways().includes(name)
    ? await payments.gateway(name)
    : undefined;
  if (!(gateway instanceof FakePaymentGateway)) {
    return reply.callNotFound();
  }
  const input = gateway.checkoutInput(id);
  if (outcome === 'pay' || outcome === 'cancel') {
    await gateway.completeCheckout(
      id,
      outcome === 'pay' ? 'succeeded' : 'expired'
    );
    return reply.redirect(
      outcome === 'pay' ? input.successUrl : input.cancelUrl
    );
  }
  const title = escapeHtml(input.description ?? input.priceId ?? 'Payment');
  const amount =
    input.amount !== undefined
      ? `${input.amount} ${escapeHtml(input.currency ?? '')} (minor units)`
      : '';
  return reply.type('text/html; charset=utf-8').send(
    `<!doctype html><html><head><meta charset="utf-8"><title>Fake checkout</title></head>
<body style="font-family: sans-serif; max-width: 420px; margin: 80px auto; text-align: center">
<h1>Fake checkout</h1><p>${title}</p><p>${amount}</p>
<p><a href="?outcome=pay">Pay</a> &nbsp; <a href="?outcome=cancel">Cancel</a></p>
<p style="color: #777; font-size: 13px">The built-in gateway of development, no money moves.</p>
</body></html>`
  );
}

/** The routes of an authenticated user: saving a card, their payment methods and billing page. */
function registerUserRoutes(): void {
  const schemas = paymentRouteSchemas();
  registerRoute((router: Router) => {
    const payments = () => inject(PaymentsService);
    const subscriptions = () => inject(SubscriptionsService);

    router.post(
      '/payment-methods/setup',
      {
        schema: {
          ...OPERATION,
          summary: 'Start saving a payment method',
          description:
            'Starts saving a payment method of the user without a payment. The client confirms the ' +
            '`clientSecret` of the next action with the library of the gateway; the saved method arrives ' +
            'with a webhook of the gateway.',
          body: schemas.SetupBody,
          response: { 200: schemas.SetupResponse }
        },
        config: { errorCodes: GATEWAY_ERRORS }
      },
      async (request) => ({
        nextAction: await payments().createSetup(customer(request.body))
      })
    );

    router.post(
      '/payment-methods/:id/default',
      {
        schema: {
          ...OPERATION,
          summary: 'Set the default payment method',
          description:
            'Makes a saved payment method the one the subscriptions of the user are charged to.',
          params: schemas.Id,
          response: { 200: schemas.Record }
        },
        config: {
          errorCodes: [...GATEWAY_ERRORS, ErrorCode.PaymentMethodNotFound]
        }
      },
      async (request) => {
        await ownMethod(request.params.id);
        return payments().setDefaultPaymentMethod(request.params.id);
      }
    );

    router.delete(
      '/payment-methods/:id',
      {
        schema: {
          ...OPERATION,
          summary: 'Remove a payment method',
          description: 'Removes a saved payment method, at the gateway too.',
          params: schemas.Id,
          response: { 204: Type.Null() }
        },
        config: {
          errorCodes: [...GATEWAY_ERRORS, ErrorCode.PaymentMethodNotFound]
        }
      },
      async (request, reply) => {
        await ownMethod(request.params.id);
        await payments().detachPaymentMethod(request.params.id);
        return reply.code(204).send(null);
      }
    );

    router.post(
      '/payments/portal',
      {
        schema: {
          ...OPERATION,
          summary: 'Open the billing page of the gateway',
          description:
            'Creates a session of the page of the gateway where the user manages their payment methods, ' +
            'subscriptions and invoices, and answers with its URL.',
          body: schemas.PortalBody,
          response: { 200: schemas.PortalResponse }
        },
        config: { errorCodes: GATEWAY_ERRORS }
      },
      async (request) => {
        const { returnUrl, ...choice } = request.body;
        return {
          url: await subscriptions().createPortalSession(
            customer(choice),
            returnUrl
          )
        };
      }
    );
  });
}

/** The routes of the subscriptions of an authenticated user, registered with `payments.subscriptions.enabled`. */
function registerSubscriptionRoutes(): void {
  const schemas = { ...paymentRouteSchemas(), ...subscriptionRouteSchemas() };
  registerRoute((router: Router) => {
    const subscriptions = () => inject(SubscriptionsService);

    router.post(
      '/payment-subscriptions/subscribe',
      {
        schema: {
          ...OPERATION,
          summary: 'Subscribe to a plan',
          description:
            'Subscribes the user to a plan, charged to a saved payment method. A subscription whose first ' +
            'payment the bank wants confirmed stays `incomplete` until the client confirms the next action.',
          body: schemas.SubscribeBody,
          response: { 200: schemas.SubscriptionResponse }
        },
        config: {
          errorCodes: [
            ...GATEWAY_ERRORS,
            ErrorCode.PaymentInvalidState,
            ErrorCode.PaymentPlanUnknown,
            ErrorCode.PaymentMethodNotFound,
            ErrorCode.PaymentDeclined
          ]
        }
      },
      async (request) => {
        const { plan, quantity, paymentMethodId, idempotencyKey, ...choice } =
          request.body;
        const user = customer(choice);
        const result = await subscriptions().subscribe({
          ...user,
          plan,
          quantity,
          paymentMethodId,
          idempotencyKey: userKey(user.userId, idempotencyKey)
        });
        return { ...result, subscription: visible(result.subscription) };
      }
    );

    router.post(
      '/payment-subscriptions/checkout',
      {
        schema: {
          ...OPERATION,
          summary: 'Subscribe on the page of the gateway',
          description:
            'Starts a subscription on a hosted page of the gateway, where the user enters their payment ' +
            'method: open the `url` of the `redirect` next action. The subscription starts with the webhook of ' +
            'the completed page.',
          body: schemas.SubscriptionCheckoutBody,
          response: { 200: schemas.SubscriptionResponse }
        },
        config: {
          errorCodes: [
            ...GATEWAY_ERRORS,
            ErrorCode.PaymentInvalidState,
            ErrorCode.PaymentPlanUnknown
          ]
        }
      },
      async (request) => {
        const { plan, quantity, idempotencyKey, ...choice } = request.body;
        const user = customer(choice);
        const result = await subscriptions().createCheckout({
          ...user,
          plan,
          quantity,
          idempotencyKey: userKey(user.userId, idempotencyKey)
        });
        return { ...result, subscription: visible(result.subscription) };
      }
    );

    router.post(
      '/payment-subscriptions/:id/cancel',
      {
        schema: {
          ...OPERATION,
          summary: 'Cancel a subscription',
          description:
            'Cancels a subscription of the user: with the period they paid for, or at once with ' +
            '`atPeriodEnd: false`.',
          params: schemas.Id,
          body: schemas.CancelSubscriptionBody,
          response: { 200: schemas.Record }
        },
        config: { errorCodes: SUBSCRIPTION_ERRORS }
      },
      async (request) => {
        await ownSubscription(request.params.id);
        return visible(
          await subscriptions().cancel(
            request.params.id,
            request.body?.atPeriodEnd ?? true
          )
        );
      }
    );

    router.post(
      '/payment-subscriptions/:id/resume',
      {
        schema: {
          ...OPERATION,
          summary: 'Keep a canceled subscription',
          description:
            'Keeps a subscription that was canceled with the end of its period.',
          params: schemas.Id,
          response: { 200: schemas.Record }
        },
        config: { errorCodes: SUBSCRIPTION_ERRORS }
      },
      async (request) => {
        await ownSubscription(request.params.id);
        return visible(await subscriptions().resume(request.params.id));
      }
    );

    router.post(
      '/payment-subscriptions/:id/plan',
      {
        schema: {
          ...OPERATION,
          summary: 'Change the plan of a subscription',
          description:
            'Moves a subscription of the user to another plan of its gateway, the difference charged or ' +
            'credited for the rest of the period with `payments.subscriptions.prorate`.',
          params: schemas.Id,
          body: schemas.ChangePlanBody,
          response: { 200: schemas.Record }
        },
        config: {
          errorCodes: [...SUBSCRIPTION_ERRORS, ErrorCode.PaymentPlanUnknown]
        }
      },
      async (request) => {
        await ownSubscription(request.params.id);
        return visible(
          await subscriptions().changePlan(
            request.params.id,
            request.body.plan,
            { quantity: request.body.quantity }
          )
        );
      }
    );
  });
}

/** The routes of the admin roles: capturing, canceling, refunding, accepting a held payment and reading one again. */
function registerAdminRoutes(): void {
  const schemas = paymentRouteSchemas();
  registerRoute(
    (router: Router) => {
      const payments = () => inject(PaymentsService);
      const errorCodes = [
        ...GATEWAY_ERRORS,
        ErrorCode.PaymentNotFound,
        ErrorCode.PaymentInvalidState
      ];

      router.post(
        '/payments/:id/refund',
        {
          schema: {
            ...OPERATION,
            summary: 'Refund a payment',
            description:
              'Refunds a paid payment, all of it or the amount of the body, and answers with the ledger entry ' +
              'of the refund. A payment held for an amount mismatch is refunded from what its gateway took.',
            params: schemas.Id,
            body: schemas.RefundBody,
            response: { 200: schemas.Record }
          },
          config: {
            errorCodes: [
              ...errorCodes,
              ErrorCode.PaymentAmountInvalid,
              ErrorCode.PaymentRefundExceeded
            ]
          }
        },
        async (request) =>
          payments().refundPayment(request.params.id, request.body ?? {})
      );

      router.post(
        '/payments/:id/capture',
        {
          schema: {
            ...OPERATION,
            summary: 'Capture an authorized payment',
            description:
              'Takes the money of an authorized payment, all of it or the amount of the body, the rest released.',
            params: schemas.Id,
            body: schemas.CaptureBody,
            response: { 200: schemas.Record }
          },
          config: {
            errorCodes: [...errorCodes, ErrorCode.PaymentAmountInvalid]
          }
        },
        async (request) =>
          payments().capturePayment(request.params.id, request.body?.amount)
      );

      router.post(
        '/payments/:id/cancel',
        {
          schema: {
            ...OPERATION,
            summary: 'Cancel a payment',
            description:
              'Cancels a payment that is not paid, releasing its authorization. A payment held for an amount ' +
              'mismatch gets back what is left of the money its gateway took.',
            params: schemas.Id,
            response: { 200: schemas.Record }
          },
          config: { errorCodes }
        },
        async (request) => payments().cancelPayment(request.params.id)
      );

      router.post(
        '/payments/:id/accept',
        {
          schema: {
            ...OPERATION,
            summary: 'Accept a held payment',
            description:
              'Accepts a payment held for an amount mismatch at the amount and the currency its gateway took, ' +
              'moving it on to the state of its gateway.',
            params: schemas.Id,
            response: { 200: schemas.Record }
          },
          config: { errorCodes }
        },
        async (request) => payments().acceptPayment(request.params.id)
      );

      router.post(
        '/payments/:id/sync',
        {
          schema: {
            ...OPERATION,
            summary: 'Read a payment from its gateway',
            description:
              'Reads a payment from its gateway and applies its state, i.e. after a webhook that never arrived.',
            params: schemas.Id,
            response: { 200: schemas.Record }
          },
          config: { errorCodes }
        },
        async (request) =>
          (await payments().syncPayment(request.params.id)).payment
      );
    },
    { roles: paymentsRoutesConfig.ADMIN_ROLES }
  );
}

/** The user of the request as the customer of a gateway. */
function customer(choice: { gateway?: string; country?: string }) {
  const user = currentAuthUser() as AuthUser;
  return {
    userId: user.id,
    email: user.email,
    gateway: choice.gateway,
    country: choice.country
  };
}

/** The idempotency key of a client, which is of its user only, so two users never share one. */
function userKey(userId: ResourceId, key?: string): string | undefined {
  return key === undefined ? undefined : `${userId}:${key}`;
}

/** A subscription as its own routes answer it, without the hidden fields of its model. */
function visible({
  idempotencyKey,
  checkout,
  ...subscription
}: PaymentSubscriptionRecord) {
  return subscription;
}

/** Answers as for an unknown payment method when it is the one of another user. */
async function ownMethod(id: string): Promise<void> {
  const user = currentAuthUser();
  const method = await inject(PaymentsService).getPaymentMethod(id);
  if (method.userId !== String(user?.id) && !isPaymentAdmin(user)) {
    throw new PaymentError(
      ErrorCode.PaymentMethodNotFound,
      `No payment method '${id}' found`,
      { id }
    );
  }
}

/** Answers as for an unknown subscription when it is the one of another user. */
async function ownSubscription(id: string): Promise<void> {
  const user = currentAuthUser();
  const subscription = await inject(SubscriptionsService).getSubscription(id);
  if (subscription.userId !== String(user?.id) && !isPaymentAdmin(user)) {
    throw new PaymentError(
      ErrorCode.PaymentSubscriptionNotFound,
      `No subscription '${id}' found`,
      { id }
    );
  }
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        char
      ] as string
  );
}
