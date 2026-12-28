import { MODEL } from '@appweaver/common';
import { context } from '@appweaver/core/internal';
import { resetContext } from '@appweaver/testing';
import { createModel } from '../../../factory/create-model';
import { registerQuerySortSchemas } from '../../../resource/schemas/resource-sort-schema';
import { mapSortValues } from '../../../resource/utils/sort-util';
import {
  registerQueryFilterSchemas,
  relationQueryFilterName
} from '../../../resource/schemas/resource-filter-schema';

/** The properties of a registered schema, by its name. */
function registered(name: string): Record<string, unknown> | undefined {
  const entry = context.definitions.find(
    (definition) =>
      definition.name === MODEL &&
      (definition.value as { name: string }).name === name
  );
  return (entry?.value as { schema: { properties: Record<string, unknown> } })
    ?.schema.properties;
}

describe('resource-filter-schema', () => {
  beforeEach(() => {
    resetContext();

    createModel({
      name: 'User',
      scalars: { name: { type: 'string' }, email: { type: 'string' } }
    });
    createModel({
      name: 'Post',
      scalars: { title: { type: 'string' } },
      relations: {
        author: {
          model: 'User',
          type: 'oneToMany',
          owner: true,
          output: { type: 'always', omit: ['email', 'createdById'] }
        },
        editor: { model: 'User', type: 'oneToMany', owner: true },
        ...Object.fromEntries(
          Object.entries({
            hidden: undefined,
            opened: true,
            closed: false
          }).map(([name, filter]) => [
            name,
            {
              model: 'User',
              type: 'oneToMany',
              output: { type: 'none' },
              filter
            }
          ])
        ),
        counted: {
          model: 'User',
          type: 'oneToMany',
          output: { type: 'none', count: true }
        }
      },
      files: {
        cover: {},
        contract: { array: true, output: { type: 'none' } },
        secret: { filter: false }
      }
    } as any);
  });

  afterAll(() => {
    resetContext();
  });

  describe('relationQueryFilterName', () => {
    test('names the filter after the model and the relation', () => {
      expect(relationQueryFilterName('Post', 'author')).toBe(
        'PostAuthorRelationQueryFilter'
      );
    });
  });

  describe('registerQueryFilterSchemas', () => {
    test('registers a filter without the fields a relation omits', () => {
      registerQueryFilterSchemas();

      const relationFilter = registered('PostAuthorRelationQueryFilter');
      expect(relationFilter).toHaveProperty('name');
      expect(relationFilter).not.toHaveProperty('email');
      expect(relationFilter).not.toHaveProperty('createdById');
      expect(registered('UserQueryFilter')).toHaveProperty('email');
    });

    test('points a relation at its own filter only when it omits fields', () => {
      registerQueryFilterSchemas();

      const postFilter = registered('PostQueryFilter') as Record<string, any>;
      const refs = (field: string) =>
        JSON.stringify(postFilter[field]).match(/"\$ref":"(\w+)"/g);
      expect(refs('author')).toContain(
        '"$ref":"PostAuthorRelationQueryFilter"'
      );
      expect(refs('editor')).toContain('"$ref":"UserQueryFilter"');
      expect(registered('PostEditorRelationQueryFilter')).toBeUndefined();
    });

    test('matches a relation or a file never in the output by its id only, unless its filter opens it', () => {
      registerQueryFilterSchemas();

      const filter = registered('PostQueryFilter') as Record<string, any>;
      expect(JSON.stringify(filter.hidden)).not.toContain('$ref');
      expect(JSON.stringify(filter.contract)).not.toContain('$ref');
      expect(JSON.stringify(filter.opened)).toContain('UserQueryFilter');
      expect(JSON.stringify(filter.cover)).toContain('FileQueryFilter');
      expect(filter).not.toHaveProperty('closed');
      expect(filter).not.toHaveProperty('secret');
    });
  });

  describe('registerQuerySortSchemas', () => {
    test('leaves out the relations never in the output, but for their count', () => {
      registerQuerySortSchemas();

      const sort = registered('PostQuerySort') as Record<string, any>;
      expect(sort).toHaveProperty('openedCount');
      expect(sort).toHaveProperty('countedCount');
      expect(sort).toHaveProperty('cover');
      for (const name of [
        'hidden',
        'hiddenCount',
        'closed',
        'contract',
        'secret'
      ]) {
        expect(sort).not.toHaveProperty(name);
      }
      expect(() => mapSortValues('-openedCount', 'Post')).not.toThrow();
      for (const name of ['hidden', 'hiddenCount']) {
        expect(() => mapSortValues(name, 'Post')).toThrow(
          expect.objectContaining({ code: 'RESOURCE_INVALID_SORT' })
        );
      }
    });
  });
});
