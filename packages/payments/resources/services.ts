import { createService } from '@appweaver/data';

// The services of the payment models: the module writes through their database client, the routes read through them
export const paymentCustomerService = createService({
  modelName: 'PaymentCustomer'
});
export const paymentMethodService = createService({
  modelName: 'PaymentMethod'
});
export const paymentService = createService({ modelName: 'Payment' });
export const paymentTransactionService = createService({
  modelName: 'PaymentTransaction'
});
export const paymentEventService = createService({ modelName: 'PaymentEvent' });
export const paymentWebhookEventService = createService({
  modelName: 'PaymentWebhookEvent'
});
