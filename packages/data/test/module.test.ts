import path from 'node:path';
import { configOverrides } from '@appweaver/common';
import { sourceLoggerNames } from '@appweaver/testing';
import * as sections from '../config';
import manifest from '../module';

describe('module', () => {
  test('lists every config section of the package', () => {
    // A section is frozen, unlike the enums exported beside it
    const all = Object.values(sections).filter((value) =>
      Object.isFrozen(value)
    );

    expect(new Set(manifest.config)).toEqual(new Set(all));
  });

  test('lists every logger of the package', () => {
    expect([...(manifest.loggers ?? [])].sort()).toEqual(
      sourceLoggerNames(path.join(__dirname, '..'))
    );
  });

  test('refuses to load the models while a removed key of 2.x is set', async () => {
    configOverrides.SECURITY_ACCOUNT_2FA_KEEP_DATABASE_TABLE = true;
    try {
      await expect(manifest.resources!()).rejects.toThrow(
        'SECURITY_ACCOUNT_2FA_KEEP_DATABASE_TABLE'
      );
    } finally {
      delete configOverrides.SECURITY_ACCOUNT_2FA_KEEP_DATABASE_TABLE;
    }
  });

  test('loads the models', async () => {
    expect(Object.keys((await manifest.resources!()) as object)).toContain(
      'apiKey'
    );
  });
});
