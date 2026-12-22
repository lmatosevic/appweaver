import { RouteConverter } from '../../../generators/types/route-types';
import { SchemaConverter } from '../../../generators/types/schema-converter';
import { NEVER, printType } from '../../../generators/types/type-node';
import { TypeRegistry } from '../../../generators/types/type-registry';
import {
  OpenApiComponents,
  OpenApiDocument,
  OpenApiPathItem,
  Referenced
} from '../../../types';

type Paths = Record<string, Referenced<OpenApiPathItem>>;

const problem = (code: string) => ({
  description: 'Error',
  content: {
    'application/problem+json': {
      schema: {
        allOf: [
          { $ref: '#/components/schemas/Problem' },
          {
            type: 'object',
            required: ['code'],
            properties: { code: { const: code } }
          }
        ]
      }
    }
  }
});

const components: OpenApiComponents = {
  schemas: {
    Problem: { type: 'object', properties: { detail: { type: 'string' } } },
    Post: { type: 'object' }
  },
  responses: { NotFound: problem('RESOURCE_NOT_FOUND') },
  parameters: {
    Lang: { name: 'lang', in: 'query', schema: { type: 'string' } }
  },
  requestBodies: { Post: { required: true } },
  headers: { Rate: { schema: { type: 'integer' } } },
  pathItems: { Ping: { get: { responses: { 204: { description: 'Pong' } } } } }
};

const json = (type: string) => ({
  content: { 'application/json': { schema: { type } } }
});
const errors = { 404: { $ref: '#/components/responses/NotFound' } };

const convert = (paths: Paths, comments = false, taken: string[] = []) => {
  const document = { components, paths } as unknown as OpenApiDocument;
  const registry = new TypeRegistry(document, []);
  taken.forEach((name) => registry.claim(name));
  const routes = new RouteConverter(
    new SchemaConverter(document, registry),
    registry,
    Object.values(paths)
  );
  const print = (type: Parameters<typeof printType>[0]) =>
    printType(type, comments);

  return {
    paths: print(routes.convertPaths('paths', paths)),
    components: print(routes.convertComponents(components, NEVER)),
    operations: routes.operations.map(({ name, type }) => [name, print(type)]),
    declarations: routes.declarations(comments).join('\n'),
    enums: [...registry.enums.keys()]
  };
};

