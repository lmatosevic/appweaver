import {
  ApplicationError,
  AuthSource,
  AuthUser,
  createLogger
} from '@appweaver/common';
import { CacheService, inject } from '@appweaver/core';
import {
  BlockchainEventRecord,
  BlockchainService,
  formatUnits,
  onContractEvent,
  parseUnits
} from '@appweaver/blockchain';
import db from '@db/client';
import { shopConfig } from '@/config';
import { ShopErrors } from '@/errors';
import { sendOrderEmail } from '@/features/orders/order-emails';
import { pendingOrder, releaseOrderPayment } from './order-payments';

const logger = createLogger('orders');

/** The token contract of `blockchain.contracts`. */
export const USDC = 'usdc';

export type UsdcPayment = {
  network: string;
  chainId?: number;
  token: string;
  receiver: string;
  amount: string;
  value: string;
};

/**
 * Tells a customer how to pay a pending order in USDC: the token, the address
 * of the shop and the amount, quoted the first time and kept on the order.
 * The shop has one address, not one per order, so the transfer is matched by
 * its sender: a wallet the customer linked to their account, by signing a
 * message with it (`POST /auth/wallet/link` of the wallet sign-in).
 */
export async function payOrderInUsdc(
  orderId: string,
  user: AuthUser
): Promise<UsdcPayment> {
  const order = await pendingOrder(orderId, user);
  const wallets = await db.connectedAccount.count({
    where: { userId: order.customerId, provider: AuthSource.Wallet }
  });
  if (wallets === 0) {
    throw new ApplicationError(
      ShopErrors.WalletRequired,
      'Link the wallet you pay from to your account first',
      {}
    );
  }

  const blockchain = inject(BlockchainService);
  const token = await blockchain.getToken(USDC);
  let value = order.usdcAmount;
  if (!value) {
    // Amounts are integers of the smallest unit: the cents of the order times
    // the base units of USDC a euro costs
    const perEuro = parseUnits(shopConfig.USDC_PER_EUR, token.decimals);
    value = ((BigInt(order.total) * perEuro) / 100n).toString();
    await db.order.update({
      where: { id: order.id },
      data: { usdcAmount: value }
    });
  }

  const network = await blockchain.network();
  return {
    network: network.name,
    chainId: network.chainId,
    token: token.address,
    receiver: shopConfig.USDC_RECEIVER,
    amount: formatUnits(BigInt(value), token.decimals),
    value
  };
}

// Every USDC transfer to the shop, read by the events job of the blockchain
// module once its block has the confirmations of the network, so a paid order
// is never undone by a reorganization of the chain. The handler gets the
// stored event at least once, also after a downtime
onContractEvent(
  {
    name: 'usdc-payments',
    contract: USDC,
    event: 'Transfer',
    filter: { to: shopConfig.USDC_RECEIVER }
  },
  settleTransfer
);

/**
 * Pays the order a transfer was made for: the oldest pending one of the
 * customer owning the sending wallet, quoted at exactly its amount. A transfer
 * matching none (another wallet, another amount, an order cancelled in the
 * meantime) is logged for the staff, who refund it by hand.
 */
async function settleTransfer(event: BlockchainEventRecord): Promise<void> {
  const transfer = `${event.transactionHash}:${event.logIndex}`;
  if (await db.order.findUnique({ where: { usdcTransfer: transfer } })) {
    // Delivered again
    return;
  }

  const from = String(event.args.from).toLowerCase();
  // The integers of a stored event are decimal strings, as the quote is
  const value = String(event.args.value);
  const { chainId } = await inject(BlockchainService).network(event.network);

  // The accounts of the wallet sign-in: a wallet signing with its key is the
  // same account on every chain, a smart contract wallet one of its chain
  const wallet = await db.connectedAccount.findFirst({
    where: {
      provider: AuthSource.Wallet,
      providerAccountId: { in: [`eip155:${from}`, `eip155:${chainId}:${from}`] }
    }
  });
  const order =
    wallet &&
    (await db.order.findFirst({
      where: {
        customerId: wallet.userId,
        status: 'Pending',
        usdcAmount: value
      },
      orderBy: { createdAt: 'asc' }
    }));
  // The unique transfer keeps two deliveries from paying two orders: the
  // second one fails here, and returns above when it is retried
  const paid = order
    ? await db.order.updateMany({
        where: { id: order.id, status: 'Pending' },
        data: { status: 'Paid', paidAt: new Date(), usdcTransfer: transfer }
      })
    : { count: 0 };
  if (!order || paid.count === 0) {
    logger.warn(
      { transfer, from, value, network: event.network },
      'USDC transfer matching no pending order, to be refunded by hand'
    );
    return;
  }

  // A page of the payment gateway the customer opened too is closed
  await releaseOrderPayment(order.id);
  await inject(CacheService).invalidateCache('Order', 'update');
  await sendOrderEmail('confirmed', { id: order.id });
}
