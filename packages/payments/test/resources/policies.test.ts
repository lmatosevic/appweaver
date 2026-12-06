import { ActionType, AuthUser, configOverrides } from '@appweaver/common';
import {
  isPaymentAdmin,
  paymentCustomerPolicy,
  paymentEventPolicy,
  paymentMethodPolicy,
  paymentPolicy,
  paymentTransactionPolicy,
  paymentWebhookEventPolicy
} from '../../resources/policies';
import {
  paymentInvoicePolicy,
  paymentPlanPolicy,
  paymentSubscriptionPolicy
} from '../../resources/subscriptions';

const user = (id: number, ...roles: string[]) =>
  ({ id, roles: roles.map((name) => ({ name })) }) as unknown as AuthUser;

const admin = user(1, 'Admin');
const customer = user(2, 'User');
const READ: ActionType[] = ['find', 'query', 'aggregate'];
const WRITE: ActionType[] = ['create', 'update', 'delete'];

describe('payment policies', () => {
  afterEach(() => {
    delete configOverrides.PAYMENTS_ROUTES_ADMIN_ROLES;
  });

  describe('isPaymentAdmin', () => {
    test('tells the users with an admin role of the config', () => {
      expect(isPaymentAdmin(admin)).toBe(true);
      expect(isPaymentAdmin(customer)).toBe(false);
      expect(isPaymentAdmin(null)).toBe(false);
      expect(isPaymentAdmin(undefined)).toBe(false);

      configOverrides.PAYMENTS_ROUTES_ADMIN_ROLES = ['Billing'];
      expect(isPaymentAdmin(admin)).toBe(false);
      expect(isPaymentAdmin(user(3, 'Billing'))).toBe(true);
    });
  });

  describe.each([
    ['Payment', paymentPolicy],
    ['PaymentMethod', paymentMethodPolicy],
    ['PaymentTransaction', paymentTransactionPolicy],
    ['PaymentSubscription', paymentSubscriptionPolicy],
    ['PaymentInvoice', paymentInvoicePolicy]
  ])('%s', (_name, policy) => {
    test('is read by its user and the admin roles, and written by nobody', () => {
      for (const action of READ) {
        expect(policy.checkAccess!(customer, undefined as never, action)).toBe(
          true
        );
      }
      for (const action of WRITE) {
        expect(policy.checkAccess!(admin, undefined as never, action)).toBe(
          false
        );
      }
      expect(
        policy.readRestrictions!(customer, undefined as never, 'query')
      ).toEqual({
        userId: '2'
      });
      expect(
        policy.readRestrictions!(admin, undefined as never, 'query')
      ).toEqual({});
      expect(
        policy.readRestrictions!(null, undefined as never, 'query')
      ).toEqual({
        userId: ''
      });
    });
  });

  describe('PaymentPlan', () => {
    test('shows the active plans to everyone, all of them to the admin roles', () => {
      expect(
        paymentPlanPolicy.checkAccess!(null, undefined as never, 'query')
      ).toBe(true);
      expect(
        paymentPlanPolicy.checkAccess!(admin, undefined as never, 'update')
      ).toBe(false);
      expect(
        paymentPlanPolicy.readRestrictions!(null, undefined as never, 'query')
      ).toEqual({ active: true });
      expect(
        paymentPlanPolicy.readRestrictions!(admin, undefined as never, 'query')
      ).toEqual({});
    });
  });

  describe.each([
    ['PaymentCustomer', paymentCustomerPolicy],
    ['PaymentEvent', paymentEventPolicy],
    ['PaymentWebhookEvent', paymentWebhookEventPolicy]
  ])('%s', (_name, policy) => {
    test('is read by the admin roles only', () => {
      expect(policy.checkAccess!(admin, undefined as never, 'find')).toBe(true);
      expect(policy.checkAccess!(admin, undefined as never, 'delete')).toBe(
        false
      );
      expect(policy.checkAccess!(customer, undefined as never, 'find')).toBe(
        false
      );
      expect(policy.checkAccess!(null, undefined as never, 'query')).toBe(
        false
      );
    });
  });
});
