import path from 'node:path';
import { PaymentGateway } from '@appweaver/payments';
import { sourceLoggerNames } from '@appweaver/testing';
import manifest from '../module';
import { StripeGateway } from '../stripe-gateway';

describe('module', () => {
  test('lists every logger of the package', () => {
    expect([...(manifest.loggers ?? [])].sort()).toEqual(
      sourceLoggerNames(path.join(__dirname, '..'))
    );
  });

  test('provides the stripe driver of the payment gateways', async () => {
    expect(manifest.requires).toEqual(['@appweaver/payments']);
    expect(manifest.providers).toEqual([
      { contract: PaymentGateway, name: 'stripe', load: expect.any(Function) }
    ]);
    await expect(manifest.providers![0].load()).resolves.toMatchObject({
      StripeGateway
    });
  });
});
