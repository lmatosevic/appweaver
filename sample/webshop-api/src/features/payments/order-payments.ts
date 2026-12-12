import {
  ApplicationError,
  AuthUser,
  createLogger,
  ErrorCode,
  isAppweaverError,
  ResourceError,
  telemetryCounter,
  withSpan
} from '@appweaver/common';
import { CacheService, inject } from '@appweaver/core';
import {
  onPaymentEvent,
  PaymentRecord,
  PaymentsService
} from '@appweaver/payments';
import db from '@db/client';
import { ShopErrors } from '@/errors';
import { sendOrderEmail } from '@/features/orders/order-emails';
import { releaseOrder } from '@/features/orders/order-release';

const logger = createLogger('orders');

/** The `referenceType` of the payments of the orders, their `reference` the ID of the order. */
const ORDER = 'Order';

/**
 * Opens the page of the payment gateway on which the customer pays a pending
 * order, and returns its URL. The gateway is Stripe once its keys are set
 * (`.env.example`), otherwise the built-in `fake` gateway with a page of its
 * own. Asked again, it returns the page that is still open: the idempotency
 * key keeps an order to one payment.
 */
export async function payOrder(
  orderId: string,
  user: AuthUser
): Promise<{ url: string }> {
  const order = await pendingOrder(orderId, user);

  const { customer } = order;
  const { nextAction } = await inject(PaymentsService).createCheckout({
    // Read from the order, an amount is never taken from the client
    amount: order.total,
    currency: 'EUR',
    userId: customer.id,
    email: customer.email,
    name: `${customer.firstName} ${customer.lastName}`,
    locale: order.language,
    description: `Order ${order.number}`,
    reference: order.id,
    referenceType: ORDER,
    idempotencyKey: `order-${order.id}`
  });
  if (nextAction.type !== 'redirect') {
    // Paid or closed a moment ago, the events below are moving the order
    throw new ApplicationError(
      ShopErrors.OrderStatusConflict,
      'The payment page of the order is closed',
      { status: order.status }
    );
  }
  return { url: nextAction.url };
}

/** The order of the customer, which only a pending one is paid. */
export async function pendingOrder(orderId: string, user: AuthUser) {
  const order = await db.order.findFirst({
    where: { id: orderId, customerId: Number(user.id) },
    include: { customer: true }
  });
  if (!order) {
    throw new ResourceError(ErrorCode.ResourceNotFound, 'Order not found', {
      model: 'Order',
      id: orderId
    });
  }
  if (order.status !== 'Pending') {
    throw new ApplicationError(
      ShopErrors.OrderStatusConflict,
      `A ${order.status} order cannot be paid`,
      { status: order.status }
    );
  }
  return order;
}

/**
 * Gives the money of a cancelled order back: the page of a payment that was
 * not made is closed at the gateway, a made payment is refunded.
 */
export async function releaseOrderPayment(orderId: string): Promise<void> {
  const payments = inject(PaymentsService);
  const [payment] = await payments.findPayments(orderId, ORDER);
  // Without one the customer never opened the payment page
  if (!payment || payment.status === 'canceled') {
    return;
  }

  if (payment.status === 'succeeded') {
    if (payment.amountCaptured > payment.amountRefunded) {
      await payments.refundPayment(payment.id, { reason: 'Order cancelled' });
      settled().add(1, { 'payment.outcome': 'refunded' });
    }
    return;
  }

  try {
    await payments.cancelPayment(payment.id);
  } catch (e) {
    // Paid on its page in the meantime: `payment.succeeded` below finds the
    // order closed, and refunds it
    if (!(isAppweaverError(e) && e.is(ErrorCode.PaymentInvalidState))) {
      throw e;
    }
  }
}

// The gateway reports a payment with a webhook, which the payments module
// verifies, stores and applies in a job of its `payments` queue, then
// announces here. An event is delivered at least once, so the order moves
// with a compare-and-set on its status
onPaymentEvent('payment.succeeded', async ({ payment }) => {
  if (payment?.referenceType === ORDER && payment.reference) {
    await settle('paid', payment, markPaid);
  }
});

// The payment page expired, or an admin cancelled the payment
onPaymentEvent('payment.canceled', async ({ payment }) => {
  if (payment?.referenceType === ORDER && payment.reference) {
    await settle('failed', payment, failOrder);
  }
});

/** Marks a pending order paid, and refunds the payment of one closed while it was being paid. */
async function markPaid(
  orderId: string,
  payment: PaymentRecord
): Promise<boolean> {
  const paid = await db.order.updateMany({
    where: { id: orderId, status: 'Pending' },
    data: { status: 'Paid', paidAt: payment.paidAt ?? new Date() }
  });
  if (paid.count === 0) {
    const order = await db.order.findUnique({ where: { id: orderId } });
    // Closed while it was being paid, or paid in USDC a moment before
    if (
      order?.status === 'Cancelled' ||
      order?.status === 'PaymentFailed' ||
      order?.usdcTransfer
    ) {
      logger.warn(`Order ${orderId} was paid once settled, refunding it`);
      await releaseOrderPayment(orderId);
    }
    return false;
  }

  await inject(CacheService).invalidateCache('Order', 'update');
  await sendOrderEmail('confirmed', { id: orderId });
  return true;
}

/** Fails a pending order whose payment was never made, giving its stock and coupon back. */
async function failOrder(orderId: string): Promise<boolean> {
  const failed = await db.$transaction(async (tx) => {
    const order = await tx.order.findUnique({ where: { id: orderId } });
    const moved = await tx.order.updateMany({
      where: { id: orderId, status: 'Pending' },
      data: { status: 'PaymentFailed', note: 'The payment was not completed' }
    });
    if (order && moved.count > 0) {
      await releaseOrder(tx, order);
    }
    return moved.count > 0;
  });
  if (!failed) {
    return false;
  }

  await inject(CacheService).invalidateCache('Order', 'update');
  await inject(CacheService).invalidateCache('Product', 'update');
  await sendOrderEmail('paymentFailed', { id: orderId });
  return true;
}

/**
 * Applies the outcome of a payment to its order in a span of the application,
 * inside the one of the job delivering the event, counted in a metric of its
 * own: both are exported with the telemetry of the framework.
 */
function settle(
  outcome: 'paid' | 'failed',
  payment: PaymentRecord,
  apply: (orderId: string, payment: PaymentRecord) => Promise<boolean>
): Promise<void> {
  return withSpan(
    'order payment',
    {
      attributes: {
        'order.id': payment.reference!,
        'payment.gateway': payment.provider
      }
    },
    async (span) => {
      const applied = await apply(payment.reference!, payment);
      span.setAttribute('payment.outcome', applied ? outcome : 'ignored');
      if (applied) {
        settled().add(1, { 'payment.outcome': outcome });
      }
    }
  );
}

const settled = telemetryCounter('webshop.payment.settled', {
  description: 'Number of order payments settled, by their outcome.'
});
