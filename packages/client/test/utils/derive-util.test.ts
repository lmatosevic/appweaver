import { OpenAPI3 } from 'openapi-typescript';
import { deriveResourceTypes } from '../../utils/derive-util';

const title = { type: 'string', minLength: 1, description: 'The title' };
const body = { type: 'string' };

const schema = (definitions: Record<string, object>): OpenAPI3 =>
  ({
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
  }) as OpenAPI3;

const declare = (...names: string[]) =>
  names
    .map(
      (name) =>
        `export type ${name} = {\n  /** @description it's { a [title] ( */\n  title: string;\n  tags?: Record<string, string[]>;\n}\n`
    )
    .join('\n');

describe('derive-util', () => {
  describe('deriveResourceTypes', () => {
    test('derives the replace, the relation create and the update of the create', () => {
      const create = {
        type: 'object',
        required: ['title'],
        properties: { title, body }
      };
      const content = declare(
        'PostCreate',
        'PostReplace',
        'PostRelationCreate',
        'PostUpdate'
      );

      const derived = deriveResourceTypes(
        content,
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

      expect(derived).toContain('export type PostReplace = PostCreate\n');
      expect(derived).toContain(
        'export type PostRelationCreate = PostCreate\n'
      );
      expect(derived).toContain(
        'export type PostUpdate = Partial<PostCreate>\n'
      );
      expect(derived).toContain('export type PostCreate = {');
    });

    test('derives the multiple of the single, without the fields it lacks', () => {
      const single = {
        type: 'object',
        required: ['title', 'comments'],
        properties: { title, comments: { type: 'array', items: body } }
      };

      const derive = (multiple: object) =>
        deriveResourceTypes(
          declare('PostSingle', 'PostMultiple'),
          schema({ PostSingle: single, PostMultiple: multiple }),
          ['Post']
        );

      expect(derive(single)).toContain(
        'export type PostMultiple = PostSingle\n'
      );
      expect(
        derive({
          type: 'object',
          required: ['title'],
          properties: { title }
        })
      ).toContain("export type PostMultiple = Omit<PostSingle, 'comments'>\n");
      expect(
        derive({
          type: 'object',
          properties: { title }
        })
      ).toContain('export type PostMultiple = {');
    });

    test('derives the export request of the query request', () => {
      const filter = { $ref: '#/components/schemas/def-9' };
      const query = {
        type: 'object',
        properties: { filter, sort: body, page: { type: 'number' } }
      };
      const derive = (exportRequest: object) =>
        deriveResourceTypes(
          declare('PostQueryRequest', 'PostExportRequest'),
          schema({
            PostQueryRequest: query,
            PostExportRequest: exportRequest
          }),
          ['Post']
        );

      expect(
        derive({ type: 'object', properties: { filter, sort: body } })
      ).toContain(
        "export type PostExportRequest = Pick<PostQueryRequest, 'filter' | 'sort'>\n"
      );
      expect(
        derive({ type: 'object', properties: { filter, format: body } })
      ).toContain('export type PostExportRequest = {');
    });

    test('keeps a type its schema does not derive from, or one not declared', () => {
      const derived = deriveResourceTypes(
        declare('PostCreate', 'PostUpdate'),
        schema({
          PostCreate: { type: 'object', properties: { title } },
          PostUpdate: { type: 'object', properties: { body } },
          PostReplace: { type: 'object', properties: { title } }
        }),
        ['Post']
      );

      expect(derived).toBe(declare('PostCreate', 'PostUpdate'));
    });

    test('ends a body at its semicolon', () => {
      const create = { type: 'object', properties: { title } };
      const derived = deriveResourceTypes(
        'export type PostReplace = Record<string, unknown>;\nexport type Other = 1;\n',
        schema({ PostCreate: create, PostReplace: create }),
        ['Post']
      );

      expect(derived).toBe(
        'export type PostReplace = PostCreate;\nexport type Other = 1;\n'
      );
    });
  });
});
