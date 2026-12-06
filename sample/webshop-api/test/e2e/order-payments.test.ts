import { Application, createApp, inject } from '@appweaver/core';
import { Database } from '@appweaver/common';
import { resetTestData } from './support/reset';
import {
  ADDRESS,
  createRoles,
  eventually,
  payOrder,
  product,
  registerCustomer,
  request
} from './support/fixtures';

/**
 * The payments of the orders, made on the hosted page of a gateway of
 * `@appweaver/payments`: the `fake` one here, Stripe with its keys set. The
 * events of a payment move its order, and a cancelled order gives its money
 * back.
 */
describe('Order payments', () => {
  let app: Application;
  let customer: Awaited<ReturnType<typeof registerCustomer>>;
  let other: Awaited<ReturnType<typeof registerCustomer>>;

  const db = () => inject<any>(Database).client();

  const checkout = async (sku: string, price: number) => {
    const item = await product(sku, price, 3);
    const { body } = await request(app, 'POST', '/checkout', {
      headers: customer.auth,
      payload: {
        items: [{ product: item.id, quantity: 1 }],
        shippingAddress: ADDRESS
      }
    });
    return { order: body, item };
  };

  /** Waits for the order to leave the status, moved by the events of its payment. */
  const statusOf = (orderId: string, left = 'Pending', timeout?: number) =>
    eventually(
      async () =>
        (await db().order.findUnique({ where: { id: orderId } })).status,
      (status) => status !== left,
      timeout
    );

  const stockOf = async (productId: number) =>
    (await db().product.findUnique({ where: { id: productId } })).stock;

  const paymentOf = (orderId: string) =>
    db().payment.findFirst({ where: { reference: orderId } });

  const cancel = (orderId: string) =>
    request(app, 'POST', `/orders/${orderId}/cancel`, {
      headers: customer.auth
    });

  beforeAll(async () => {
    app = await createApp();
    await createRoles();

    customer = await registerCustomer(app, 'Pia');
    other = await registerCustomer(app, 'Omar');
  }, 30_000);

  afterAll(async () => {
    await app.stop();
  });

  afterAll(resetTestData, 10_000);

  test('pays an order on the page of the gateway, with one payment', async () => {
    const { order } = await checkout('PAYCBL', 1499);

    const page = await payOrder(app, customer.auth, order.id, 'open');
    const again = await payOrder(app, customer.auth, order.id);

    // Asked for twice, the order has the same page
    expect(again).toBe(page);
    expect(await statusOf(order.id)).toBe('Paid');
    expect(await db().payment.count({ where: { reference: order.id } })).toBe(
      1
    );
    expect(await paymentOf(order.id)).toMatchObject({
      provider: 'fake',
      status: 'succeeded',
      amount: BigInt(order.total),
      currency: 'EUR',
      userId: String(customer.id),
      referenceType: 'Order'
    });
  });

  test('refuses the payment of a paid order, and of the order of another customer', async () => {
    const { order } = await checkout('PAYSTRAP', 2500);

    const foreign = await request(app, 'POST', `/orders/${order.id}/pay`, {
      headers: other.auth
    });
    await payOrder(app, customer.auth, order.id);
    await statusOf(order.id);
    const twice = await request(app, 'POST', `/orders/${order.id}/pay`, {
      headers: customer.auth
    });

    expect(foreign.status).toBe(404);
    expect(twice.status).toBe(409);
    expect(twice.body.code).toBe('ORDER_STATUS_CONFLICT');
  });

  test('fails an order whose payment page expired, giving the stock back', async () => {
    const { order, item } = await checkout('PAYPIANO', 1_500_000);

    await payOrder(app, customer.auth, order.id, 'cancel');

    expect(await statusOf(order.id)).toBe('PaymentFailed');
    expect(await stockOf(item.id)).toBe(3);
    expect((await paymentOf(order.id)).status).toBe('canceled');
  });

  test('refunds a paid order that is cancelled', async () => {
    const { order, item } = await checkout('PAYAMP', 45000);
    await payOrder(app, customer.auth, order.id);
    await statusOf(order.id);

    const { body } = await cancel(order.id);

    expect(body.status).toBe('Cancelled');
    expect(await stockOf(item.id)).toBe(3);
    expect(await paymentOf(order.id)).toMatchObject({
      status: 'succeeded',
      amountCaptured: BigInt(order.total),
      amountRefunded: BigInt(order.total)
    });
  });

  test('closes the payment page of a cancelled order', async () => {
    const { order } = await checkout('PAYDAC', 30000);
    const page = await payOrder(app, customer.auth, order.id, 'open');

    await cancel(order.id);
    // The customer still has the page open, and pays on it
    await app.server.inject({ method: 'GET', url: `${page}?outcome=pay` });

    expect(await paymentOf(order.id)).toMatchObject({
      status: 'canceled',
      amountCaptured: 0n
    });
    // No event of the payment moves the order again
    expect(await statusOf(order.id, 'Cancelled', 500)).toBe('Cancelled');
  });
});
