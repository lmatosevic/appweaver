import path from 'node:path';
import { configOverrides, ResourceModel } from '@appweaver/common';
import { context } from '@appweaver/core/internal';
import { resetContext } from '@appweaver/testing';
import { createModel } from '../../factory/create-model';
import { createPolicy } from '../../factory/create-policy';
import { createService } from '../../factory/create-service';
import { extendModel } from '../../factory/extend-resources';
import { loadResources } from '../../resource/resource-loader';
import { TENANT_RELATION } from '../../tenancy/tenant-scope';

const NO_FILES = {
  modelPattern: 'none/*.ts',
  servicePattern: 'none/*.ts',
  policyPattern: 'none/*.ts'
};

/** The properties of the linked schema a model is read with. */
const readProperties = (model: ResourceModel): object =>
  (model.readOneModel as any).$defs[`${model.name}Single`].properties;

describe('resource-loader', () => {
  beforeEach(() => {
    resetContext();
  });

  afterEach(() => {
    delete configOverrides.TENANCY_ENABLED;
  });

  afterAll(() => {
    resetContext();
  });

  describe('loadResources', () => {
    test('fails on a model, a policy or a service defined twice', () => {
      createModel({ name: 'Note', scalars: { text: { type: 'string' } } });
      createPolicy({ modelName: 'Note' });
      createService({ modelName: 'Note' });

      for (const define of [
        () => createModel({ name: 'Note' }),
        () => createPolicy({ modelName: 'Note' }),
        () => createService({ modelName: 'Note' })
      ]) {
        expect(define).toThrow(
          expect.objectContaining({ code: 'CONTEXT_DEFINITION_DUPLICATE' })
        );
      }
    });

    test('loads the model defined with override', async () => {
      const first = createModel({
        name: 'Note',
        scalars: { text: { type: 'string' } }
      });
      const override = createModel(
        { name: 'Note', scalars: { body: { type: 'string' } } },
        { override: true }
      );

      const loaded = await loadResources(__dirname, NO_FILES, [
        async () => ({ first }),
        async () => ({ override })
      ]);

      expect(loaded.models.get('Note')).toBe(override);
    });

    test('marks the models of the application as belonging to a tenant with the tenancy on', async () => {
      configOverrides.TENANCY_ENABLED = true;
      const tenant = createModel({
        name: 'Tenant',
        scalars: { name: { type: 'string' } }
      });
      const setting = createModel({
        name: 'Setting',
        scalars: { key: { type: 'string' } }
      });
      const entry = createModel({
        name: 'Entry',
        tenant: true,
        scalars: { text: { type: 'string' } }
      });
      extendModel('Entry', { tenant: false });

      const { models } = await loadResources(
        path.join(__dirname, 'fixtures', 'tenancy-on'),
        { ...NO_FILES, modelPattern: '*model.ts' },
        [async () => ({ tenant, setting, entry })]
      );

      // The models of the application, unless they say otherwise
      expect(models.get('Note')!.config.tenant).toBe(true);
      expect(models.get('Note')!.config.relations?.tenant).toBe(
        TENANT_RELATION
      );
      expect(readProperties(models.get('Note')!)).toHaveProperty('tenantId');
      expect(models.get('Currency')!.config.tenant).toBe(false);
      // The models of the modules only when marked, an extension having the last word
      expect(models.get('Setting')!.config.tenant).toBeUndefined();
      expect(models.get('Setting')!.config.relations?.tenant).toBeUndefined();
      expect(models.get('Entry')!.config.tenant).toBe(false);
      expect(models.get('Entry')!.config.relations?.tenant).toBeUndefined();
    });

    test('marks no model while the tenancy is off', async () => {
      const { models } = await loadResources(
        path.join(__dirname, 'fixtures', 'tenancy-off'),
        { ...NO_FILES, modelPattern: '*model.ts' }
      );

      expect(models.get('Memo')!.config.tenant).toBeUndefined();
      expect(models.get('Memo')!.config.relations).toBeUndefined();
      expect(readProperties(models.get('Memo')!)).not.toHaveProperty(
        'tenantId'
      );
    });
  });
});
