import {
  moduleTypes,
  realtimeModuleType
} from '../../../generators/types/module-types';
import { TypeRegistry } from '../../../generators/types/type-registry';
import { OpenApiDocument } from '../../../types';
import { realtimeSpec } from '../../../utils';
import { createRealtimeOpenApiSchema } from '../../fixtures/realtime-spec';

const createDocument = (
  titles: string[],
  document: Partial<OpenApiDocument> = {}
): OpenApiDocument => ({
  openapi: '3.0.3',
  info: { title: 'Test', version: '1' },
  components: {
    schemas: Object.fromEntries(
      titles.map((title, i) => [`def-${i}`, { title, type: 'object' }])
    )
  },
  ...document
});

const declare = (document: OpenApiDocument) =>
  moduleTypes(document, new TypeRegistry(document, []));

const find = (declarations: string[], name: string) =>
  declarations.find((d) => d.startsWith(`export type ${name} = `));

describe('module-types', () => {
  describe('moduleTypes', () => {
    test('types what a module has, and never what it lacks', () => {
      const types = declare(
        createDocument(['LoginRequest', 'HealthCheckResponse'])
      );

      expect(find(types, 'AuthModuleType')).toContain(
        'loginRequest: LoginRequest; authenticationResponse: never;'
      );
      expect(find(types, 'HealthModuleType')).toBe(
        'export type HealthModuleType = { checkResponse: HealthCheckResponse; liveResponse: never; readyResponse: never; metricsResponse: never; };'
      );
      expect(find(types, 'PaymentsModuleType')).toBeUndefined();
      expect(find(types, 'RealtimeModuleType')).toBeUndefined();
    });

    test('reads the identity from the response of the me route', () => {
      const content = {
        'application/json': { schema: { $ref: '#/components/schemas/def-0' } }
      };
      const types = declare(
        createDocument(['Me'], {
          paths: { '/sign/me': { get: { responses: { 200: { content } } } } },
          'x-appweaver-config': { routePrefixes: { auth: '/sign' } }
        })
      );

      expect(find(types, 'AuthModuleType')).toContain('identity: Me;');
    });

    test('types the records of the payments', () => {
      const types = declare(
        createDocument(['PaymentsSetupRequest', 'PaymentSingle'])
      );

      expect(find(types, 'PaymentsModuleType')).toContain(
        'payment: PaymentSingle;'
      );
      expect(find(types, 'PaymentsModuleType')).toContain(
        'transaction: Record<string, unknown>;'
      );
    });

    test('groups the types of every resource of the API', () => {
      const titles = ['PostCreate', 'PostRelationCreate', 'PostSingle'];
      const resourcePaths = [{ name: 'Post' }];

      expect(
        find(
          declare(
            createDocument(titles, { 'x-appweaver-config': { resourcePaths } })
          ),
          'PostResourceModuleType'
        )
      ).toBe(
        'export type PostResourceModuleType = { single: PostSingle; create: PostCreate; };'
      );
      expect(
        find(declare(createDocument(titles)), 'PostRelationResourceModuleType')
      ).toBeDefined();
    });
  });

  describe('realtimeModuleType', () => {
    test('types the channels, the resources, the actions and the streams', () => {
      const registry = new TypeRegistry(createDocument(['PostSingle']), []);

      expect(
        realtimeModuleType(
          realtimeSpec(createRealtimeOpenApiSchema())!,
          registry
        )
      ).toBe(
        'export type RealtimeModuleType = { channels: { "order.shipped": { payload: { orderId: number; carrier: string | null; }; params: { orderId?: number; }; }; ping: { payload: unknown; params: undefined; }; }; ' +
          'resources: { Post: { actions: "create" | "update"; record: PostSingle; }; Missing: { actions: "delete"; record: Record<string, unknown>; }; }; ' +
          'actions: { "chat.typing": { payload: { roomId: number; tags?: string[]; }; response: { seen: boolean; }; }; cursor: { payload: Record<string, never>; response: unknown; }; assistant: { payload: { prompt: string; }; response: unknown; chunk: string; }; voice: { payload: Record<string, never>; response: unknown; input: Uint8Array; }; }; ' +
          'streams: { "room.answer": { chunk: string; params: { roomId: number; }; }; radio: { chunk: Uint8Array; params: undefined; }; ticks: { chunk: { price: number; }; params: undefined; }; }; };'
      );
    });

    test('types a spec without any part', () => {
      const registry = new TypeRegistry(createDocument([]), []);

      expect(
        realtimeModuleType({ routePrefix: '/rt' } as never, registry)
      ).toBe(
        'export type RealtimeModuleType = { channels: {}; resources: {}; actions: {}; streams: {}; };'
      );
    });
  });
});
