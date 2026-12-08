import { Type } from 'typebox';
import { AuthSource, ErrorCode } from '@appweaver/common';
import { currentAuthUser } from '@appweaver/core';
import {
  blockchainConfig,
  MOCK_NETWORK,
  mockChain,
  networkRegistry
} from '@appweaver/blockchain';
import { errorResponses, registerRoute } from '@appweaver/web';
import db from '@db/client';
import { ShopErrors } from '@/errors';
import { payOrderInUsdc, USDC } from './usdc-payments';

// Without a network in the config the blockchain module runs on its built-in
// `mock` one, a chain kept in the process that no wallet reaches and that is
// refused in production. This file plays its two missing parts in dev and in
// the tests, as the page of the `fake` gateway does for the card payments: the
// USDC token, and the wallet of the customer sending the transfer
if (networkRegistry().network().driver === MOCK_NETWORK) {
  mockChain().token(blockchainConfig.CONTRACTS[USDC].address!, {
    name: 'USD Coin',
    symbol: 'USDC',
    decimals: 6
  });

  registerRoute((router) => {
    router.post(
      '/orders/:id/pay/usdc/mock',
      {
        schema: {
          tags: ['Orders'],
          summary: 'Pay an order in USDC on the mock network',
          description:
            'On the `mock` network only: sends the quoted amount from the linked wallet of the customer and mines ' +
            'the blocks making the transfer final. The order is paid once the events job has read it.',
          params: Type.Object({ id: Type.String() }),
          response: {
            200: Type.Object({ transactionHash: Type.String() }),
            ...errorResponses(
              ErrorCode.ResourceNotFound,
              ShopErrors.OrderStatusConflict,
              ShopErrors.WalletRequired
            )
          }
        }
      },
      async (req) => {
        const user = currentAuthUser()!;
        const payment = await payOrderInUsdc(req.params.id, user);
        const wallet = await db.connectedAccount.findFirstOrThrow({
          where: { userId: Number(user.id), provider: AuthSource.Wallet }
        });

        const chain = mockChain();
        const { transactionHash } = chain.emit(payment.token, 'Transfer', {
          from: wallet.providerAccountId.split(':').pop(),
          to: payment.receiver,
          value: BigInt(payment.value)
        });
        chain.mine(networkRegistry().network().confirmations);
        return { transactionHash };
      }
    );
  });
}
