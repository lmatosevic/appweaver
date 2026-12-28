/** Loads the API key service with API keys enabled, along with the modules it reads its hooks with. */
async function loadService() {
  process.env.SECURITY_API_KEY_ENABLED = 'true';
  jest.resetModules();

  // The markers and the contexts are module-local, so they come from the same reloaded graph
  const common = await import('@appweaver/common');
  const core = await import('@appweaver/core');
  const { context } = await import('@appweaver/core/internal');
  context.resource.models.set('User', {
    name: 'User',
    [common.RESOURCE_TYPE]: common.RESOURCE_MODEL_TYPE,
    [common.RESOURCE_AUTH]: true
  } as any);

  const Service = (
    await import('../../../../security/resources/api-key/service')
  ).default as any;
  return {
    hooks: Service[common.CONFIG],
    runAs: core.runAs,
    makeHash: common.makeHash
  };
}

const owner = {
  id: 7,
  email: 'owner@test.com',
  roles: [{ id: 2, name: 'Editor', permissions: [{ id: 20, name: 'read' }] }]
} as any;

describe('api-key service', () => {
  const originalEnv = { ...process.env };

  afterAll(() => {
    process.env = originalEnv;
    jest.resetModules();
  });

  describe('beforeCreate', () => {
    test('creates a key with a scope its owner holds', async () => {
      const { hooks, runAs } = await loadService();
      const data: any = { roles: [2], permissions: [{ id: 20 }] };

      await runAs(owner, () => hooks.beforeCreate(data));

      expect(data.key).toMatch(/^[A-Za-z0-9]{4}\.\.\.[A-Za-z0-9]{4}$/);
      expect(data.user).toEqual({ id: 7 });
    });

    test('generates a key of letters and digits only', async () => {
      const { hooks, runAs } = await loadService();

      for (let i = 0; i < 20; i++) {
        const data: any = {};
        await runAs(owner, () => hooks.beforeCreate(data));
        const created: any = { id: 1 };
        hooks.afterCreate(created, data);
        expect(created.key).toMatch(/^1AK[A-Za-z0-9]{64}$/);
      }
    });

    test('rejects a scope its owner does not hold', async () => {
      const { hooks, runAs } = await loadService();

      expect(() =>
        runAs(owner, () => hooks.beforeCreate({ roles: [1], permissions: [] }))
      ).toThrow(
        expect.objectContaining({
          code: 'AUTH_API_KEY_PERMISSION_DENIED',
          details: { roles: ['1'], permissions: [] }
        })
      );
    });
  });

  describe('beforeUpdate', () => {
    test('rejects a permission its owner does not hold', async () => {
      const { hooks, runAs } = await loadService();

      expect(() =>
        runAs(owner, () => hooks.beforeUpdate(5, { permissions: [21] }))
      ).toThrow(
        expect.objectContaining({ code: 'AUTH_API_KEY_PERMISSION_DENIED' })
      );
    });

    test('leaves an update without a user unchecked', async () => {
      const { hooks } = await loadService();

      expect(() => hooks.beforeUpdate(5, { permissions: [21] })).not.toThrow();
    });
  });

  describe('afterCreate', () => {
    test('returns the secret with its id, of which only the hash and a mask are stored', async () => {
      const { hooks, makeHash } = await loadService();
      const data: any = {};
      hooks.beforeCreate(data);
      const created: any = { id: 42, key: data.key };

      hooks.afterCreate(created, data);

      const secret = created.key.slice('42AK'.length);
      expect(makeHash(secret)).toBe(data.keyHash);
      expect(data.key).toBe(`${secret.slice(0, 4)}...${secret.slice(-4)}`);
      expect(Object.values(data)).not.toContain(secret);
    });
  });
});
