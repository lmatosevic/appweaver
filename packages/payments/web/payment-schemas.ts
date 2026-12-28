import { TObject, Type } from 'typebox';
import { createSchemaModel } from '@appweaver/core';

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
    type: Type.Enum(['none', 'confirm', 'redirect']),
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
  {
    $id: 'PaymentsNextAction',
    description: 'What the client does next to complete the payment'
  }
);

const Record = Type.Object({}, { additionalProperties: true });

/** A body or an answer as a model of the OpenAPI document, named `Payments<Name>`. */
const model = <T extends TObject>(name: string, schema: T): T =>
  createSchemaModel(schema, { name: `Payments${name}` });

/**
 * Builds the schemas of the routes. The bodies and the answers are models of the OpenAPI document, named
 * `Payments<Name>`, which the generated client names its types after.
 */
export function paymentRouteSchemas() {
  const nextAction = createSchemaModel(NextAction);

  return {
    Id,
    Record,
    SetupBody: model('SetupRequest', Type.Object(GatewayChoice)),
    SetupResponse: model('SetupResponse', Type.Object({ nextAction })),
    PortalBody: model(
      'PortalRequest',
      Type.Object({
        ...GatewayChoice,
        returnUrl: Type.Optional(
          Type.String({
            description: 'Where the page sends the user back',
            format: 'uri'
          })
        )
      })
    ),
    PortalResponse: model(
      'PortalResponse',
      Type.Object({ url: Type.String() })
    ),
    RefundBody: model(
      'RefundRequest',
      Type.Object({
        amount: Type.Optional(
          Type.Integer({
            description:
              'The amount in minor units. Default: what is left of the payment.',
            minimum: 1
          })
        ),
        reason: Type.Optional(Type.String({ maxLength: 500 }))
      })
    ),
    CaptureBody: model(
      'CaptureRequest',
      Type.Object({
        amount: Type.Optional(
          Type.Integer({
            description:
              'A part of the authorized amount, in minor units. Default: all.',
            minimum: 1
          })
        )
      })
    )
  };
}

/** Builds the schemas of the routes of the subscriptions, models of the OpenAPI document as the other ones. */
export function subscriptionRouteSchemas() {
  const nextAction = createSchemaModel(NextAction);
  const idempotencyKey = Type.Optional(
    Type.String({
      description:
        'A key of the client, i.e. a UUID made when its form opens: a repeated request with it never subscribes twice.',
      minLength: 1,
      maxLength: 128
    })
  );

  return {
    SubscribeBody: model(
      'SubscribeRequest',
      Type.Object({
        ...GatewayChoice,
        plan: Type.String({ description: 'The key of the plan' }),
        quantity: Type.Optional(Type.Integer({ minimum: 1 })),
        paymentMethodId: Type.Optional(
          Type.String({
            description:
              'A saved payment method. Default: the default one of the customer.'
          })
        ),
        idempotencyKey
      })
    ),
    SubscriptionCheckoutBody: model(
      'CheckoutRequest',
      Type.Object({
        ...GatewayChoice,
        plan: Type.String({ description: 'The key of the plan' }),
        quantity: Type.Optional(Type.Integer({ minimum: 1 })),
        idempotencyKey
      })
    ),
    SubscriptionResponse: model(
      'SubscriptionResponse',
      Type.Object({ subscription: Record, nextAction })
    ),
    CancelSubscriptionBody: model(
      'CancelSubscriptionRequest',
      Type.Object({
        atPeriodEnd: Type.Optional(
          Type.Boolean({
            description: 'Keep the subscription until the end of its period',
            default: true
          })
        )
      })
    ),
    ChangePlanBody: model(
      'ChangePlanRequest',
      Type.Object({
        plan: Type.String({ description: 'The key of the new plan' }),
        quantity: Type.Optional(Type.Integer({ minimum: 1 }))
      })
    )
  };
}
