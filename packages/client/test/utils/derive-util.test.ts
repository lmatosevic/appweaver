import { OpenApiDocument } from '../../types';
import { derivedResourceTypes } from '../../utils/derive-util';

const title = { type: 'string', minLength: 1, description: 'The title' };
const body = { type: 'string' };

const schema = (definitions: Record<string, object>): OpenApiDocument => ({
  openapi: '3.0.0',
  info: { title: 'Test', version: '1' },
  components: {
    schemas: Object.fromEntries(
      Object.entries(definitions).map(([name, definition], i) => [
        `def-${i}`,
        { title: name, ...definition }
      ])
    )
  }
});

describe('derive-util', () => {
  describe('derivedResourceTypes', () => {
    test('derives the replace, the relation create and the update of the create', () => {
      const create = {
        type: 'object',
        required: ['title'],
        properties: { title, body }
      };

      const derived = derivedResourceTypes(
        schema({
          PostCreate: create,
          PostReplace: { ...create, description: 'Replaces a post' },
          PostRelationCreate: create,
          PostUpdate: {
            type: 'object',
            properties: { body, title: { ...title, description: 'Other' } }
          }
        }),
        ['Post']
      );

      expect(Object.fromEntries(derived)).toEqual({
        PostReplace: 'PostCreate',
        PostRelationCreate: 'PostCreate',
        PostUpdate: 'Partial<PostCreate>'
      });
    });

    test('derives the multiple of the single, without the fields it lacks', () => {
      const single = {
        type: 'object',
        required: ['title', 'comments'],
        properties: { title, comments: { type: 'array', items: body } }
      };
      const derive = (multiple: object) =>
        derivedResourceTypes(
          schema({ PostSingle: single, PostMultiple: multiple }),
          ['Post']
        ).get('PostMultiple');

      expect(derive(single)).toBe('PostSingle');
      expect(
        derive({ type: 'object', required: ['title'], properties: { title } })
      ).toBe("Omit<PostSingle, 'comments'>");
      expect(derive({ type: 'object', properties: { title } })).toBeUndefined();
    });

    test('derives the export request of the query request', () => {
      const filter = { $ref: '#/components/schemas/def-9' };
      const query = {
        type: 'object',
        properties: { filter, sort: body, page: { type: 'number' } }
      };
      const derive = (exportRequest: object) =>
        derivedResourceTypes(
          schema({ PostQueryRequest: query, PostExportRequest: exportRequest }),
          ['Post']
        ).get('PostExportRequest');

      expect(
        derive({ type: 'object', properties: { filter, sort: body } })
      ).toBe("Pick<PostQueryRequest, 'filter' | 'sort'>");
      expect(
        derive({ type: 'object', properties: { filter, format: body } })
      ).toBeUndefined();
    });

    test('derives nothing for a schema of another shape', () => {
      const derived = derivedResourceTypes(
        schema({
          PostCreate: { type: 'object', properties: { title } },
          PostUpdate: { type: 'object', properties: { body } }
        }),
        ['Post']
      );

      expect(derived.size).toBe(0);
    });

    test('derives nothing without schemas', () => {
      const document = { ...schema({}), components: undefined };

      expect(derivedResourceTypes(document, ['Post']).size).toBe(0);
    });
  });
});
