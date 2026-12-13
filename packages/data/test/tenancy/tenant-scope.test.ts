import {
  configOverrides,
  RESOURCE_AUTH,
  RESOURCE_MODEL_EXTEND
} from '@appweaver/common';
import { runAs, runAsSystem, withoutPolicies } from '@appweaver/core';
import {
  linkModels,
  resetContext,
  runTestsAsAnonymous
} from '@appweaver/testing';
import { createModel } from '../../factory/create-model';
import {
  hasTenant,
  hasTenantAccess,
  isTenantScoped,
  keptTenantRelation,
  markTenantModels,
  TENANT_RELATION,
  tenantRelationAction,
  tenantRestriction,
  tenantWhere,
  tenantWriteData
} from '../../tenancy/tenant-scope';

// The tenant restricts the calls of a request, not the application's own calls
runTestsAsAnonymous();

const userOf = (tenantId: number | null) =>
  ({ id: 7, email: 'user@example.com', roles: [], tenantId }) as any;

describe('tenant-scope', () => {
  beforeEach(() => {
    resetContext();
    configOverrides.TENANCY_ENABLED = true;
    createModel({ name: 'Tenant', scalars: { name: { type: 'string' } } });
    createModel({
      name: 'Post',
      tenant: true,
      scalars: { title: { type: 'string' } }
    });
    createModel({ name: 'Country', scalars: { name: { type: 'string' } } });
    linkModels();
  });

  afterEach(() => {
    delete configOverrides.TENANCY_ENABLED;
    delete configOverrides.TENANCY_SCOPE_BY_DEFAULT;
  });

  afterAll(() => {
    resetContext();
  });

  describe('keptTenantRelation', () => {
    test('returns the relation set to null with its tenant', () => {
      expect(keptTenantRelation()).toEqual({
        tenant: { ...TENANT_RELATION, onDelete: 'setNull' }
      });
    });

    test('returns nothing while the tenancy is off', () => {
      configOverrides.TENANCY_ENABLED = false;

      expect(keptTenantRelation()).toEqual({});
    });
  });

  describe('hasTenant', () => {
    test('is true for a marked model with the tenancy on', () => {
      expect(hasTenant({ name: 'Post', tenant: true })).toBe(true);
    });

    test('is false for a model not marked, or marked otherwise', () => {
      expect(hasTenant({ name: 'Post' })).toBe(false);
      expect(hasTenant({ name: 'Post', tenant: false })).toBe(false);
      expect(hasTenant(undefined)).toBe(false);
    });

    test('is false for the model of the tenants', () => {
      expect(hasTenant({ name: 'tenant', tenant: true })).toBe(false);
    });

    test('is false while the tenancy is off', () => {
      configOverrides.TENANCY_ENABLED = false;

      expect(hasTenant({ name: 'Post', tenant: true })).toBe(false);
    });
  });

  describe('markTenantModels', () => {
    test('marks the models not saying whether they belong to a tenant', () => {
      const country = createModel(
        { name: 'Country', scalars: { name: { type: 'string' } } },
        { override: true }
      );
      const shared = createModel({
        name: 'Currency',
        tenant: false,
        scalars: { code: { type: 'string' } }
      });

      markTenantModels([country, shared]);

      expect(country.config.tenant).toBe(true);
      expect(country.config.relations?.tenant).toBe(TENANT_RELATION);
      expect(shared.config.tenant).toBe(false);
      expect(shared.config.relations?.tenant).toBeUndefined();
    });

    test('marks only the auth model with the default off', () => {
      configOverrides.TENANCY_SCOPE_BY_DEFAULT = false;
      const country = createModel(
        { name: 'Country', scalars: { name: { type: 'string' } } },
        { override: true }
      );
      const user = createModel({ name: 'User' });
      user[RESOURCE_AUTH] = true;
      const shared = createModel({ name: 'Admin', tenant: false });
      shared[RESOURCE_AUTH] = true;
      const scoped = createModel({ name: 'Invoice', tenant: true });

      markTenantModels([country, user, shared, scoped]);

      expect(country.config.tenant).toBeUndefined();
      expect(country.config.relations?.tenant).toBeUndefined();
      expect(user.config.tenant).toBe(true);
      expect(user.config.relations?.tenant).toBe(TENANT_RELATION);
      expect(shared.config.tenant).toBe(false);
      expect(scoped.config.relations?.tenant).toBe(TENANT_RELATION);
    });

    test('skips a model that cannot be extended', () => {
      const plain = { name: 'Plain', config: { name: 'Plain' } } as any;

      expect(() => markTenantModels([plain])).not.toThrow();
      expect(plain.config.tenant).toBeUndefined();
    });

    test('marks none while the tenancy is off', () => {
      configOverrides.TENANCY_ENABLED = false;
      const country = createModel(
        { name: 'Country', scalars: { name: { type: 'string' } } },
        { override: true }
      );
      const extend = jest.fn();
      country[RESOURCE_MODEL_EXTEND] = extend;

      markTenantModels([country]);

      expect(extend).not.toHaveBeenCalled();
    });
  });

  describe('isTenantScoped', () => {
    test('is true for a loaded model whose records belong to a tenant', () => {
      expect(isTenantScoped('Post')).toBe(true);
    });

    test('is false for another model and for an unknown one', () => {
      expect(isTenantScoped('Country')).toBe(false);
      expect(isTenantScoped('Tenant')).toBe(false);
      expect(isTenantScoped('Missing')).toBe(false);
    });
  });

  describe('tenantRestriction', () => {
    test('restricts the reads to the tenant of the user', async () => {
      await runAs(userOf(3), async () => {
        expect(tenantRestriction('Post')).toEqual({ tenantId: 3 });
      });
    });

    test('matches no record without a user or without a tenant', async () => {
      expect(tenantRestriction('Post')).toEqual({ tenantId: { in: [] } });
      await runAs(userOf(null), async () => {
        expect(tenantRestriction('Post')).toEqual({ tenantId: { in: [] } });
      });
    });

    test('restricts no model whose records belong to no tenant', async () => {
      await runAs(userOf(3), async () => {
        expect(tenantRestriction('Country')).toBeUndefined();
      });
    });
  });

  describe('tenantWhere', () => {
    test('filters the records of the tenant of the user', async () => {
      await runAs(userOf(3), async () => {
        expect(tenantWhere('Post')).toEqual({ tenantId: 3 });
      });
    });

    test('matches no record without a user or without a tenant', async () => {
      expect(tenantWhere('Post')).toEqual({ tenantId: { in: [] } });
      await runAs(userOf(null), async () => {
        expect(tenantWhere('Post')).toEqual({ tenantId: { in: [] } });
      });
    });

    test('filters nothing for a call skipping the policies', async () => {
      expect(runAsSystem(() => tenantWhere('Post'))).toEqual({});
      await runAs(userOf(3), async () => {
        expect(withoutPolicies(() => tenantWhere('Post'))).toEqual({});
      });
    });

    test('filters no model whose records belong to no tenant', async () => {
      await runAs(userOf(3), async () => {
        expect(tenantWhere('Country')).toEqual({});
      });
    });
  });

  describe('tenantWriteData', () => {
    test('creates the records of the tenant of the user', async () => {
      await runAs(userOf(3), async () => {
        expect(
          tenantWriteData('Post', 'create', { title: 'A', tenantId: 9 })
        ).toEqual({ tenant: { id: 3 }, tenantId: undefined });
      });
    });

    test('names no tenant for a user without one', async () => {
      await runAs(userOf(null), async () => {
        expect(tenantWriteData('Post', 'create', {})).toEqual({
          tenant: undefined,
          tenantId: undefined
        });
      });
    });

    test('never moves a record on an update', async () => {
      await runAs(userOf(3), async () => {
        expect(
          tenantWriteData('Post', 'update', { tenant: { id: 9 } })
        ).toEqual({ tenant: undefined, tenantId: undefined });
      });
    });

    test('writes nothing for a model whose records belong to no tenant', async () => {
      await runAs(userOf(3), async () => {
        expect(tenantWriteData('Country', 'create', {})).toEqual({});
      });
    });

    test("takes the tenant the application's own call names", async () => {
      await runAsSystem(async () => {
        expect(tenantWriteData('Post', 'create', { tenantId: 5 })).toEqual({
          tenant: { id: 5 },
          tenantId: undefined
        });
        expect(tenantWriteData('Post', 'update', { tenantId: null })).toEqual({
          tenant: null,
          tenantId: undefined
        });
        expect(
          tenantWriteData('Post', 'create', { tenant: { id: 5 } })
        ).toEqual({});
        expect(tenantWriteData('Post', 'create', {})).toEqual({});
        expect(tenantWriteData('Post', 'create')).toEqual({});
      });
    });

    test('creates for the tenant of the user with internal access', async () => {
      await runAs(userOf(3), () =>
        withoutPolicies(async () => {
          expect(tenantWriteData('Post', 'create', {})).toEqual({
            tenant: { id: 3 }
          });
          expect(tenantWriteData('Post', 'update', {})).toEqual({});
          expect(tenantWriteData('Post', 'create', { tenant: null })).toEqual(
            {}
          );
        })
      );
    });
  });

  describe('tenantRelationAction', () => {
    test('connects the tenant of an inline record', () => {
      expect(
        tenantRelationAction('Post', { title: 'A', tenant: { id: 3 } })
      ).toEqual({ title: 'A', tenant: { connect: { id: 3 } } });
    });

    test('disconnects a tenant set to null', () => {
      expect(tenantRelationAction('Post', { tenant: null })).toEqual({
        tenant: { disconnect: true }
      });
    });

    test('keeps the data without a tenant, or with a mapped one', () => {
      const mapped = { tenant: { connect: { id: 3 } } };

      expect(tenantRelationAction('Post', { title: 'A' })).toEqual({
        title: 'A'
      });
      expect(tenantRelationAction('Post', mapped)).toBe(mapped);
    });

    test('keeps the data of a model whose records belong to no tenant', () => {
      const data = { tenant: { id: 3 } };

      expect(tenantRelationAction('Country', data)).toBe(data);
    });
  });

  describe('hasTenantAccess', () => {
    test('grants the request of a user of a tenant', async () => {
      await runAs(userOf(3), async () => {
        expect(hasTenantAccess('Post')).toBe(true);
      });
    });

    test('denies a request without a tenant', async () => {
      expect(hasTenantAccess('Post')).toBe(false);
      await runAs(userOf(null), async () => {
        expect(hasTenantAccess('Post')).toBe(false);
      });
    });

    test("grants the application's own calls", async () => {
      await runAsSystem(async () => {
        expect(hasTenantAccess('Post')).toBe(true);
      });
      await withoutPolicies(async () => {
        expect(hasTenantAccess('Post')).toBe(true);
      });
    });

    test('grants any call for a model whose records belong to no tenant', () => {
      expect(hasTenantAccess('Country')).toBe(true);
    });
  });
});
