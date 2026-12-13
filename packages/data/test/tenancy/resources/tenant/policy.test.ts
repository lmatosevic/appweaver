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

  test('lets a user read the tenant it belongs to', async () => {
    const policy = await loadPolicy(true);

    expect(policy.readRestrictions(user, 1, 'find')).toEqual({ id: 3 });
    expect(policy.checkAccess(user, { id: 3 }, 'find')).toBe(true);
    expect(policy.checkAccess(user, {}, 'query')).toBe(true);
  });

  test('shows no tenant without a user or to a user without one', async () => {
    const policy = await loadPolicy(true);

    expect(policy.readRestrictions(null, 1, 'find')).toEqual({
      id: { in: [] }
    });
    expect(
      policy.readRestrictions({ ...user, tenantId: null }, {}, 'query')
    ).toEqual({ id: { in: [] } });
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