describe('route-types', () => {
  describe('convertPaths', () => {
    test('lists only the parameters, body and methods of a path', () => {
      const { paths } = convert({
        '/posts/{id}': {
          parameters: [
            { name: 'id', in: 'path', required: true, schema: {} },
            { $ref: '#/components/parameters/Lang' }
          ],
          get: {
            parameters: [
              {
                name: 'id',
                in: 'path',
                required: true,
                schema: { type: 'integer' }
              },
              { name: 'sort', in: 'query', schema: { enum: ['asc'] } },
              { name: 'X-Key', in: 'header', required: true }
            ],
            responses: { 200: json('string') }
          }
        }
      });

      expect(paths).toContain(
        'parameters: { query?: { lang?: components["parameters"]["Lang"]; }; path: { id: unknown; }; };'
      );
      expect(paths).toContain(
        'parameters: { query?: { lang?: components["parameters"]["Lang"]; sort?: PathsPostsIdGetParametersQuerySort; }; header: { "X-Key": string; }; path: { id: number; }; };'
      );
      expect(paths).not.toContain('never');
      expect(paths).not.toContain('requestBody');
    });

    test('writes the body of a request with its media types', () => {
      const { paths } = convert({
        '/a': {
          post: { requestBody: { ...json('string'), required: true } },
          put: { requestBody: { $ref: '#/components/requestBodies/Post' } },
          patch: { requestBody: {} }
        }
      });

      expect(paths).toContain(
        'requestBody: { content: { "application/json": string; }; };'
      );
      expect(paths).toContain(
        'requestBody: components["requestBodies"]["Post"];'
      );
      expect(paths).toContain(
        'requestBody?: { content: { "*/*"?: never; }; };'
      );
      expect(paths).toContain('responses: never;');
    });

    test('writes the responses of one media type with the helpers', () => {
      const { paths, declarations } = convert({
        '/a': {
          get: {
            responses: {
              200: json('string'),
              201: { content: { 'text/csv': {} } },
              204: { description: 'Nothing' },
              400: problem('A')
            }
          }
        }
      });

      expect(paths).toContain('200: JsonResponse<string>;');
      expect(paths).toContain('201: ContentResponse<"text/csv", unknown>;');
      expect(paths).toContain('204: EmptyResponse;');
      expect(paths).toContain('400: ProblemResponse<"A">;');
      expect(declarations).toContain(
        'export type JsonResponse<T> = { headers: { [name: string]: unknown }; content: { "application/json": T } };'
      );
      expect(declarations).toContain(
        'content: { "application/problem+json": components["schemas"]["Problem"] & { code: Code } }'
      );
    });

    test('writes the error codes of a response in place, without an enum', () => {
      const response = problem('A');
      const [, narrowed] =
        response.content['application/problem+json'].schema.allOf;
      narrowed.properties = { code: { enum: ['A', 'B'] } } as never;
      const { paths, enums } = convert({
        '/a': { get: { responses: { 400: response } } }
      });

      expect(paths).toContain('400: ProblemResponse<"A" | "B">;');
      expect(enums).toEqual([]);
    });

    test('writes problem details of another shape with the helper of any body', () => {
      const media = 'application/problem+json';
      const { paths } = convert({
        '/a': {
          get: {
            responses: {
              400: problem('A'),
              401: { content: { [media]: { schema: { type: 'string' } } } },
              402: {
                content: {
                  [media]: {
                    schema: {
                      allOf: [
                        { $ref: '#/components/schemas/Post' },
                        {
                          required: ['code'],
                          properties: { code: { const: 'B' } }
                        }
                      ]
                    }
                  }
                }
              },
              403: {
                content: {
                  [media]: {
                    schema: {
                      allOf: [
                        { $ref: '#/components/schemas/Problem' },
                        { properties: { code: { const: 'C' } } }
                      ]
                    }
                  }
                }
              }
            }
          }
        }
      });

      expect(paths).toContain(`401: ContentResponse<"${media}", string>;`);
      expect(paths).toContain(
        `402: ContentResponse<"${media}", components["schemas"]["Post"] & { code: "B"; }>;`
      );
      expect(paths).toContain(
        `403: ContentResponse<"${media}", components["schemas"]["Problem"] & { code?: "C"; }>;`
      );
    });

    test('writes in full a response with headers or several media types', () => {
      const { paths } = convert({
        '/a': {
          get: {
            responses: {
              200: {
                headers: {
                  'X-Total': { required: true, schema: { type: 'integer' } },
                  'X-Rate': { $ref: '#/components/headers/Rate' },
                  'X-Json': json('string'),
                  'X-Any': {}
                }
              },
              201: { content: { 'text/plain': {}, 'text/csv': {} } }
            }
          }
        }
      });

      expect(paths.replace(/\s+/g, ' ')).toContain(
        '200: { headers: { "X-Total": number; "X-Rate"?: components["headers"]["Rate"]; "X-Json"?: string; "X-Any"?: unknown; [name: string]: unknown; }; content?: never; };'
      );
      expect(paths.replace(/\s+/g, ' ')).toContain(
        'content: { "text/plain": unknown; "text/csv": unknown; };'
      );
    });

    test('declares once the error responses two operations share', () => {
      const { paths, declarations } = convert({
        '/a': {
          get: { responses: { 200: json('string'), ...errors } },
          post: { responses: errors },
          put: {
            responses: {
              500: { $ref: '#/components/responses/NotFound' }
            }
          }
        }
      });

      expect(paths).toContain(
        'responses: { 200: JsonResponse<string>; } & ErrorResponses1;'
      );
      expect(paths).toContain('responses: ErrorResponses1;');
      expect(paths).toContain('500: components["responses"]["NotFound"];');
      expect(declarations).toContain(
        'export type ErrorResponses1 = {\n  404: components["responses"]["NotFound"];\n};'
      );
      expect(declarations).not.toContain('ErrorResponses2');
    });

    test('declares the operations with an ID apart, once each', () => {
      const operation = {
        operationId: 'getA',
        responses: { 200: json('string') }
      };
      const { paths, operations } = convert({
        '/a': { get: operation },
        '/b': { get: operation }
      });

      expect(paths).toContain('get: operations["getA"];');
      expect(paths).toContain('200: JsonResponse<string>;');
      expect(operations).toEqual([
        ['getA', '{\n  responses: {\n    200: JsonResponse<string>;\n  };\n}']
      ]);
    });

    test('refers to a path item of the components', () => {
      expect(
        convert({ '/ping': { $ref: '#/components/pathItems/Ping' } }).paths
      ).toContain('"/ping": components["pathItems"]["Ping"];');
    });

    test('declares the helpers under a name the schema leaves free', () => {
      const { paths, declarations } = convert(
        { '/a': { get: { responses: { 200: json('string') } } } },
        false,
        ['JsonResponse']
      );

      expect(paths).toContain('200: JsonResponse_<string>;');
      expect(declarations).toContain('export type JsonResponse_<T>');
    });

    test('keeps the documentation with the comments', () => {
      const item: OpenApiPathItem = {
        get: {
          summary: 'Find a post',
          parameters: [{ name: 'id', in: 'path', description: 'The id' }],
          responses: { 200: { description: 'The post' } }
        }
      };
      const documented = convert({ '/a': item }, true);

      expect(documented.paths).toContain('/** Find a post */\n    get: {');
      expect(documented.paths).toMatch(/\/\*\* @description The id \*\/\s+id/);
      expect(documented.paths).toContain('/** @description The post */');
      expect(documented.declarations).toContain('/** A response without');
      expect(convert({ '/a': item }).declarations).not.toContain('/**');
    });
  });

  describe('convertComponents', () => {
    test('types every kind of component', () => {
      expect(convert({}).components.replace(/\s+/g, ' ')).toBe(
        '{ schemas: never; ' +
          'responses: { NotFound: ProblemResponse<"RESOURCE_NOT_FOUND">; }; ' +
          'parameters: { Lang: string; }; ' +
          'requestBodies: { Post: { content: { "*/*"?: never; }; }; }; ' +
          'headers: { Rate: number; }; ' +
          'pathItems: { Ping: { get: { responses: { 204: EmptyResponse; }; }; }; }; }'
      );
    });
  });
});
