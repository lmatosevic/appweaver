import { Type } from 'typebox';
import { ErrorCode } from '@appweaver/common';
import { currentAuthUser } from '@appweaver/core';
import { errorResponses, registerRoute } from '@appweaver/web';
import { ShopErrors } from '@/errors';
import { Role } from '@/features/access/roles';
import { payOrder } from '@/features/payments/order-payments';
import { payOrderInUsdc } from '@/features/payments/usdc-payments';
import { cancelOrder, deliverOrder, shipOrder } from './order-status';

const orderErrors = errorResponses(
  ErrorCode.ResourceNotFound,
  ShopErrors.OrderStatusConflict
);

const params = Type.Object({ id: Type.String() });

registerRoute((router) => {
  router.post(
    '/orders/:id/pay',
    {
      schema: {
        tags: ['Orders'],
        summary: 'Pay an order',
        description:
          'Opens the page of the payment gateway for a pending order and returns its URL, where the customer is sent ' +
          'to pay. The order is paid once the gateway reports the payment, a moment after the customer is back.',
        params,
        response: {
          200: Type.Object({
            url: Type.String({
              format: 'uri',
              description: 'The payment page of the order'
            })
          }),
          ...orderErrors,
          ...errorResponses(
            ErrorCode.PaymentGatewayFailed,
            ErrorCode.PaymentGatewayUnavailable
          )
        }
      }
    },
    async (req) => payOrder(req.params.id, currentAuthUser()!)
  );

  router.post(
    '/orders/:id/pay/usdc',
    {
      schema: {
        tags: ['Orders'],
        summary: 'Pay an order in USDC',
        description:
          'Returns the amount of USDC a pending order costs, quoted the first time it is asked, and the address of ' +
          'the shop to send it to, from a wallet linked to the account (`POST /auth/wallet/link`). The order is paid ' +
          'once the transfer is final on the network, which takes its confirmations.',
        params,
        response: {
          200: Type.Object({
            network: Type.String({ example: 'base' }),
            chainId: Type.Optional(Type.Integer({ example: 8453 })),
            token: Type.String({ description: 'The address of USDC' }),
            receiver: Type.String({ description: 'The address of the shop' }),
            amount: Type.String({ example: '16.489' }),
            value: Type.String({
              description: 'The amount in the base units of the token',
              example: '16489000'
            })
          }),
          ...orderErrors,
          ...errorResponses(ShopErrors.WalletRequired)
        }
      }
    },
    async (req) => payOrderInUsdc(req.params.id, currentAuthUser()!)
  );

  router.post(
    '/orders/:id/cancel',
    {
      schema: {
        tags: ['Orders'],
        summary: 'Cancel an order',
        description:
          'An order that has not shipped yet. The stock and the coupon are released, and a made payment is refunded.',
        params,
        response: {
          200: Type.Ref('OrderSingle'),
          ...orderErrors
        }
      }
    },
    async (req) => cancelOrder(req.params.id, currentAuthUser() ?? null)
  );
});

// Called by the warehouse partner with its API key, or by an admin
registerRoute(
  (router) => {
    router.post(
      '/orders/:id/ship',
      {
        schema: {
          tags: ['Fulfillment'],
          summary: 'Mark a paid order as shipped',
          description: 'The customer is emailed the tracking number.',
          params,
          body: Type.Object({
            carrier: Type.String({
              minLength: 2,
              maxLength: 50,
              example: 'UPS'
            }),
            trackingNumber: Type.String({
              minLength: 4,
              maxLength: 100,
              example: 'UPS123456789'
            })
          }),
          response: {
            200: Type.Ref('OrderSingle'),
            ...orderErrors
          }
        }
      },
      async (req) => shipOrder(req.params.id, req.body)
    );

    router.post(
      '/orders/:id/deliver',
      {
        schema: {
          tags: ['Fulfillment'],
          summary: 'Mark a shipped order as delivered',
          params,
          response: {
            200: Type.Ref('OrderSingle'),
            ...orderErrors
          }
        }
      },
      async (req) => deliverOrder(req.params.id)
    );
  },
  {
    auth: ['apiKey', 'jwt'],
    roles: [Role.Fulfillment, Role.Admin]
  }
);
