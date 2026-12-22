import { generateTypes } from '../../generators/generate-types';
import {
  createOpenApiSchema,
  createPaymentsOpenApiSchema
} from '../fixtures/openapi-schema';
import { createRealtimeOpenApiSchema } from '../fixtures/realtime-spec';

describe('generate-types', () => {
  describe('generateTypes', () => {
    let types: string;
    let commented: string;

    beforeAll(async () => {
      types = await generateTypes(createOpenApiSchema(), { comments: false });
      commented = await generateTypes(createOpenApiSchema());
    });

    test('types every route in the paths, the module and the resource ones included', () => {
      const paths = types.slice(
        types.indexOf('export type paths = {'),
        types.indexOf('export type webhooks')
      );
      expect(paths).toContain('"/api/publish-posts": {');
      expect(paths).toContain('"/api/posts/{id}": {');
      expect(paths).toContain('"/auth/login": {');
      expect(paths).not.toContain('?: never');
      expect(types).not.toContain('routeErrors');
    });

    test('writes the responses of the routes with the helpers', () => {
      expect(types).toContain('200: JsonResponse<PostSingle>;');
      expect(types).toContain('parameters: { path: { id: number; }; };');
      expect(types).toContain('export type JsonResponse<T> =');
    });

    test('keeps the doc comments unless left out', () => {
      expect(types).not.toContain('/**');
      expect(commented).toContain('/**');
    });

    test('extracts schema definitions into named exported types', () => {
      expect(types).toContain('export type PostSingle = {');
      expect(types).toContain('export type PostQueryResponse = {');
      expect(types).toContain('export type LoginRequest = {');
      expect(types).toContain('export type HealthCheckResponse = {');
    });

    test('extracts schema definitions carrying a description', () => {
      expect(types).toContain('export type PostQuerySort = {');
      expect(types).toContain('export type UserQuerySort = {');
      expect(commented).toContain(
        '@description Query sort for the Post resource'
      );
    });

    test('replaces the schema definition bodies with references', () => {
      expect(types).toMatch(/"def-1": PostSingle;/);
      expect(types).toMatch(/"def-16": HealthCheckResponse;/);
      expect(types).not.toMatch(/"def-\d+": \{/);
    });

    test('replaces cross references between definitions', () => {
      expect(types).toContain('items: PostSingle[]');
      expect(types).not.toContain('components["schemas"]["def-1"]');
    });

    test('adds validation JSDoc tags from the schema constraints', () => {
      expect(commented).toContain('@minLength 3');
      expect(commented).toContain('@maxLength 100');
      expect(commented).toContain('@minimum 1');
      expect(commented).toContain('@maximum 1000');
      expect(commented).toContain('@pattern ^.{8,}$');
      expect(commented).toContain('@format date-time');
      expect(commented).toContain('@format email');
    });

    test('keeps a property carrying a schema default optional', () => {
      expect(types).toContain('totalCount?: boolean;');
      expect(types).not.toContain('totalCount: boolean;');
    });

    test('names generated enums after the extracted type', () => {
      expect(types).toContain('export const PostSingleStatus = {');
      expect(types).toContain('status?: PostSingleStatus;');
      expect(types).not.toMatch(/\bDef\d+\w*\b/);
    });

    test('generates the enums as objects usable as values and as literals', () => {
      expect(types).not.toContain('export enum ');
      expect(types).toContain(
        'export type SortDirection = (typeof SortDirection)[keyof typeof SortDirection];'
      );
      expect(enumMembers(types, 'SortDirection')).toEqual([
        'asc: "asc"',
        'desc: "desc"'
      ]);
    });

    test('hoists a repeated enum into a single shared enum', () => {
      expect(enumNames(types, 'asc: "asc"')).toEqual(['SortDirection']);
      expect(types).toContain('id?: SortDirection;');
      expect(types).toContain('email?: SortDirection;');
    });

    test('names a hoisted enum after the definitions sharing it', () => {
      expect(enumNames(types, 'public: "public"')).toEqual(['PostVisibility']);
      expect(types).toContain('visibility?: PostVisibility;');
    });

    test('declares the repeated filter value once and references it', () => {
      expect(types).toContain(
        'export type QueryFilterScalar = string | number | boolean | null;'
      );
      expect(types).toMatch(
        /export type QueryFilterValue = QueryFilterScalar \| QueryFilterScalar\[] \| QueryCondition;/
      );

      const filter = extractType(types, 'PostQueryFilter');
      expect(filter).toContain('id?: QueryFilterValue;');
      expect(filter).toContain('title?: QueryFilterValue;');
      expect(filter).not.toContain('string | number | boolean | null');
    });

    test('keeps the branches a relation filter adds to the plain values', () => {
      expect(extractType(types, 'PostQueryFilter')).toContain(
        'author?: QueryFilterScalar | QueryFilterScalar[] | UserQueryFilter | UserQueryFilter[];'
      );
    });

    test('keeps the description of every filtered field', () => {
      const filter = extractType(commented, 'PostQueryFilter');
      expect(filter).toContain('@description Filter by the record id');
      expect(filter).toContain('@description Filter by the title field');
      expect(filter).toContain('@description Filter by the author relation');
    });

    test('leaves the references to the hoisted enums resolvable', () => {
      expect(types).not.toContain('components["schemas"]["SortDirection"]');
      expect(types).not.toContain('components["schemas"]["PostVisibility"]');
    });

    test('uses File types for binary file upload properties', () => {
      const fileUpload = types.slice(
        types.indexOf('export type PostFileUpload')
      );
      expect(fileUpload).toContain('image?: File;');
      expect(fileUpload).toContain('attachments?: File[];');
    });

    test('keeps plain string properties of non upload types unchanged', () => {
      const files = types.slice(types.indexOf('export type PostFiles'));
      expect(files).toContain('image?: string;');
    });

    test('builds the auth module type from the used auth types', () => {
      const authModule = moduleType(types, 'AuthModuleType');
      expect(authModule).toContain('loginRequest: LoginRequest');
      expect(authModule).toContain(
        'authenticationResponse: AuthenticationResponse'
      );
      expect(authModule).toContain('logoutResponse: LogoutResponse');
    });

    test('resolves the identity type from the auth me response', () => {
      expect(moduleType(types, 'AuthModuleType')).toContain(
        'identity: Identity'
      );
    });

    test('marks unused module types as never', () => {
      const authModule = moduleType(types, 'AuthModuleType');
      expect(authModule).toContain('changePasswordRequest: never');
      expect(authModule).toContain('exchangeTokenRequest: never');
    });

    test('builds the account and health module types', () => {
      expect(moduleType(types, 'AccountModuleType')).toContain(
        'emailVerificationRequest: AccountEmailVerificationRequest'
      );
      expect(moduleType(types, 'AccountModuleType')).toContain(
        'statusResponse: AccountStatusResponse'
      );
      expect(moduleType(types, 'HealthModuleType')).toContain(
        'checkResponse: HealthCheckResponse'
      );
      expect(moduleType(types, 'HealthModuleType')).toContain(
        'readyResponse: never'
      );
    });

    test('builds the two-factor module type', () => {
      const twoFactor = moduleType(types, 'TwoFactorModuleType');
      expect(twoFactor).toContain(
        'challengeRequest: TwoFactorChallengeRequest'
      );
      expect(twoFactor).toContain(
        'challengeResponse: TwoFactorChallengeResponse'
      );
      expect(twoFactor).toContain('methodsResponse: TwoFactorMethodsResponse');
      expect(twoFactor).toContain('verifyRequest: never');
    });

    test('builds the payments module type of an API with the payments routes', async () => {
      expect(types).not.toContain('PaymentsModuleType');

      const generated = await generateTypes(createPaymentsOpenApiSchema());
      const payments = moduleType(generated, 'PaymentsModuleType');

      expect(payments).toContain('setupRequest: PaymentsSetupRequest');
      expect(payments).toContain('setupResponse: PaymentsSetupResponse');
      expect(payments).toContain(
        'subscriptionResponse: PaymentsSubscriptionResponse'
      );
      expect(payments).toContain('portalRequest: never');
      // The records are the ones of their resources, when the API has their routes
      expect(payments).toContain('subscription: PaymentSubscriptionSingle');
      expect(payments).toContain('payment: Record<string, unknown>');
      expect(payments).toContain('transaction: Record<string, unknown>');
      // The routes of the payments client are typed in the paths too
      expect(generated).toContain('"/api/payment-methods/setup": {');
    });

    test('builds a module type for every resource', () => {
      const post = moduleType(types, 'PostResourceModuleType');
      expect(post).toContain('single: PostSingle');
      expect(post).toContain('queryRequest: PostQueryRequest');
      expect(post).toContain('queryResponse: PostQueryResponse');
      expect(post).toContain('fileUpload: PostFileUpload');
      expect(post).not.toContain('aggregateRequest');

      expect(post).toContain('querySort: PostQuerySort');

      const user = moduleType(types, 'UserResourceModuleType');
      expect(user).toContain('single: UserSingle');
      expect(user).not.toContain('create');
    });

    test('builds no module type for the inline relation data types', async () => {
      const schema: any = createOpenApiSchema();
      schema.components.schemas['def-99'] = {
        title: 'PostRelationCreate',
        type: 'object',
        properties: { title: { type: 'string' } }
      };
      schema.components.schemas['def-4'].properties.related = {
        type: 'array',
        items: { $ref: '#/components/schemas/def-99' }
      };

      const relationTypes = await generateTypes(schema);

      expect(relationTypes).toContain('export type PostRelationCreate = {');
      expect(relationTypes).not.toContain('PostRelationResourceModuleType');
      expect(relationTypes).toContain('PostResourceModuleType');
    });

    test('keeps the schema given by the caller unchanged', async () => {
      const schema = createOpenApiSchema();
      await generateTypes(schema);
      expect(schema).toEqual(createOpenApiSchema());
    });

    test('accepts the schema as a JSON string', async () => {
      const fromString = await generateTypes(
        JSON.stringify(createOpenApiSchema())
      );
      expect(fromString).toBe(commented);
    });

    test('types the files of an upload given in a list alone', async () => {
      const schema: any = createOpenApiSchema();
      schema.components.schemas['def-99'] = {
        title: 'AlbumFileUpload',
        type: 'object',
        properties: {
          images: { type: 'array', items: { type: 'string', format: 'binary' } }
        }
      };

      expect(await generateTypes(schema)).toContain('images?: File[];');
    });

    test('declares a named enum once, with its values', async () => {
      const schema: any = createOpenApiSchema();
      schema.components.schemas['def-98'] = { title: 'Mood', enum: ['happy'] };

      const generated = await generateTypes(schema);

      expect(generated).toContain('export const Mood = {');
      expect(generated).toContain('"def-98": Mood;');
      expect(generated.match(/export type Mood =/g)).toHaveLength(1);
    });

    test('types a document of another API', async () => {
      const generated = await generateTypes({
        openapi: '3.1.0',
        info: { title: 'Pets', version: '1' },
        paths: { '/pets': { get: { operationId: 'listPets' } } },
        webhooks: { adopted: { post: {} } },
        components: {
          schemas: {
            Pet: { type: 'object', properties: { id: { type: 'string' } } },
            Cat: {
              allOf: [{ $ref: '#/components/schemas/Pet' }],
              required: ['id']
            }
          }
        }
      });

      expect(generated).toContain('get: operations["listPets"];');
      expect(generated).toContain('export type webhooks = {');
      expect(generated).toContain(
        'Cat: WithRequired<components["schemas"]["Pet"], "id">;'
      );
      expect(generated).toContain('type WithRequired<T, K extends keyof T>');
      expect(generated).toContain('export type operations = {');
    });

    test('types a document without paths and components', async () => {
      const generated = await generateTypes({
        openapi: '3.0.3',
        info: { title: 'Empty', version: '1' }
      });

      for (const name of ['paths', 'webhooks', 'components', 'operations']) {
        expect(generated).toContain(
          `export type ${name} = Record<string, never>;`
        );
      }
    });

    test('fails on a document of another version', async () => {
      await expect(generateTypes('{ "swagger": "2.0" }')).rejects.toThrow(
        'Unsupported schema version, expected an OpenAPI 3 schema.'
      );
    });

    test('declares the enum objects when generating a declaration file', async () => {
      const declarations = await generateTypes(createOpenApiSchema(), {
        declaration: true
      });

      expect(declarations).toContain('export declare const SortDirection: {');
      expect(declarations).toContain('readonly asc: "asc";');
      expect(declarations).not.toContain('as const');
      expect(declarations).toContain(
        'export type SortDirection = (typeof SortDirection)[keyof typeof SortDirection];'
      );
    });
  });

  describe('realtime module type', () => {
    test('types the realtime client of an API with realtime routes', async () => {
      const generated = await generateTypes(createRealtimeOpenApiSchema());

      expect(generated).toContain('export type RealtimeModuleType = {');
      expect(generated).toContain('record: PostSingle');
    });

    test('adds no realtime type to an API without realtime routes', async () => {
      expect(await generateTypes(createOpenApiSchema())).not.toContain(
        'RealtimeModuleType'
      );
    });
  });
});

function extractType(types: string, name: string): string {
  const start = types.indexOf(`export type ${name} = {`);
  expect(start).toBeGreaterThanOrEqual(0);

  // The body ends on the first line holding nothing but the closing brace
  const end = types.slice(start).search(/\n\s*}/);
  return types.slice(start, start + end);
}

function enumNames(types: string, member: string): string[] {
  const names: string[] = [];
  const pattern = /export const (\w+) = \{([^}]*)} as const;/g;

  let match: RegExpExecArray | null;
  while ((match = pattern.exec(types)) !== null) {
    if (match[2].includes(member)) {
      names.push(match[1]);
    }
  }

  return names;
}

function enumMembers(types: string, name: string): string[] {
  const match = types.match(
    new RegExp(`export const ${name} = \\{([^}]*)} as const;`)
  );
  expect(match).not.toBeNull();
  return match![1]
    .split(',')
    .map((member) => member.trim())
    .filter(Boolean);
}

function moduleType(types: string, name: string): string {
  const match = types.match(new RegExp(`export type ${name} = \\{[^}]*};`));
  expect(match).not.toBeNull();
  return match![0];
}
