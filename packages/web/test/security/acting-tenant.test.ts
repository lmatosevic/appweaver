import { configOverrides, ErrorCode } from '@appweaver/common';
import { currentTenantId, runAs } from '@appweaver/core';
import { context } from '@appweaver/core/internal';
import {
  createAuthService,
  createModel,
  hasAllTenantsAccess
} from '@appweaver/data';
import { linkModels, resetContext } from '@appweaver/testing';
import { actInHeaderTenant } from '../../security/acting-tenant';

describe('acting-tenant', () => {
  const findUnique = jest.fn();

  const userOf = (tenantId: number | null, ...roles: string[]) =>
    ({
      id: 7,
      email: 'user@example.com',
      roles: roles.map((name) => ({ name })),
      tenantId
    }) as any;

  /** The tenant and the access to every tenant of a request of the user, after its header is read. */
  const act = (user: unknown, headers: Record<string, unknown> = {}) =>
    runAs(user as any, async () => {
      await actInHeaderTenant({ headers } as any);
      return { tenantId: currentTenantId(), all: hasAllTenantsAccess() };
    });

  const tenants = (id: Record<string, unknown> = {}) => {
    createModel(
      { name: 'Tenant', id, scalars: { name: { type: 'string' } } },
      { override: true }
    );
    linkModels();
  };

  beforeEach(() => {
    resetContext();
    configOverrides.TENANCY_ENABLED = true;
    findUnique.mockReset().mockResolvedValue({ id: 5 });

    createModel({ name: 'User' });
    createAuthService({
      modelName: 'User',
      allTenantsAccess: ['Owner']
    } as any);
    tenants();
    context.resource.services.set('Tenant', { client: { findUnique } } as any);
  });

  afterEach(() => {
    delete configOverrides.TENANCY_ENABLED;
    delete configOverrides.TENANCY_HEADER_NAME;
  });

  afterAll(() => {
    resetContext();
  });

  describe('actInHeaderTenant', () => {
    test('leaves a request without the header as it is', async () => {
      await expect(act(userOf(3))).resolves.toEqual({
        tenantId: 3,
        all: false
      });
      await expect(
        act(userOf(3, 'Owner'), { 'x-tenant-id': '' })
      ).resolves.toEqual({ tenantId: 3, all: true });
      expect(findUnique).not.toHaveBeenCalled();
    });

    test('makes a user reading every tenant act in the tenant of the header', async () => {
      await expect(
        act(userOf(null, 'Owner'), { 'x-tenant-id': '5' })
      ).resolves.toEqual({ tenantId: 5, all: false });
      expect(findUnique).toHaveBeenCalledWith({
        where: { id: 5 },
        select: { id: true }
      });

      // Their own tenant too, where they read no other
      await expect(
        act(userOf(3, 'Owner'), { 'x-tenant-id': ['3', '9'] })
      ).resolves.toEqual({ tenantId: 3, all: false });
    });

    test('reads the header of the configured name', async () => {
      configOverrides.TENANCY_HEADER_NAME = 'X-Company';

      await expect(
        act(userOf(null, 'Owner'), { 'x-company': '5', 'x-tenant-id': '9' })
      ).resolves.toEqual({ tenantId: 5, all: false });
    });

    test('keeps the id of the header as text for tenants with text ids', async () => {
      tenants({ type: 'string' });
      const id = '0b0f6a5e-8c1d-4c58-9d5b-0a3c3f1f2a11';

      await expect(
        act(userOf(null, 'Owner'), { 'x-tenant-id': id })
      ).resolves.toEqual({ tenantId: id, all: false });
    });

    test('refuses a tenant that does not exist, or a value that is no id', async () => {
      findUnique.mockResolvedValue(null);
      await expect(
        act(userOf(null, 'Owner'), { 'x-tenant-id': '6' })
      ).rejects.toMatchObject({ code: ErrorCode.AuthForbidden });

      findUnique.mockClear();
      await expect(
        act(userOf(null, 'Owner'), { 'x-tenant-id': 'acme' })
      ).rejects.toMatchObject({ code: ErrorCode.AuthForbidden });
      expect(findUnique).not.toHaveBeenCalled();
    });

    test('lets another user name only their own tenant', async () => {
      await expect(
        act(userOf(3, 'Admin'), { 'x-tenant-id': '3' })
      ).resolves.toEqual({ tenantId: 3, all: false });
      await expect(
        act(userOf(3, 'Admin'), { 'x-tenant-id': '5' })
      ).rejects.toMatchObject({ code: ErrorCode.AuthForbidden });
      await expect(
        act(userOf(null), { 'x-tenant-id': '5' })
      ).rejects.toMatchObject({ code: ErrorCode.AuthForbidden });
      expect(findUnique).not.toHaveBeenCalled();
    });

    test('ignores the header while the tenancy is off', async () => {
      configOverrides.TENANCY_ENABLED = false;

      await expect(act(userOf(3), { 'x-tenant-id': '5' })).resolves.toEqual({
        tenantId: 3,
        all: false
      });
    });
  });
});
