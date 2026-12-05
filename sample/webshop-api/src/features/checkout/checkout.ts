import { randomBytes } from 'node:crypto';
import {
  ApplicationError,
  AuthUser,
  ErrorCode,
  RequestError
} from '@appweaver/common';
import { CacheService, inject, injectService } from '@appweaver/core';
import { runTransaction } from '@appweaver/data';
import db from '@db/client';
import { Coupon, Prisma } from '@db/client/client';
import { OrderSingle } from '@/types';
import { ShopErrors } from '@/errors';
import { recordStock } from '@/features/catalog/product-history';
import { couponProblem, priceOrder } from './pricing';

export type ShippingAddress = {
  recipient: string;
  street: string;
  city: string;
  postalCode: string;
  country: string;
};

export type CheckoutRequest = {
  items: { product: number; quantity: number }[];
  couponCode?: string;
  addressId?: number;
  shippingAddress?: ShippingAddress;
  note?: string;
  language?: string;
};

/**
 * Places an order in one transaction: the products are checked and their
 * stock reserved, the coupon is applied and redeemed, and the prices are
 * copied onto the order lines. The order then waits for its payment, made on
 * the page of the payment gateway, see the payments feature.
 */
export async function checkout(
  customer: AuthUser,
  request: CheckoutRequest
): Promise<OrderSingle> {
  const shippingAddress = await resolveAddress(customer, request);
  const quantities = mergeLines(request.items);

  return runTransaction(async (tx: Prisma.TransactionClient) => {
    const products = await tx.product.findMany({
      where: { id: { in: [...quantities.keys()] }, status: 'Active' }
    });
    for (const productId of quantities.keys()) {
      if (!products.some((product) => product.id === productId)) {
        throw new ApplicationError(
          ShopErrors.ProductUnavailable,
          `Product ${productId} is not available`,
          { productId }
        );
      }
    }

    // A conditional decrement, so two checkouts never sell the same last item
    for (const product of products) {
      const quantity = quantities.get(product.id)!;
      const reserved = await tx.product.updateMany({
        where: { id: product.id, stock: { gte: quantity } },
        data: { stock: { decrement: quantity } }
      });
      if (reserved.count === 0) {
        throw new ApplicationError(
          ShopErrors.OutOfStock,
          `Only ${product.stock} left of ${product.name}`,
          { productId: product.id, stock: product.stock }
        );
      }
    }

    // Queued once the order commits, see the catalog feature
    await recordStock(
      products.map((product) => ({
        productId: product.id,
        stock: product.stock - quantities.get(product.id)!,
        sold: quantities.get(product.id)!
      }))
    );

    const lines = products.map((product) => ({
      productId: product.id,
      productName: product.name,
      sku: product.sku,
      unitPrice: product.price,
      quantity: quantities.get(product.id)!,
      lineTotal: product.price * quantities.get(product.id)!
    }));

    let coupon: Coupon | null = null;
    if (request.couponCode) {
      coupon = await tx.coupon.findUnique({
        where: { code: request.couponCode }
      });
      if (!coupon) {
        throw new ApplicationError(
          ShopErrors.CouponInvalid,
          'Unknown coupon code',
          { couponCode: request.couponCode }
        );
      }

      const problem = couponProblem(coupon, priceOrder(lines).subtotal);
      if (problem) {
        throw new ApplicationError(ShopErrors.CouponInvalid, problem, {
          couponCode: request.couponCode
        });
      }

      await tx.coupon.update({
        where: { id: coupon.id },
        data: { redemptions: { increment: 1 } }
      });
    }

    // The emails of the order are written in its language, the preferred one
    // of the customer unless the checkout asks for another
    const { language } = await tx.user.findUniqueOrThrow({
      where: { id: Number(customer.id) },
      select: { language: true }
    });

    const created = await tx.order.create({
      data: {
        number: orderNumber(),
        customerId: Number(customer.id),
        language: request.language ?? language,
        couponId: coupon?.id,
        shippingAddress,
        note: request.note,
        ...priceOrder(lines, coupon),
        items: { create: lines }
      }
    });

    // The stock is written past the product service, so its cached listings
    // are dropped here, once the transaction commits
    await inject(CacheService).invalidateCache('Product', 'update');

    return injectService('Order').find(created.id);
  });
}

/** The quantity of every product, the same product listed twice added up. */
function mergeLines(items: CheckoutRequest['items']): Map<number, number> {
  const quantities = new Map<number, number>();
  for (const { product, quantity } of items) {
    quantities.set(product, (quantities.get(product) ?? 0) + quantity);
  }
  return quantities;
}

/** The address given with the order, or a saved one of the customer. */
async function resolveAddress(
  customer: AuthUser,
  request: CheckoutRequest
): Promise<ShippingAddress> {
  if (request.shippingAddress) {
    return request.shippingAddress;
  }

  const saved = request.addressId
    ? await db.address.findFirst({
        where: { id: request.addressId, userId: Number(customer.id) }
      })
    : null;
  if (!saved) {
    throw new RequestError(
      ErrorCode.ValidationFailed,
      'A shippingAddress or a saved addressId is required',
      {
        errors: [
          {
            field: 'shippingAddress',
            rule: 'required',
            message: 'is required without a saved addressId'
          }
        ]
      }
    );
  }

  const { recipient, street, city, postalCode, country } = saved;
  return { recipient, street, city, postalCode, country };
}

/** i.e. WS-20260927-4F7K2Q, readable on the phone and hard to guess. */
function orderNumber(): string {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const suffix = randomBytes(4).toString('hex').slice(0, 6).toUpperCase();
  return `WS-${date}-${suffix}`;
}
