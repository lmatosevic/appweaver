import { resetContext } from '@appweaver/testing';

/** Imports the service of the tenants with the tenancy switched on or off. */
async function loadService(enabled: boolean): Promise<any> {
  process.env.TENANCY_ENABLED = String(enabled);
  jest.resetModules();
  const { RESOURCE_NAME } = await import('@appweaver/common');
  const service = (await import('../../../../tenancy/resources/tenant/service'))
    .default as any;
  return service && service[RESOURCE_NAME];
}

describe('tenant service', () => {
  afterEach(() => {
    delete process.env.TENANCY_ENABLED;
    jest.resetModules();
    resetContext();
  });

  test('is created for the model of the tenants with the tenancy on', async () => {
    expect(await loadService(true)).toBe('Tenant');
  });

  test('is not created while the tenancy is off', async () => {
    expect(await loadService(false)).toBeUndefined();
  });
});
