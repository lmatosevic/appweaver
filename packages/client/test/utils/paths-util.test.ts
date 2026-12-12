import openapiTS, { astToString, OpenAPI3 } from 'openapi-typescript';
import { compactPaths } from '../../utils/paths-util';

const problem = (codes: string[]) => ({
  description: 'Error',
  content: {
    'application/problem+json': {
      schema: {
        allOf: [
          { $ref: '#/components/schemas/Problem' },
          {
            type: 'object',
            required: ['code'],
            properties: {
              code: { anyOf: codes.map((c) => ({ type: 'string', const: c })) }
            }
          }
        ]
      }
    }
  }
});

const json = (schema: unknown) => ({
  description: 'Default Response',
  content: { 'application/json': { schema } }
});

const errors = {
  '404': { $ref: '#/components/responses/NotFound' },
  '500': { $ref: '#/components/responses/Internal' }
};

/** A schema of a resource route, a file route, a route without content and a route of its own errors. */
function createSchema(): OpenAPI3 {
  return {
    openapi: '3.0.3',
    info: { title: 'Test', version: '1.0.0' },
    paths: {
      '/api/posts/{id}': {
        get: {
          parameters: [
            {
              name: 'id',
              in: 'path',
              required: true,
              schema: { type: 'number' }
            }
          ],
          responses: {
            '200': json({ $ref: '#/components/schemas/Post' }),
            ...errors
          }
        },
        patch: {
          parameters: [
            {
              name: 'id',
              in: 'path',
              required: true,
              schema: { type: 'number' }
            }
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Post' }
              }
            }
          },
          responses: {
            '200': json({ $ref: '#/components/schemas/Post' }),
            ...errors
          }
        }
      },
      '/files/{*}': {
        get: {
          parameters: [
            {
              name: '*',
              in: 'path',
              required: true,
              schema: { type: 'string' }
            }
          ],
          responses: {
            '200': {
              description: 'File',
              content: {
                'application/octet-stream': { schema: { type: 'string' } }
              }
            },
            '404': { $ref: '#/components/responses/NotFound' }
          }
        }
      },
      '/auth/google': {
        get: { responses: { '302': { description: 'Redirect' } } }
      }
    },
    components: {
      schemas: {
        Problem: {
          title: 'Problem',
          type: 'object',
          required: ['code'],
          properties: { code: { type: 'string' } }
        },
        Post: {
          title: 'Post',
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'number' } }
        }
      },
      responses: {
        NotFound: problem(['RESOURCE_NOT_FOUND']),
        Internal: problem(['INTERNAL_ERROR'])
      }
    }
  } as unknown as OpenAPI3;
}

/** Generates the types of a schema, compacted. */
async function compact(
  schema: OpenAPI3 = createSchema(),
  options: { taken?: string[]; comments?: boolean } = {}
): Promise<string> {
  const ast = await openapiTS(schema, { exportType: true });
  const result = compactPaths(
    ast,
    new Set(options.taken ?? ['Problem', 'Post']),
    options.comments ?? false
  );
  return `${astToString(result.ast)}\n${result.declarations}`;
}

describe('paths-util', () => {
  describe('compactPaths', () => {
    test('leaves out the members typed never', async () => {
      const types = await compact();

      expect(
        types.slice(0, types.indexOf('export type webhooks'))
      ).not.toContain('?: never');
      expect(types).toContain('parameters: { path: { id: number; }; };');
    });

    test('writes the responses of one media type with the helpers', async () => {
      const types = await compact();

      expect(types).toContain(
        '200: JsonResponse<components["schemas"]["Post"]>'
      );
      expect(types).toContain(
        '200: ContentResponse<"application/octet-stream", string>;'
      );
      expect(types).toContain('302: EmptyResponse;');
      expect(types).toContain(
        'NotFound: ProblemResponse<"RESOURCE_NOT_FOUND">;'
      );
      expect(types).toContain(
        'export type ProblemResponse<Code extends string> = { headers: { [name: string]: unknown }; content: { "application/problem+json": components["schemas"]["Problem"] & { code: Code } } };'
      );
    });

    test('declares once the error responses two operations share', async () => {
      const types = await compact();

      expect(types).toContain('} & ErrorResponses1;');
      expect(types.match(/& ErrorResponses1;/g)).toHaveLength(2);
      expect(types).toContain(
        'export type ErrorResponses1 = {\n404: components["responses"]["NotFound"];'
      );
      // The errors of a single operation stay inline
      expect(types).toContain('404: components["responses"]["NotFound"];\n');
      expect(types).not.toContain('ErrorResponses2');
    });

    test('writes the shared error responses alone of an operation without another response', async () => {
      const schema: any = createSchema();
      schema.paths['/api/posts/{id}'].get.responses = errors;
      schema.paths['/api/posts/{id}'].patch.responses = errors;

      const types = await compact(schema);

      expect(types).toContain('responses: ErrorResponses1;');
    });

    test('declares the helpers under a name the schema leaves free', async () => {
      const types = await compact(createSchema(), {
        taken: ['Problem', 'Post', 'JsonResponse']
      });

      expect(types).toContain('export type JsonResponse_<T>');
      expect(types).toContain('200: JsonResponse_<');
    });

    test('keeps a response of another shape as it is', async () => {
      const schema: any = createSchema();
      schema.paths['/auth/google'].get.responses['200'] = {
        description: 'Two media types',
        content: {
          'application/json': { schema: { type: 'string' } },
          'text/plain': { schema: { type: 'string' } }
        }
      };
      schema.components.responses.Internal = {
        description: 'Plain',
        content: { 'application/problem+json': { schema: { type: 'string' } } }
      };

      const types = await compact(schema);

      expect(types).toContain('"text/plain": string;');
      expect(types).toContain(
        'Internal: ContentResponse<"application/problem+json", string>;'
      );
    });

    test('keeps the documentation, on several lines, with the comments', async () => {
      const schema: any = createSchema();
      schema.paths['/api/posts/{id}'].get.summary = 'Find a post';
      schema.paths['/api/posts/{id}'].get.parameters[0].description = 'The id';

      const types = await compact(schema, { comments: true });

      expect(types).toContain('Find a post');
      expect(types).toMatch(/\/\*\* @description The id \*\/\s+id: number;/);
      expect(types).toContain('/** @description Default Response */');
    });

    test('leaves the documentation out without the comments', async () => {
      const schema: any = createSchema();
      schema.paths['/api/posts/{id}'].get.parameters[0].description = 'The id';

      const types = await compact(schema);

      expect(types).not.toContain('The id');
      expect(types).toContain('parameters: { path: { id: number; }; };');
    });

    test('keeps the parameters shared by the operations of a path', async () => {
      const schema: any = createSchema();
      schema.paths['/files/{*}'].parameters = [
        { name: 'Range', in: 'header', schema: { type: 'string' } }
      ];

      const types = await compact(schema);

      expect(types).toContain('parameters: { header?: { Range?: string; }; };');
    });

    test('adds nothing to types without paths', async () => {
      const types = await compact({
        openapi: '3.0.3',
        info: { title: 'Empty', version: '1.0.0' },
        paths: {}
      });

      expect(types).not.toContain('JsonResponse');
      expect(types).not.toContain('ErrorResponses');
    });
  });
});
