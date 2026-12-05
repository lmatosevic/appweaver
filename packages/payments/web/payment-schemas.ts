import { Type } from 'typebox';

const Id = Type.Object({
  id: Type.String({ description: 'The ID of the record' })
});

const GatewayChoice = {
  gateway: Type.Optional(
    Type.String({
      description:
        'The name of the gateway. Default: by country, then the default one.'
    })
  ),
  country: Type.Optional(
    Type.String({
      description:
        'The country of the customer, an ISO 3166-1 alpha-2 code, selecting the gateway',
      minLength: 2,
      maxLength: 2
    })
  )
};

const NextAction = Type.Object(
  {
    type: Type.Union([
      Type.Literal('none'),
      Type.Literal('confirm'),
      Type.Literal('redirect')
    ]),
    clientSecret: Type.Optional(
      Type.String({
        description:
          'Confirmed by the client library of the gateway, for `confirm`'
      })
    ),
    publicKey: Type.Optional(
      Type.String({
        description: 'The public key of the gateway, for `confirm`'
      })
    ),
    url: Type.Optional(
      Type.String({
        description: 'The page of the gateway to open, for `redirect`'
      })
    )
  },
  { description: 'What the client does next to complete the payment' }
);

const Record = Type.Object({}, { additionalProperties: true });

export const paymentSchemas = {
  Id,
  NextAction,
  SetupBody: Type.Object(GatewayChoice),
  SetupResponse: Type.Object({ nextAction: NextAction }),
  PortalBody: Type.Object({
    ...GatewayChoice,
    returnUrl: Type.Optional(
      Type.String({
        description: 'Where the page sends the user back',
        format: 'uri'
      })
    )
  }),
  PortalResponse: Type.Object({ url: Type.String() }),
  SubscribeBody: Type.Object({
    ...GatewayChoice,
    plan: Type.String({ description: 'The key of the plan' }),
    quantity: Type.Optional(Type.Integer({ minimum: 1 })),
    paymentMethodId: Type.Optional(
      Type.String({
        description:
          'A saved payment method. Default: the default one of the customer.'
      })
    )
  }),
  SubscriptionCheckoutBody: Type.Object({
    ...GatewayChoice,
    plan: Type.String({ description: 'The key of the plan' }),
    quantity: Type.Optional(Type.Integer({ minimum: 1 }))
  }),
  SubscriptionResponse: Type.Object({
    subscription: Record,
    nextAction: NextAction
  }),
  CancelSubscriptionBody: Type.Object({
    atPeriodEnd: Type.Optional(
      Type.Boolean({
        description: 'Keep the subscription until the end of its period',
        default: true
      })
    )
  }),
  ChangePlanBody: Type.Object({
    plan: Type.String({ description: 'The key of the new plan' }),
    quantity: Type.Optional(Type.Integer({ minimum: 1 }))
  }),
  RefundBody: Type.Object({
    amount: Type.Optional(
      Type.Integer({
        description:
          'The amount in minor units. Default: what is left of the payment.',
        minimum: 1
      })
    ),
    reason: Type.Optional(Type.String({ maxLength: 500 }))
  }),
  CaptureBody: Type.Object({
    amount: Type.Optional(
      Type.Integer({
        description:
          'A part of the authorized amount, in minor units. Default: all.',
        minimum: 1
      })
    )
  }),
  Record
};
