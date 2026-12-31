import { transformSync } from '@swc/core';
import * as rxjs from 'rxjs';
import { Observable } from 'rxjs';
import { compileFunction } from 'vm';
import * as clientLibrary from '../../index';
import * as angularLibrary from '../../angular';
import * as reactLibrary from '../../react';
import { ClientError } from '../../errors';
import { generateClient } from '../../generators/generate-client';
import {
  createOpenApiSchema,
  createPaymentsOpenApiSchema
} from '../fixtures/openapi-schema';
import { createRealtimeOpenApiSchema } from '../fixtures/realtime-spec';

/** Compiles a generated client to a CommonJS module. */
function toCommonJs(source: string): string {
  return transformSync(source, {
    jsc: { parser: { syntax: 'typescript' }, target: 'es2022' },
    module: { type: 'commonjs' }
  }).code;
}

describe('generate-client', () => {
  describe('generateClient', () => {
    let client: string;

    beforeAll(async () => {
      client = await generateClient(createOpenApiSchema());
    });

    test('derives the class name from the schema title', () => {
      expect(client).toContain('export class CMSAPIClient extends FetchClient');
      expect(client).toContain(
        'export function createClient(config: ClientConfig): CMSAPIClient'
      );
    });

    test('falls back to WeaverClient when the title is empty', async () => {
      const schema = createOpenApiSchema();
      schema.info.title = '';
      const generated = await generateClient(schema);
      expect(generated).toContain('export class WeaverClient');
    });

    test('camel cases a multi word title', async () => {
      const schema = createOpenApiSchema();
      schema.info.title = 'my-blog api';
      const generated = await generateClient(schema);
      expect(generated).toContain('export class MyBlogApiClient');
    });

    test('sanitizes an explicitly provided client name', async () => {
      const generated = await generateClient(
        createOpenApiSchema(),
        'My Custom-Client!'
      );
      expect(generated).toContain('export class MyCustomClient');
    });

    test('adds an auth client with the configured prefix', () => {
      expect(client).toContain(
        `this.authClient<AuthModuleType, ['refresh', 'changePassword', 'exchangeToken', 'listSessions', 'endSession', 'endOtherSessions']>('/auth')`
      );
      expect(client).toContain('public auth =');
    });

    test('adds an account client omitting the unused operations', () => {
      expect(client).toContain('public account =');
      expect(client).toContain(`this.accountClient<AccountModuleType,`);
      expect(client).toContain(`'sendVerifyEmail'`);
      expect(client).toContain(`>('/auth/account')`);
    });

    test('adds a two-factor client under the 2FA path of the account', () => {
      expect(client).toContain('public twoFactor =');
      expect(client).toContain(`this.twoFactorClient<TwoFactorModuleType,`);
      expect(client).toContain(`'verify'`);
      expect(client).not.toMatch(/\['[^\]]*'challenge'/);
      expect(client).not.toMatch(/\['[^\]]*'disableMethod'/);
      expect(client).toContain(`>('/auth/account/two-factor')`);
    });

    test('takes the 2FA prefix of the schema', async () => {
      const schema = createOpenApiSchema();
      schema['x-appweaver-config'].routePrefixes.twoFactor = '/mfa';
      schema.paths!['/mfa/verify'] =
        schema.paths!['/auth/account/two-factor/challenge'];

      const generated = await generateClient(schema);

      expect(generated).toContain(`>('/mfa')`);
      expect(generated).not.toContain(`'/auth/account/two-factor'`);
    });

    test('adds no payments client to an API without the payments routes', () => {
      expect(client).not.toContain('paymentsClient');
    });

    test('adds a payments client under the prefix of the API', async () => {
      const generated = await generateClient(createPaymentsOpenApiSchema());

      expect(generated).toContain(
        'public payments = this.paymentsClient<PaymentsModuleType, ['
      );
      expect(generated).toContain(`>('/api')`);
      // The operations the API has no route of are left out
      const omitted = generated.match(/paymentsClient<[^[]*\[([^\]]*)]/)![1];
      expect(omitted).toContain(`'portal'`);
      expect(omitted).toContain(`'capture'`);
      for (const used of [
        'setupPaymentMethod',
        'removePaymentMethod',
        'subscribe',
        'resumeSubscription',
        'refund'
      ]) {
        expect(omitted).not.toContain(`'${used}'`);
      }
      // Called by the payments client, the read route by the client of its resource
      expect(generated).not.toContain('PaymentMethodsSetup');
      expect(generated).not.toContain('deleteApiPaymentMethods');
      expect(generated).toContain('public paymentSubscription =');
    });

    test('takes the payments routes of an API at the root', async () => {
      const schema: any = createPaymentsOpenApiSchema();
      schema['x-appweaver-config'].routePrefixes.api = '/';
      schema.paths = {
        '/payments/portal': schema.paths['/api/payment-methods/setup']
      };

      const generated = await generateClient(schema);

      expect(generated).toMatch(/this\.paymentsClient<[^>]*>\(''\)/);
      expect(generated).toMatch(/paymentsClient<[^[]*\[[^\]]*'refund'/);
      expect(generated).not.toMatch(/paymentsClient<[^[]*\[[^\]]*'portal'/);
    });

    test('leaves the routes of an application with the paths of the payments custom ones', async () => {
      const schema: any = createOpenApiSchema();
      schema.paths['/api/payments/{id}/refund'] = {
        post: { responses: { 200: { description: 'Refunded' } } }
      };
      // Marked, but not a route the payments client calls
      schema.paths['/api/payments/report'] = {
        post: {
          'x-appweaver-module': 'payments',
          responses: { 200: { description: 'Report' } }
        }
      };

      const generated = await generateClient(schema);

      expect(generated).not.toContain('paymentsClient');
      expect(generated).toContain(
        `public postApiPaymentsByIdRefund = this.customRequest('post', '/api/payments/{id}/refund')`
      );
      expect(generated).toContain(
        `public postApiPaymentsReport = this.customRequest('post', '/api/payments/report')`
      );
    });

    test('adds a health client omitting the unused operations', () => {
      expect(client).toContain(
        `public health = this.healthClient<HealthModuleType, ['live', 'ready', 'metrics']>('/health')`
      );
    });

    test('adds a files client without a module type', () => {
      expect(client).toContain(
        `public files = this.filesClient<['protected']>('/files')`
      );
    });

    test('keeps the time series operations of a resource with series routes', async () => {
      const schema = createOpenApiSchema();
      const paths: Record<string, any> = schema.paths!;
      const operation = paths['/api/posts/{id}/files'].post;
      paths['/api/posts/{id}/series'] = { get: operation, post: operation };
      paths['/api/posts/series'] = { post: operation };
      paths['/api/posts/series/query'] = { post: operation };
      paths['/api/posts/{id}/delete-series'] = { post: operation };

      const generated = await generateClient(schema);

      expect(generated).toContain(
        `public post = this.resourceClient<PostResourceModuleType, ['aggregate', 'export', 'deleteFiles', 'fileVersions', 'deleteFileVersions', 'bulkUpdate', 'bulkReplace']>('/api/posts')`
      );
    });

    test('adds a resource client for every resource path', () => {
      expect(client).toContain(
        `public post = this.resourceClient<PostResourceModuleType, ['aggregate', 'export', 'deleteFiles', 'fileVersions', 'deleteFileVersions', 'bulkUpdate', 'bulkReplace']>('/api/posts')`
      );
      expect(client).toContain(`public user = this.resourceClient<`);
      expect(client).toContain(`>('/api/users')`);
    });

    test('lists the used or the omitted operations, whichever is shorter, without the inapplicable ones', () => {
      expect(client).toContain(
        `public user = this.resourceClient<UserResourceModuleType, { only: ['find'] }>('/api/users')`
      );
      expect(client).not.toMatch(/public post = [^\n]*'writeSeries'/);
    });

    test('maps the bulk routes to the bulk operations', () => {
      const postLine = client
        .split('\n')
        .find((line) => line.includes('public post ='))!;
      expect(postLine).not.toContain(`'bulkCreate'`);
      expect(postLine).not.toContain(`'bulkDelete'`);
      expect(client).not.toContain('postApiPostsBulk');
    });

    test('maps the PATCH route to update and the PUT route to replace', () => {
      const userLine = client
        .split('\n')
        .find((line) => line.includes('public user ='))!;
      expect(userLine).not.toContain(`'update'`);
      expect(userLine).not.toContain(`'replace'`);
      expect(client).not.toMatch(/public post = [^\n]*'(update|replace)'/);
    });

    test('adds custom requests for unrecognized routes', () => {
      expect(client).toContain(
        `public info = this.customRequest('get', '/api/')`
      );
      expect(client).toContain(
        `public postApiPublishPosts = this.customRequest('post', '/api/publish-posts')`
      );
    });

    test('reads only the methods of a path as routes', async () => {
      const schema = createOpenApiSchema();
      Object.assign(schema.paths!['/api/publish-posts'], {
        summary: 'Publishing',
        servers: []
      });

      expect(await generateClient(schema)).toBe(client);
    });

    test('skips OAuth2 login provider routes', () => {
      expect(client).not.toContain('/auth/login/google');
    });

    test('skips resources without a configured base path', async () => {
      const schema = createOpenApiSchema();
      (schema as any)['x-appweaver-config'].resourcePaths = [
        { name: 'Post', basePath: '/posts' }
      ];
      const generated = await generateClient(schema);
      expect(generated).toContain('public post =');
      expect(generated).not.toContain('public user =');
    });

    test('imports the types module when a types path is given', async () => {
      const generated = await generateClient(
        createOpenApiSchema(),
        undefined,
        'fetch',
        './schema'
      );
      expect(generated).toContain(`import * as Type from './schema';`);
      expect(generated).toContain('extends FetchClient<Type.paths>');
      expect(generated).toContain('this.authClient<Type.AuthModuleType');
    });

    test('generates a client without generic types when noTypes is set', async () => {
      const generated = await generateClient(
        createOpenApiSchema(),
        undefined,
        'fetch',
        './schema',
        true
      );
      expect(generated).not.toContain('import * as Type');
      expect(generated).toContain(
        'export class CMSAPIClient extends FetchClient {'
      );
      expect(generated).toContain(`public auth = this.authClient('/auth')`);
      expect(generated).toContain(
        `public post = this.resourceClient('/api/posts')`
      );
    });

    describe('error exports', () => {
      /** The fixture schema declaring the problem details of an Appweaver API. */
      const withProblemDetails = () => {
        const schema: any = createOpenApiSchema();
        schema.components.schemas['def-problem'] = {
          title: 'ProblemDetails',
          type: 'object',
          properties: { code: { type: 'string', enum: ['RESOURCE_NOT_FOUND'] } }
        };
        return schema;
      };

      test('types the API error by the error codes of the schema', async () => {
        const generated = await generateClient(withProblemDetails());

        expect(generated).toContain(
          "import { type ClientConfig, ClientError, FetchClient, type ClientRouteErrorCode, isClientError } from '@appweaver/client';"
        );
        expect(generated).toContain(
          "export type ApiError = ClientError<components['schemas']['def-problem']['code']>;"
        );
        expect(generated).toContain(
          'export function isApiError(error: unknown): error is ApiError {'
        );
        expect(generated).toContain(
          'export type RouteErrorCode<Method extends string, Path extends keyof paths> ='
        );
        expect(generated).toContain(
          '  ClientRouteErrorCode<paths, Method, Path>;'
        );
      });

      test('refers to the types module when a types path is given', async () => {
        const generated = await generateClient(
          withProblemDetails(),
          undefined,
          'fetch',
          './schema'
        );

        expect(generated).toContain(
          "export type ApiError = ClientError<Type.components['schemas']['def-problem']['code']>;"
        );
        expect(generated).toContain('Path extends keyof Type.paths');
      });

      test('leaves the API error untyped without problem details', () => {
        expect(client).toContain('export type ApiError = ClientError;');
      });

      test('generates the guard only for an untyped client', async () => {
        const generated = await generateClient(
          withProblemDetails(),
          undefined,
          'fetch',
          undefined,
          true
        );

        expect(generated).toContain('export type ApiError = ClientError;');
        expect(generated).toContain('export function isApiError(');
        expect(generated).not.toContain('RouteErrorCode');
      });
    });

    test('generates an Angular client', async () => {
      const generated = await generateClient(
        createOpenApiSchema(),
        undefined,
        'angular'
      );
      expect(generated).toContain(
        `import { AngularClient } from '@appweaver/client/angular';`
      );
      expect(generated).toContain(`from '@angular/common/http';`);
      expect(generated).toContain(
        'export class CMSAPIClient extends AngularClient'
      );
      expect(generated).toContain(
        'constructor(http: HttpClient, config: ClientConfig)'
      );
      expect(generated).toContain('public auth =');
      expect(generated).not.toContain('export function createClient');
    });

    describe('Angular fetch handler', () => {
      class HttpHeaders {
        private readonly map: Map<string, string>;

        constructor(init: Record<string, string> = {}) {
          this.map = new Map(
            Object.entries(init).map(([key, value]) => [
              key.toLowerCase(),
              value
            ])
          );
        }

        public get(key: string): string | null {
          return this.map.get(key.toLowerCase()) ?? null;
        }

        public keys(): string[] {
          return [...this.map.keys()];
        }
      }

      class HttpErrorResponse {
        public readonly headers = new HttpHeaders({
          'content-type': 'application/problem+json'
        });

        constructor(
          public readonly status: number,
          public readonly statusText: string,
          public readonly error: unknown
        ) {}
      }

      /** Compiles the generated Angular client, its HttpClient answering every request with `respond`. */
      const createAngularClient = async (respond: () => Observable<any>) => {
        const generated = await generateClient(
          createOpenApiSchema(),
          undefined,
          'angular',
          undefined,
          true
        );
        const outputText = toCommonJs(generated);
        const modules: Record<string, unknown> = {
          '@appweaver/client': clientLibrary,
          '@appweaver/client/angular': angularLibrary,
          '@angular/common/http': { HttpErrorResponse, HttpHeaders },
          rxjs
        };
        const module = { exports: {} as any };
        compileFunction(outputText, ['require', 'module', 'exports'])(
          (name: string) => modules[name],
          module,
          module.exports
        );
        const http = { request: respond };
        return new module.exports.CMSAPIClient(http, {
          baseUrl: 'https://api.test'
        });
      };

      test('resolves an error status as the ClientError of its problem details', async () => {
        const problem = {
          type: 'about:blank',
          title: 'Not Found',
          status: 404,
          code: 'RESOURCE_NOT_FOUND',
          detail: 'Post 123 not found'
        };
        const client = await createAngularClient(() =>
          rxjs.throwError(
            () =>
              new HttpErrorResponse(
                404,
                'Not Found',
                new Blob([JSON.stringify(problem)], {
                  type: 'application/problem+json'
                })
              )
          )
        );

        const error = await rxjs
          .firstValueFrom(client.post.find(123))
          .catch((e: unknown) => e);

        expect(error).toBeInstanceOf(ClientError);
        expect(error).toMatchObject({
          status: 404,
          code: 'RESOURCE_NOT_FOUND',
          message: 'Post 123 not found'
        });
      });

      test('rethrows a network error', async () => {
        const networkError = new HttpErrorResponse(0, 'Unknown Error', null);
        const client = await createAngularClient(() =>
          rxjs.throwError(() => networkError)
        );

        await expect(rxjs.firstValueFrom(client.post.find(123))).rejects.toBe(
          networkError
        );
      });
    });

    describe('React bindings', () => {
      /** Compiles the generated React client and returns its exports. */
      const compileReactClient = async () => {
        const generated = await generateClient(
          createOpenApiSchema(),
          undefined,
          'react',
          undefined,
          true
        );
        const outputText = toCommonJs(generated);
        const modules: Record<string, unknown> = {
          '@appweaver/client': clientLibrary,
          '@appweaver/client/react': reactLibrary
        };
        const module = { exports: {} as any };
        compileFunction(outputText, ['require', 'module', 'exports'])(
          (name: string) => modules[name],
          module,
          module.exports
        );
        return module.exports;
      };

      test('generates a fetch client with the React bindings', async () => {
        const generated = await generateClient(
          createOpenApiSchema(),
          undefined,
          'react'
        );

        expect(generated).toContain(
          `import { createReactClient } from '@appweaver/client/react';`
        );
        expect(generated).toContain(
          'export class CMSAPIClient extends FetchClient<paths>'
        );
        expect(generated).toContain('export function createClient');
        expect(generated).toContain(
          `export const customQueries = ['info'] as const;`
        );
        expect(generated).toContain(
          'export const { ClientProvider, useClient, useApi, createApi } = createReactClient(createClient, { queries: customQueries });'
        );
      });

      test('leaves the bindings out of the fetch client', async () => {
        const generated = await generateClient(createOpenApiSchema());

        expect(generated).not.toContain('createReactClient');
        expect(generated).not.toContain('customQueries');
      });

      test('makes queries of the GET custom routes and mutations of the others', async () => {
        const { createClient, createApi, customQueries } =
          await compileReactClient();

        const api = createApi(createClient({ baseUrl: 'https://api.test' }));

        expect(customQueries).toEqual(['info']);
        expect(api.info.queryKey()).toEqual(['info']);
        expect(api.postApiPublishPosts.mutationKey()).toEqual([
          'postApiPublishPosts'
        ]);
        expect(api.post.find.queryKey(1)).toEqual(['post', 'find', 1]);
        expect(api.auth.login.mutationKey()).toEqual(['auth', 'login']);
      });
    });

    describe('GET query routes', () => {
      const getOperation = () => ({
        get: {
          'x-appweaver-resource': 'Post',
          parameters: [],
          responses: (createOpenApiSchema().paths as any)['/api/posts/query']
            .post.responses
        }
      });

      const postLine = (generated: string): string =>
        generated.split('\n').find((line) => line.includes('public post ='))!;

      test('sends the query and aggregate exposed only as GET with the GET method', async () => {
        const schema = createOpenApiSchema();
        const paths = schema.paths as any;
        paths['/api/posts/query'] = getOperation();
        paths['/api/posts/aggregate'] = getOperation();

        const generated = await generateClient(schema);

        expect(postLine(generated)).toContain(
          `('/api/posts', { query: 'get', aggregate: 'get' })`
        );
        expect(postLine(generated)).not.toContain(`'aggregate'`);
        expect(generated).not.toContain('getApiPostsQuery');
        expect(generated).not.toContain('getApiPostsAggregate');
      });

      test('sends a query exposed with both methods as POST', async () => {
        const schema = createOpenApiSchema();
        const paths = schema.paths as any;
        paths['/api/posts/query'] = {
          ...paths['/api/posts/query'],
          ...getOperation()
        };

        const generated = await generateClient(schema);

        expect(postLine(generated)).toContain(`>('/api/posts')`);
        expect(postLine(generated)).not.toContain(`'query'`);
      });

      test('lists only the GET-only operations in the methods argument', async () => {
        const schema = createOpenApiSchema();
        const paths = schema.paths as any;
        paths['/api/posts/aggregate'] = getOperation();

        const generated = await generateClient(schema);

        expect(postLine(generated)).toContain(
          `('/api/posts', { aggregate: 'get' })`
        );
      });

      test('passes the methods argument to an untyped client', async () => {
        const schema = createOpenApiSchema();
        (schema.paths as any)['/api/posts/query'] = getOperation();

        const generated = await generateClient(
          schema,
          undefined,
          'fetch',
          undefined,
          true
        );

        expect(generated).toContain(
          `public post = this.resourceClient('/api/posts', { query: 'get' })`
        );
      });
    });

    test('accepts the schema as a JSON string', async () => {
      const generated = await generateClient(
        JSON.stringify(createOpenApiSchema())
      );
      expect(generated).toBe(client);
    });

    test('ignores path item references', async () => {
      const schema = createOpenApiSchema();
      (schema.paths as any)['/api/referenced'] = {
        $ref: '#/components/pathItems/referenced'
      };
      const generated = await generateClient(schema);
      expect(generated).not.toContain('/api/referenced');
    });

    test('exports the ClientError type', () => {
      expect(client).toContain('export { ClientError };');
    });
  });

  describe('realtime client', () => {
    test('adds the realtime client of an API with realtime routes', async () => {
      const generated = await generateClient(createRealtimeOpenApiSchema());

      expect(generated).toContain(
        "public realtime = this.realtimeClient<RealtimeModuleType>('/api/realtime', ['sse', 'websocket']);"
      );
      expect(generated).not.toContain("'/api/realtime/ticket'");
      expect(generated).not.toContain("'/api/realtime/actions/{name}'");
    });

    test('adds the realtime client without types', async () => {
      const generated = await generateClient(
        createRealtimeOpenApiSchema(),
        undefined,
        'fetch',
        './types',
        true
      );

      expect(generated).toContain(
        "public realtime = this.realtimeClient('/api/realtime', ['sse', 'websocket']);"
      );
    });

    test('passes no transports of an extension listing none', async () => {
      const schema = createRealtimeOpenApiSchema() as any;
      schema['x-appweaver-realtime'].transports = ['carrier-pigeon'];

      expect(await generateClient(schema)).toContain(
        "this.realtimeClient<RealtimeModuleType>('/api/realtime');"
      );
    });

    test('adds no realtime client to an API without realtime routes', async () => {
      expect(await generateClient(createOpenApiSchema())).not.toContain(
        'realtimeClient'
      );
    });
  });
});
