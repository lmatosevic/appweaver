import {
  configOverrides,
  ErrorCode,
  RESOURCE_MODEL_EXTEND,
  RESOURCE_POLICY_TYPE,
  RESOURCE_TYPE
} from '@appweaver/common';
import { define, injectModel } from '@appweaver/core';
import { createModel } from '@appweaver/data';
import { linkModels, resetContext } from '@appweaver/testing';
import { assertSharedCache } from '../../cache/shared-cache';

const policy = (
  modelName: string,
  config: Record<string, unknown>,
  name = modelName
) =>
  define(
    { modelName, ...config, [RESOURCE_TYPE]: RESOURCE_POLICY_TYPE } as never,
    name
  );

describe('shared-cache', () => {
  beforeEach(() => {
    resetContext();
    createModel({ name: 'Author', scalars: { name: { type: 'string' } } });
    createModel({ name: 'Secret', scalars: { name: { type: 'string' } } });
    createModel({ name: 'Comment', scalars: { body: { type: 'string' } } });
    createModel({
      name: 'Post',
      scalars: { title: { type: 'string' } },
      relations: {
        author: { model: 'Author', type: 'manyToOne', required: false },
        secret: {
          model: 'Secret',
          type: 'manyToOne',
          required: false,
          output: { type: 'none' }
        },
        comments: {
          model: 'Comment',
          type: 'oneToMany',
          output: { type: 'none', count: true }
        }
      }
    } as never);
    linkModels();
  });

  afterEach(() => {
    delete configOverrides.TENANCY_ENABLED;
  });

  afterAll(() => {
    resetContext();
  });

  describe('assertSharedCache', () => {
    test('accepts a model whose responses do not depend on the user', () => {
      policy('Secret', { readRestrictions: () => ({ id: 1 }) });

      expect(() => assertSharedCache('Post', 'query')).not.toThrow();
    });

    test.each([
      ['Post', 'readRestrictions'],
      ['Post', 'checkAccess'],
      ['Author', 'readRestrictions'],
      ['Comment', 'readRestrictions']
    ])(
      'refuses a policy of %s with %s, of the model or of one it includes or counts',
      (model, callback) => {
        policy(model, { [callback]: () => true });

        expect(() => assertSharedCache('Post', 'query')).toThrow(
          expect.objectContaining({ code: ErrorCode.ConfigurationInvalid })
        );
      }
    );

    test('refuses the policy of the view of the route', () => {
      createModel(
        {
          name: 'Post',
          scalars: { title: { type: 'string' } },
          views: { public: { read: { pick: ['id', 'title'] } } }
        },
        { override: true }
      );
      linkModels();
      policy('Post', { checkAccess: () => true }, 'PostPublic');

      expect(() => assertSharedCache('Post', 'query')).not.toThrow();
      expect(() => assertSharedCache('Post', 'query', 'public')).toThrow(
        /the policy of PostPublic reads the user/
      );
    });

    test('refuses the policy of the view a relation reads', () => {
      createModel(
        {
          name: 'Author',
          scalars: { name: { type: 'string' } },
          views: { public: { read: { pick: ['id', 'name'] } } }
        },
        { override: true }
      );
      createModel(
        {
          name: 'Post',
          scalars: { title: { type: 'string' } },
          relations: {
            author: {
              model: 'Author',
              type: 'manyToOne',
              required: false,
              output: { type: 'always', view: 'public' }
            }
          }
        },
        { override: true }
      );
      linkModels();
      policy('Author', { readRestrictions: () => ({}) }, 'AuthorPublic');

      expect(() => assertSharedCache('Post', 'query')).toThrow(
        /the policy of AuthorPublic reads the user/
      );
    });

    test.each(['Post', 'Author', 'Comment'])(
      'refuses the records of a tenant, of %s, with the tenancy on',
      (model) => {
        configOverrides.TENANCY_ENABLED = true;
        createModel({ name: 'Tenant', scalars: { name: { type: 'string' } } });
        injectModel(model)[RESOURCE_MODEL_EXTEND]!((base) => ({
          ...base,
          tenant: true
        }));
        linkModels();

        expect(() => assertSharedCache('Post', 'query')).toThrow(
          expect.objectContaining({
            code: ErrorCode.ConfigurationInvalid,
            message: expect.stringContaining(
              `the records of ${model} belong to a tenant`
            )
          })
        );

        // The mark of a model means nothing while the tenancy is off
        configOverrides.TENANCY_ENABLED = false;
        expect(() => assertSharedCache('Post', 'query')).not.toThrow();
      }
    );
  });
});
