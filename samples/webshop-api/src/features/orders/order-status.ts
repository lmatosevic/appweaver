import {
  ApplicationError,
  AuthUser,
  createLogger,
  ErrorCode,
  ResourceError
} from '@appweaver/common';
import { CacheService, inject, injectService } from '@appweaver/core';
import { hasRole } from '@appweaver/data';
import db from '@db/client';
import { OrderSingle } from '@/types';
import { Role } from '@/features/access/roles';
import { ShopErrors } from '@/errors';
import { releaseOrderPayment } from '@/features/payments/order-payments';
import { sendOrderEmail } from './order-emails';
import { releaseOrder } from './order-release';

type OrderStatus = OrderSingle['status'];

const logger = createLogger('orders');

/**
 * Moves an order from one of the expected states to the next one, failing
 * with a conflict when it has moved on in the meantime.
 */
async function transition(
  orderId: string,
  from: OrderStatus[],
  data: { status: OrderStatus } & Record<string, unknown>
): Promise<void> {
  const moved = await db.order.updateMany({
    where: { id: orderId, status: { in: from } },
    data
  });

  if (moved.count === 0) {
    const order = await db.order.findUnique({ where: { id: orderId } });
    if (!order) {
      throw new ResourceError(ErrorCode.ResourceNotFound, 'Order not found', {
        model: 'Order',
        id: orderId
      });
    }
    throw new ApplicationError(
      ShopErrors.OrderStatusConflict,
      `A ${order.status} order cannot be ${data.status}`,
      { status: order.status }
    );
  }

  await inject(CacheService).invalidateCache('Order', 'update');
}

const findOrder = (orderId: string) => injectService('Order').find(orderId);

/** Hands a paid order to the carrier. */
export async function shipOrder(
  orderId: string,
  shipment: { carrier: string; trackingNumber: string }
): Promise<OrderSingle> {
  await transition(orderId, ['Paid'], {
    status: 'Shipped',
    shippedAt: new Date(),
    ...shipment
  });

  const order = await findOrder(orderId);
  await sendOrderEmail('shipped', order);
  return order;
}

/** Confirms the carrier delivered a shipped order. */
export async function deliverOrder(orderId: string): Promise<OrderSingle> {
  await transition(orderId, ['Shipped'], {
    status: 'Delivered',
    deliveredAt: new Date()
  });

  return findOrder(orderId);
}

/**
 * Cancels an order that has not shipped yet, giving its stock, its coupon and
 * its money back. Customers cancel their own orders, admins any of them.
 */
export async function cancelOrder(
  orderId: string,
  user: AuthUser | null
): Promise<OrderSingle> {
  const order = await db.order.findUnique({
    where: { id: orderId },
    include: { customer: true }
  });
  const isOwner = order && user && order.customerId === Number(user.id);
  if (!order || (user && !isOwner && !hasRole(user, Role.Admin))) {
    throw new ResourceError(ErrorCode.ResourceNotFound, 'Order not found', {
      model: 'Order',
      id: orderId
    });
  }

  await db.$transaction(async (tx) => {
    const cancelled = await tx.order.updateMany({
      where: { id: orderId, status: { in: ['Pending', 'Paid'] } },
      data: { status: 'Cancelled', cancelledAt: new Date() }
    });
    if (cancelled.count === 0) {
      throw new ApplicationError(
        ShopErrors.OrderStatusConflict,
        `A ${order.status} order cannot be Cancelled`,
        { status: order.status }
      );
    }

    await releaseOrder(tx, order);
  });

  // After the order has moved, so a payment made right now is refunded by its
  // `payment.succeeded` handler. A refund the gateway refuses is left to the
  // staff, the order stays cancelled
  try {
    await releaseOrderPayment(orderId);
  } catch (e) {
    logger.error(e, `The payment of order ${orderId} was not released`);
  }
  if (order.usdcTransfer) {
    // The shop holds no key to send with, see the USDC payments
    logger.warn(`Order ${orderId} was paid in USDC, to be refunded by hand`);
  }

  await inject(CacheService).invalidateCache('Order', 'update');
  await inject(CacheService).invalidateCache('Product', 'update');
  await sendOrderEmail('cancelled', order);

  return findOrder(orderId);
}
