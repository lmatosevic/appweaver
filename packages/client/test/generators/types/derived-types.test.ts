import { derivedResourceTypes } from '../../../generators/types/derived-types';
import { printType } from '../../../generators/types/type-node';
import { OpenApiDocument } from '../../../types';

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

/** The printed derivations of the resource `Post`, by the name of the type. */
const derive = (definitions: Record<string, object>) =>
  Object.fromEntries(
    [...derivedResourceTypes(schema(definitions), ['Post'])].map(
      ([name, type]) => [name, printType(type)]
    )
  );

describe('derived-types', () => {
  describe('derivedResourceTypes', () => {
    test('derives the replace, the relation create and the update of the create', () => {
      const create = {
        type: 'object',
        required: ['title'],
        properties: { title, body }
      };

      const derived = derive({
        PostCreate: create,
        PostReplace: { ...create, description: 'Replaces a post' },
        PostRelationCreate: create,
        PostUpdate: {
          type: 'object',
          properties: { body, title: { ...title, description: 'Other' } }
        }
      });

      expect(derived).toEqual({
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
      const multiple = (definition: object) =>
        derive({ PostSingle: single, PostMultiple: definition }).PostMultiple;

      expect(multiple(single)).toBe('PostSingle');
      expect(
        multiple({ type: 'object', required: ['title'], properties: { title } })
      ).toBe('Omit<PostSingle, "comments">');
      expect(
        multiple({ type: 'object', properties: { title } })
      ).toBeUndefined();
    });

    test('derives the export request of the query request', () => {
      const filter = { $ref: '#/components/schemas/def-9' };
      const query = {
        type: 'object',
        properties: { filter, sort: body, page: { type: 'number' } }
      };
      const exportRequest = (definition: object) =>
        derive({ PostQueryRequest: query, PostExportRequest: definition })
          .PostExportRequest;

      expect(
        exportRequest({ type: 'object', properties: { filter, sort: body } })
      ).toBe('Pick<PostQueryRequest, "filter" | "sort">');
      expect(
        exportRequest({ type: 'object', properties: { filter, format: body } })
      ).toBeUndefined();
    });

    test('derives nothing for a schema of another shape', () => {
      const derived = derive({
        PostCreate: { type: 'object', properties: { title } },
        PostUpdate: { type: 'object', properties: { body } }
      });

      expect(derived).toEqual({});
    });

    test('derives nothing without schemas', () => {
      const document = { ...schema({}), components: undefined };

      expect(derivedResourceTypes(document, ['Post']).size).toBe(0);
    });
  });
});
