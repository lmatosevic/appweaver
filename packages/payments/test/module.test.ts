import fs from 'node:fs';
import path from 'node:path';
import { Database, Queue } from '@appweaver/common';
import { resetContext, sourceLoggerNames } from '@appweaver/testing';
import {
  paymentsConfig,
  paymentsEmailsConfig,
  paymentsRoutesConfig,
  paymentsSubscriptionsConfig,
  paymentsWebhooksConfig
} from '../config';
import manifest from '../module';

describe('module', () => {
  afterAll(() => {
    resetContext();
  });

  test('lists every logger of the package', () => {
    expect([...(manifest.loggers ?? [])].sort()).toEqual(
      sourceLoggerNames(path.join(__dirname, '..'))
    );
  });

  test('declares the config sections and what the module needs', () => {
    expect(manifest.name).toBe('@appweaver/payments');
    expect(manifest.requires).toEqual(['@appweaver/data']);
    expect(manifest.config).toEqual([
      paymentsConfig,
      paymentsWebhooksConfig,
      paymentsRoutesConfig,
      paymentsSubscriptionsConfig,
      paymentsEmailsConfig
    ]);
    for (const service of manifest.services ?? []) {
      expect(service.requires).toEqual([Database, Queue]);
    }
  });

  test('loads one class from each service file', async () => {
    const names: string[] = [];
    for (const service of manifest.services ?? []) {
      const exported = Object.values(
        (await service.load()) as Record<string, unknown>
      ).filter((value) => typeof value === 'function');
      // The loader defines the first constructor of a file, so a service file exports its class only
      expect(exported).toHaveLength(1);
      names.push((exported[0] as { name: string }).name);
    }

    expect(names).toEqual([
      'PaymentEvents',
      'PaymentsService',
      'SubscriptionsService'
    ]);
  });

  test('ships the tasks, the translations and the email templates', () => {
    for (const dir of [manifest.tasks, manifest.locales, manifest.templates]) {
      expect(fs.existsSync(dir as string)).toBe(true);
    }
    expect(fs.readdirSync(manifest.tasks as string).sort()).toEqual([
      'payments-replay.ts',
      'payments-sync-plans.ts'
    ]);
    const emails = fs.readdirSync(
      path.join(manifest.templates as string, 'emails')
    );
    for (const name of [
      'payment-receipt',
      'payment-failed',
      'payment-refunded',
      'payment-action-required',
      'subscription-canceled',
      'subscription-trial-ending'
    ]) {
      expect(emails).toContain(`${name}.html.hbs`);
      expect(emails).toContain(`${name}.subject.hbs`);
    }
  });

  test('loads the models, the jobs and the routes', async () => {
    resetContext();

    await expect(manifest.resources!()).resolves.toHaveProperty('payment');
    await expect(manifest.setup!({} as never)).resolves.toBeUndefined();
  });
});
