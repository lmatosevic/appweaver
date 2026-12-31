import { resetContext } from '@appweaver/testing';

/**
 * The barrel is what `loadResources` and the `weaver generate` CLI pull in as `@appweaver/core/resources`, so anything
 * missing from it silently disappears from downstream applications.
 */
describe('core resources barrel', () => {
  const originalEnv = { ...process.env };

  let modelNames: string[];
  let serviceNames: string[];

  beforeAll(async () => {
    // Every conditional resource is switched on, so the barrel exposes its full surface
    Object.assign(process.env, {
      SECURITY_API_KEY_ENABLED: 'true',
      DATABASE_KEEP_TABLES: 'OneTimeToken',
      SECURITY_OAUTH2_GOOGLE_ENABLED: 'true',
      SECURITY_ACCOUNT_TWO_FACTOR_ENABLED: 'true',
      AUDIT_ENABLED: 'true',
      TENANCY_ENABLED: 'true'
    });
    jest.resetModules();

    // The resource markers are module-local symbols, so the predicates have to come from the same reloaded graph
    const { isResourceModel, isResourceService, RESOURCE_NAME } =
      await import('@appweaver/common');
    const resources = await import('../resources');

    const exported = Object.values(resources);

    modelNames = exported.filter(isResourceModel).map((model) => model.name);
    serviceNames = exported
      .filter(isResourceService)
      .map(
        (service) =>
          (service as unknown as Record<symbol, string>)[RESOURCE_NAME]
      );
  });

  afterAll(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) {
        delete process.env[key];
      }
    }
    Object.assign(process.env, originalEnv);
    jest.resetModules();
    resetContext();
  });

  test('should export every framework model', () => {
    expect(modelNames.sort()).toEqual([
      'ApiKey',
      'AuditChange',
      'AuditLog',
      'AuthSession',
      'ConnectedAccount',
      'File',
      'OneTimeToken',
      'Permission',
      'Role',
      'Seeder',
      'SqlMigration',
      'Tenant',
      'TrustedDevice',
      'TwoFactorMethod',
      'TwoFactorRecoveryCode'
    ]);
  });

  test('should export a service for every model the framework writes to itself', () => {
    // Without a service registered under the model name `injectService` finds nothing and the writes silently no-op
    expect(serviceNames).toContain('ApiKey');
    expect(serviceNames).toContain('ConnectedAccount');
    expect(serviceNames).toContain('Tenant');
  });
});

describe('ConnectedAccount of the barrel', () => {
  const originalEnv = { ...process.env };

  /** The names of the models and of the services the barrel exports with the given environment. */
  const load = async (env: Record<string, string>) => {
    Object.assign(process.env, env);
    jest.resetModules();
    const { isResourceModel, isResourceService, RESOURCE_NAME } =
      await import('@appweaver/common');
    const exported = Object.values(await import('../resources'));
    return {
      models: exported.filter(isResourceModel).map((model) => model.name),
      services: exported
        .filter(isResourceService)
        .map(
          (service) =>
            (service as unknown as Record<symbol, string>)[RESOURCE_NAME]
        )
    };
  };

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) {
        delete process.env[key];
      }
    }
    Object.assign(process.env, originalEnv);
    jest.resetModules();
    resetContext();
  });

  test('is exported with the wallet sign-in alone', async () => {
    const { models, services } = await load({
      BLOCKCHAIN_AUTH_ENABLED: 'true'
    });

    expect(models).toContain('ConnectedAccount');
    expect(services).toContain('ConnectedAccount');
  });

  test('is left out without an OAuth2 provider or the wallet sign-in', async () => {
    const { models, services } = await load({});

    expect(models).not.toContain('ConnectedAccount');
    expect(services).not.toContain('ConnectedAccount');
  });
});

describe('AuthSession of the barrel', () => {
  const originalEnv = { ...process.env };

  /** The names of the models the barrel exports with the given environment. */
  const load = async (env: Record<string, string>) => {
    Object.assign(process.env, env);
    jest.resetModules();
    const { isResourceModel } = await import('@appweaver/common');
    return Object.values(await import('../resources'))
      .filter(isResourceModel)
      .map((model) => model.name);
  };

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) {
        delete process.env[key];
      }
    }
    Object.assign(process.env, originalEnv);
    jest.resetModules();
    resetContext();
  });

  test('is exported for the session store auto may keep in the database', async () => {
    await expect(load({})).resolves.toContain('AuthSession');
    await expect(
      load({ SECURITY_SESSION_STORE_PROVIDER: 'database' })
    ).resolves.toContain('AuthSession');
  });

  test('is left out with the sessions kept elsewhere, unless its table is kept', async () => {
    await expect(
      load({ SECURITY_SESSION_STORE_PROVIDER: 'memory' })
    ).resolves.not.toContain('AuthSession');
    await expect(
      load({
        SECURITY_SESSION_STORE_PROVIDER: 'memory',
        DATABASE_KEEP_TABLES: 'AuthSession'
      })
    ).resolves.toContain('AuthSession');
  });
});

describe('audit models of the barrel', () => {
  const originalEnv = { ...process.env };

  /** The relations of the audit models the barrel exports with the given environment. */
  const load = async (env: Record<string, string>) => {
    Object.assign(process.env, { AUDIT_ENABLED: 'true', ...env });
    jest.resetModules();
    const { auditLog, auditChange } = await import('../resources');
    return [auditLog!, auditChange!].map((model) => model.config.relations);
  };

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) {
        delete process.env[key];
      }
    }
    Object.assign(process.env, originalEnv);
    jest.resetModules();
    resetContext();
  });

  test('belong to the tenant of their request with the tenancy on, outliving it', async () => {
    for (const relations of await load({ TENANCY_ENABLED: 'true' })) {
      expect(relations?.tenant).toMatchObject({
        model: 'Tenant',
        onDelete: 'setNull'
      });
    }
  });

  test('belong to no tenant while the tenancy is off', async () => {
    for (const relations of await load({})) {
      expect(relations).not.toHaveProperty('tenant');
    }
  });
});
