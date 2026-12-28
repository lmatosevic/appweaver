import { ResourceModel } from '@appweaver/common';
import { buildPrismaSchema } from '@appweaver/cli/generate/generate-prisma-schema';
import { context } from '@appweaver/core/internal';
import { linkModels, resetContext } from '@appweaver/testing';
import manifest from '../module';

// The utils barrel of the CLI loads `fkill` (ESM only), which the schema builder never calls
jest.mock('../../cli/utils', () => {
  const pathUtil = jest.requireActual('../../cli/utils/path-util');
  return {
    ensureDirExists: pathUtil.ensureDirExists,
    relativePathFrom: pathUtil.relativePathFrom,
    runProcess: jest.fn()
  };
});

describe('resources', () => {
  let schema: string;

  beforeAll(async () => {
    resetContext();
    await manifest.resources!();
    linkModels();
    const models: Record<string, ResourceModel> = Object.fromEntries(
      context.resource.models
    );
    schema = buildPrismaSchema(models, 'prisma/schema.prisma', 'prisma/client');
  });

  afterAll(() => {
    resetContext();
  });

  const modelSchema = (name: string) =>
    new RegExp(`model ${name} \\{[^}]*\\}`).exec(schema)![0];

  test('declares the models of the payments', () => {
    expect([...context.resource.models.keys()].sort()).toEqual([
      'Payment',
      'PaymentCustomer',
      'PaymentEvent',
      'PaymentInvoice',
      'PaymentMethod',
      'PaymentPlan',
      'PaymentSubscription',
      'PaymentTransaction',
      'PaymentWebhookEvent'
    ]);
  });

  test('stores the amounts as big integers of minor units', () => {
    expect(modelSchema('Payment')).toMatch(/amount\s+BigInt\n/);
    expect(modelSchema('Payment')).toMatch(
      /amountCaptured\s+BigInt\s+@default\(0\)/
    );
    expect(modelSchema('Payment')).toMatch(
      /amountRefunded\s+BigInt\s+@default\(0\)/
    );
    expect(modelSchema('PaymentTransaction')).toMatch(/amount\s+BigInt\n/);
    expect(modelSchema('PaymentTransaction')).toMatch(/fee\s+BigInt\?/);
    expect(modelSchema('PaymentPlan')).toMatch(/amount\s+BigInt\n/);
    expect(modelSchema('PaymentInvoice')).toMatch(/amountDue\s+BigInt/);
    expect(modelSchema('PaymentInvoice')).toMatch(/amountPaid\s+BigInt/);
    expect(schema).not.toMatch(/amount\w*\s+(Int|Float|Decimal)/i);
  });

  test('keeps a record of a gateway and an idempotency key once', () => {
    expect(modelSchema('Payment')).toContain(
      '@@unique([provider, providerPaymentId])'
    );
    expect(modelSchema('Payment')).toMatch(
      /idempotencyKey\s+String\?\s+@unique/
    );
    expect(modelSchema('PaymentSubscription')).toMatch(
      /idempotencyKey\s+String\?\s+@unique/
    );
    expect(modelSchema('PaymentWebhookEvent')).toContain(
      '@@unique([provider, providerEventId])'
    );
    expect(modelSchema('PaymentTransaction')).toContain(
      '@@unique([provider, type, providerTransactionId])'
    );
    expect(modelSchema('PaymentCustomer')).toContain(
      '@@unique([provider, providerCustomerId])'
    );
    expect(modelSchema('PaymentMethod')).toContain(
      '@@unique([provider, providerPaymentMethodId])'
    );
    expect(modelSchema('PaymentSubscription')).toContain(
      '@@unique([provider, providerSubscriptionId])'
    );
    expect(modelSchema('PaymentInvoice')).toContain(
      '@@unique([provider, providerInvoiceId])'
    );
    expect(modelSchema('PaymentPlan')).toContain('@@unique([key, provider])');
  });

  test('never deletes the ledger of a payment with it', () => {
    expect(modelSchema('PaymentTransaction')).toContain('onDelete: Restrict');
  });
});
