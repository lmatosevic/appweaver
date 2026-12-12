import {
  Application,
  createApp,
  inject,
  MaintenanceService
} from '@appweaver/core';
import { Database } from '@appweaver/common';
import {
  blockchainConfig,
  formatUnits,
  mockAddress,
  mockChain
} from '@appweaver/blockchain';

import { shopConfig } from '@/config';
import { resetTestData } from './support/reset';
import {
  ADDRESS,
  createRoles,
  eventually,
  linkWallet,
  payOrder,
  product,
  registerCustomer,
  request
} from './support/fixtures';

/**
 * The orders paid in USDC, on the `mock` network of `@appweaver/blockchain`:
 * a customer links a wallet, asks what an order costs, and the transfer of
 * that wallet to the shop pays the order once it is final. The test plays the
 * chain: it emits the transfers, mines the blocks and runs the events job.
 */
describe('USDC payments', () => {
  let app: Application;
  let customer: Awaited<ReturnType<typeof registerCustomer>>;
  let wallet: string;

  const chain = mockChain();
  const usdc = blockchainConfig.CONTRACTS.usdc.address!;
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
    return body;
  };

  const quote = (orderId: string, auth = customer.auth) =>
    request(app, 'POST', `/orders/${orderId}/pay/usdc`, { headers: auth });

  /** Reads the transfers whose blocks are final, as the job does every 15 seconds. */
  const poll = () => inject(MaintenanceService).run('blockchainEventsPoll');

  /** A transfer of USDC to the shop, in a block of its own. */
  const transfer = (from: string, value: string) =>
    chain.emit(usdc, 'Transfer', {
      from,
      to: shopConfig.USDC_RECEIVER,
      value: BigInt(value)
    });

  /** Waits for the handler of the shop to finish with a transfer. */
  const handled = (transactionHash: string) =>
    eventually(
      () => db().blockchainEvent.findFirst({ where: { transactionHash } }),
      (event: any) => event?.status === 'processed'
    );

  const orderOf = (orderId: string) =>
    db().order.findUnique({ where: { id: orderId } });

  beforeAll(async () => {
    app = await createApp();
    await createRoles();

    customer = await registerCustomer(app, 'Uma');
    wallet = await linkWallet(app, customer.auth, 'uma');
    // The listener reads the transfers made after its first run
    await poll();
  }, 30_000);

  afterAll(async () => {
    await app.stop();
  });

  afterAll(resetTestData, 10_000);

  test('quotes an order once, to a customer with a linked wallet', async () => {
    const stranger = await registerCustomer(app, 'Ugo');
    const order = await checkout('USDCCBL', 1499);

    const unlinked = await quote(order.id, stranger.auth);
    const { status, body } = await quote(order.id);
    const again = await quote(order.id);

    // The order of another customer
    expect(unlinked.status).toBe(404);
    expect(status).toBe(200);
    // The cents of the order at 1.1 USDC a euro, in the 6 decimals of the token
    const value = String(order.total * 11_000);
    expect(body).toEqual({
      network: 'mock',
      chainId: 1337,
      token: usdc,
      receiver: shopConfig.USDC_RECEIVER,
      amount: formatUnits(BigInt(value), 6),
      value
    });
    expect(again.body).toEqual(body);
    expect((await orderOf(order.id)).usdcAmount).toBe(value);
  });

  test('asks a customer without a wallet to link one', async () => {
    const walletless = await registerCustomer(app, 'Una');
    const item = await product('USDCPICK', 500, 3);
    const { body: order } = await request(app, 'POST', '/checkout', {
      headers: walletless.auth,
      payload: {
        items: [{ product: item.id, quantity: 1 }],
        shippingAddress: ADDRESS
      }
    });

    const { status, body } = await quote(order.id, walletless.auth);

    expect(status).toBe(409);
    expect(body.code).toBe('WALLET_REQUIRED');
  });

  test('pays the order once the transfer of the linked wallet is final', async () => {
    const order = await checkout('USDCAMP', 45000);
    const { body } = await quote(order.id);
    // The customer also opened the page of the payment gateway
    await payOrder(app, customer.auth, order.id, 'open');

    const { transactionHash, logIndex } = transfer(wallet, body.value);
    await poll();
    // In a block that may still be replaced
    expect((await orderOf(order.id)).status).toBe('Pending');

    chain.mine(3);
    await poll();
    await handled(transactionHash);

    expect(await orderOf(order.id)).toMatchObject({
      status: 'Paid',
      usdcTransfer: `${transactionHash}:${logIndex}`,
      paidAt: expect.any(Date)
    });
    // Its page is closed, so the order is not paid twice
    expect(
      (await db().payment.findFirst({ where: { reference: order.id } })).status
    ).toBe('canceled');
  });

  test('pays one order with one transfer', async () => {
    const first = await checkout('USDCSTRAP', 2500);
    const second = await checkout('USDCSTRAP2', 2500);
    const { body } = await quote(first.id);
    await quote(second.id);

    const { transactionHash } = transfer(wallet, body.value);
    chain.mine(3);
    await poll();
    await handled(transactionHash);

    // The older one of the two costing the same
    expect((await orderOf(first.id)).status).toBe('Paid');
    expect((await orderOf(second.id)).status).toBe('Pending');
  });

  test('leaves a transfer of another wallet or amount to the staff', async () => {
    const order = await checkout('USDCDAC', 30000);
    const { body } = await quote(order.id);

    const foreign = transfer(mockAddress('a stranger'), body.value);
    const short = transfer(wallet, String(BigInt(body.value) - 1n));
    chain.mine(3);
    await poll();
    await handled(foreign.transactionHash);
    await handled(short.transactionHash);

    expect(await orderOf(order.id)).toMatchObject({
      status: 'Pending',
      usdcTransfer: null
    });
  });

  test('plays the wallet of the customer on the mock network', async () => {
    const order = await checkout('USDCPIANO', 99900);

    const { status, body } = await request(
      app,
      'POST',
      `/orders/${order.id}/pay/usdc/mock`,
      { headers: customer.auth }
    );
    await poll();
    await handled(body.transactionHash);

    expect(status).toBe(200);
    expect((await orderOf(order.id)).status).toBe('Paid');
  });
});
