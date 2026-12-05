import { AuthUser } from '@appweaver/common';
import { createPolicy, createService } from '@appweaver/data';
import { isPaymentAdmin, ownerPolicy, READ_ACTIONS } from './policies';

// The resources of the recurring payments, loaded with `payments.subscriptions.enabled` only
export { default as paymentPlan } from './payment-plan/model';
export { default as paymentSubscription } from './payment-subscription/model';
export { default as paymentInvoice } from './payment-invoice/model';

export const paymentPlanService = createService({ modelName: 'PaymentPlan' });
export const paymentSubscriptionService = createService({
  modelName: 'PaymentSubscription'
});
export const paymentInvoiceService = createService({
  modelName: 'PaymentInvoice'
});

export const paymentSubscriptionPolicy = ownerPolicy('PaymentSubscription');
export const paymentInvoicePolicy = ownerPolicy('PaymentInvoice');

// The plans are read by everyone, the inactive ones by the admin roles only
export const paymentPlanPolicy = createPolicy({
  modelName: 'PaymentPlan',
  checkAccess: (_user, _resource, action) => READ_ACTIONS.includes(action),
  readRestrictions: (user: AuthUser | null) =>
    isPaymentAdmin(user) ? {} : { active: true }
});
