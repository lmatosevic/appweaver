import { resetContext } from '@appweaver/testing';

/** Imports the policy of the tenants with the tenancy switched on or off. */
async function loadPolicy(enabled: boolean): Promise<any> {
  process.env.TENANCY_ENABLED = String(enabled);
  jest.resetModules();
  return (await import('../../../../tenancy/resources/tenant/policy')).default;
}

describe('tenant policy', () => {
  const user = { id: 7, email: 'user@test.com', roles: [], tenantId: 3 };

  afterEach(() => {
    delete process.env.TENANCY_ENABLED;
    jest.resetModules();
    resetContext();
  });

  /** The read restrictions of the call of a user, with the modules the policy was loaded with. */
  const restrictionsOf = async (
    policy: any,
    authUser: object | null,
    context: object = {}
  ) => {
    const { runAs } = await import('@appweaver/core');
    return runAs(
      authUser as any,
      () => policy.readRestrictions(authUser, {}, 'query'),
      context
    );
  };

  test('lets a user read the tenant it belongs to', async () => {
    const policy = await loadPolicy(true);

    expect(await restrictionsOf(policy, user)).toEqual({ id: 3 });
    expect(policy.checkAccess(user, { id: 3 }, 'find')).toBe(true);
    expect(policy.checkAccess(user, {}, 'query')).toBe(true);
  });

  test('shows no tenant without a user or to a user without one', async () => {
    const policy = await loadPolicy(true);

    expect(await restrictionsOf(policy, null)).toEqual({ id: { in: [] } });
    expect(await restrictionsOf(policy, { ...user, tenantId: null })).toEqual({
      id: { in: [] }
    });
  });

  test('lets a user reading every tenant read them all, or the one it acts in', async () => {
    const policy = await loadPolicy(true);
    const { createModel } = await import('../../../../factory/create-model');
    const { createAuthService } =
      await import('../../../../security/create-auth-resources');
    createModel({ name: 'User' });
    createAuthService({
      modelName: 'User',
      allTenantsAccess: () => true
    } as any);

    expect(await restrictionsOf(policy, user)).toEqual({});
    expect(await restrictionsOf(policy, user, { tenantId: 5 })).toEqual({
      id: 5
    });
  });

  test('leaves the writes to the calls of the application', async () => {
    const policy = await loadPolicy(true);

    for (const action of ['create', 'update', 'delete']) {
      expect(policy.checkAccess(user, { id: 3 }, action)).toBe(false);
    }
  });

  test('is not created while the tenancy is off', async () => {
    expect(await loadPolicy(false)).toBeUndefined();
  });
});
