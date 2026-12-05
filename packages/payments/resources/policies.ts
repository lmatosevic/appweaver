import { ActionType, AuthUser } from '@appweaver/common';
import { createPolicy, hasRoles } from '@appweaver/data';
import { paymentsRoutesConfig } from '../config';

const READ_ACTIONS: ActionType[] = ['find', 'query', 'aggregate'];

/** Tells whether a user reads the payment records of every user, and captures and refunds the payments. */
export function isPaymentAdmin(user: AuthUser | null | undefined): boolean {
  return !!user && hasRoles(user, paymentsRoutesConfig.ADMIN_ROLES);
}

/**
 * The policy of the records of a user: read by their user and the admin roles, and written by the module only, never
 * through a route.
 */
function ownerPolicy(modelName: string) {
  return createPolicy({
    modelName,
    checkAccess: (_user, _resource, action) => READ_ACTIONS.includes(action),
    readRestrictions: (user: AuthUser | null) =>
      isPaymentAdmin(user) ? {} : { userId: String(user?.id ?? '') }
  });
}

export const paymentPolicy = ownerPolicy('Payment');
export const paymentMethodPolicy = ownerPolicy('PaymentMethod');
export const paymentTransactionPolicy = ownerPolicy('PaymentTransaction');
export const paymentSubscriptionPolicy = ownerPolicy('PaymentSubscription');
export const paymentInvoicePolicy = ownerPolicy('PaymentInvoice');

// The plans are read by everyone, the inactive ones by the admin roles only
export const paymentPlanPolicy = createPolicy({
  modelName: 'PaymentPlan',
  checkAccess: (_user, _resource, action) => READ_ACTIONS.includes(action),
  readRestrictions: (user: AuthUser | null) =>
    isPaymentAdmin(user) ? {} : { active: true }
});

/** The policy of the records of the module itself, read by the admin roles. */
function adminPolicy(modelName: string) {
  return createPolicy({
    modelName,
    checkAccess: (user, _resource, action) =>
      READ_ACTIONS.includes(action) && isPaymentAdmin(user)
  });
}

export const paymentCustomerPolicy = adminPolicy('PaymentCustomer');
export const paymentEventPolicy = adminPolicy('PaymentEvent');
export const paymentWebhookEventPolicy = adminPolicy('PaymentWebhookEvent');
