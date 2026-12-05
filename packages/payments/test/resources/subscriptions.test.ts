import { configOverrides, ResourceModel } from '@appweaver/common';
import { buildPrismaSchema } from '@appweaver/cli/generate/generate-prisma-schema';
import { context } from '@appweaver/core/internal';
import { linkModels, resetContext } from '@appweaver/testing';
import manifest from '../../module';

// The utils barrel of the CLI loads `fkill` (ESM only), which the schema builder never calls
jest.mock('../../../cli/utils', () => {
  const pathUtil = jest.requireActual('../../../cli/utils/path-util');
  return {
    ensureDirExists: pathUtil.ensureDirExists,
    relativePathFrom: pathUtil.relativePathFrom,
    runProcess: jest.fn()
  };
});

// The models read the config once, when their files are loaded: the ones with the subscriptions on are in the test
// of the resources
describe('subscription resources', () => {
  let exported: Record<string, unknown>;
  let schema: string;

  beforeAll(async () => {
    resetContext();
    configOverrides.PAYMENTS_SUBSCRIPTIONS_ENABLED = false;
    exported = (await manifest.resources!()) as Record<string, unknown>;
    linkModels();
    const models: Record<string, ResourceModel> = Object.fromEntries(
      context.resource.models
    );
    schema = buildPrismaSchema(models, 'prisma/schema.prisma', 'prisma/client');
  });

  afterAll(() => {
    delete configOverrides.PAYMENTS_SUBSCRIPTIONS_ENABLED;
    resetContext();
  });

  test('leaves out the models, services and policies of the subscriptions when they are off', () => {
    expect([...context.resource.models.keys()].sort()).toEqual([
      'Payment',
      'PaymentCustomer',
      'PaymentEvent',
      'PaymentMethod',
      'PaymentTransaction',
      'PaymentWebhookEvent'
    ]);
    expect([...context.resource.services.keys()].sort()).toEqual(
      [...context.resource.models.keys()].sort()
    );
    expect([...context.resource.policies.keys()].sort()).toEqual(
      [...context.resource.models.keys()].sort()
    );
    expect(Object.keys(exported)).not.toContain('paymentSubscription');
    expect(Object.keys(exported)).not.toContain('paymentPlanService');
    expect(Object.keys(exported)).not.toContain('paymentInvoicePolicy');
  });

  test('generates no table and no column of the subscriptions', () => {
    expect(schema).toContain('model Payment {');
    expect(schema).toContain('model PaymentCustomer {');
    expect(schema).not.toMatch(/model Payment(Plan|Subscription|Invoice) /);
    expect(schema).not.toMatch(
      /PaymentSubscription|PaymentInvoice|PaymentPlan/
    );
    const payment = /model Payment \{[^}]*\}/.exec(schema)![0];
    expect(payment).not.toContain('subscription');
    expect(payment).not.toContain('invoices');
    expect(payment).toMatch(/customer\s+PaymentCustomer\?/);
    expect(payment).toMatch(/transactions\s+PaymentTransaction\[\]/);
  });

  test('keeps the references of the events to a subscription and an invoice as plain columns', () => {
    const event = /model PaymentEvent \{[^}]*\}/.exec(schema)![0];
    expect(event).toMatch(/subscriptionId\s+String\?/);
    expect(event).toMatch(/invoiceId\s+String\?/);
  });
});
