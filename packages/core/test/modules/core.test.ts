import path from 'node:path';
import {
  configOverrides,
  defineModule,
  Memory,
  SessionStore
} from '@appweaver/common';
import { sourceLoggerNames } from '@appweaver/testing';
import { EnabledModule } from '../../app/discover-modules';
import { loadProviders, selectedProvider } from '../../app/load-providers';
import * as sections from '../../config';
import manifest from '../../modules/core';
import { resetContext } from '../fixtures/context-fixture';

const load = () => import('../../memory/in-memory');

const core: EnabledModule = { module: manifest, source: 'core' };

/** A module standing in for @appweaver/data, with its session store. */
const data: EnabledModule = {
  module: defineModule({
    name: '@appweaver/data',
    providers: [{ contract: SessionStore, name: 'database', load }]
  }),
  source: 'package'
};

/** A module standing in for @appweaver/redis, with the memory the instances share. */
const redis: EnabledModule = {
  module: defineModule({
    name: '@appweaver/redis',
    providers: [{ contract: Memory, name: 'redis', load }]
  }),
  source: 'package'
};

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
      sourceLoggerNames(path.join(__dirname, '../..'))
    );
  });

  describe('session store provider', () => {
    beforeEach(() => {
      resetContext();
    });

    afterEach(() => {
      for (const key of Object.keys(configOverrides)) {
        delete configOverrides[key];
      }
    });

    afterAll(() => {
      resetContext();
    });

    test('selects the shared memory for auto, before the database', async () => {
      await loadProviders([core, data, redis], __dirname);

      expect(selectedProvider(SessionStore)).toBe('memory');
    });

    test('selects the database for auto while the memory is kept in the process', async () => {
      await loadProviders([core, data], __dirname);

      expect(selectedProvider(SessionStore)).toBe('database');
    });

    test('selects the database for auto with a memory selected to stay in the process', async () => {
      configOverrides.MEMORY_PROVIDER = 'memory';

      await loadProviders([core, data, redis], __dirname);

      expect(selectedProvider(SessionStore)).toBe('database');
    });

    test('falls back to the memory for auto without a database', async () => {
      await loadProviders([core], __dirname);

      expect(selectedProvider(SessionStore)).toBe('memory');
    });

    test('selects a provider by its name whatever the memory is', async () => {
      configOverrides.SECURITY_SESSION_STORE_PROVIDER = 'database';

      await loadProviders([core, data, redis], __dirname);

      expect(selectedProvider(SessionStore)).toBe('database');
    });

    test('provides no store for none', async () => {
      configOverrides.SECURITY_SESSION_STORE_PROVIDER = 'none';

      await loadProviders([core, data, redis], __dirname);

      expect(selectedProvider(SessionStore)).toBeUndefined();
    });
  });
});
