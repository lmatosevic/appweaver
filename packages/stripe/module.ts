import { defineModule } from '@appweaver/common';
import { PaymentGateway } from '@appweaver/payments';

/** The `stripe` driver of the payment gateways, on the official Stripe SDK. */
export default defineModule({
  name: '@appweaver/stripe',
  requires: ['@appweaver/payments'],
  loggers: ['payments'],
  providers: [
    {
      contract: PaymentGateway,
      name: 'stripe',
      load: () => import('./stripe-gateway')
    }
  ]
});
