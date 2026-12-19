import { resetContext } from '@appweaver/testing';

/** Imports the model of the tenants with the tenancy switched on or off. */
async function loadModel(enabled: boolean): Promise<any> {
  process.env.TENANCY_ENABLED = String(enabled);
  jest.resetModules();
  return (await import('../../../../tenancy/resources/tenant/model')).default;
}

describe('tenant model', () => {
  afterEach(() => {
    delete process.env.TENANCY_ENABLED;
    jest.resetModules();
    resetContext();
  });

  test('is created with the tenancy on, belonging to no tenant itself', async () => {
    const model = await loadModel(true);

    expect(model.name).toBe('Tenant');
    expect(Object.keys(model.config.scalars)).toEqual(['name']);
    expect(model.config.relations).toBeUndefined();
  });

  test('is not created while the tenancy is off', async () => {
    expect(await loadModel(false)).toBeUndefined();
  });
});
