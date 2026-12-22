import {
  ACCOUNT_MODULE_TYPE,
  ACCOUNT_TYPES,
  AUTH_MODULE_TYPE,
  AUTH_TYPES,
  CONFIG_FIELD,
  HEALTH_MODULE_TYPE,
  HEALTH_TYPES,
  PAYMENTS_MODULE_TYPE,
  PAYMENTS_RECORD_TYPES,
  PAYMENTS_TYPES,
  REALTIME_MODULE_TYPE,
  RESOURCE_MODULE_TYPE,
  RESOURCE_TYPES,
  TWO_FACTOR_MODULE_TYPE,
  TWO_FACTOR_TYPES
} from '../../constants';
import { OpenApiDocument, RoutePathConfig } from '../../types';
import { RealtimeSpec, realtimeSpec, RealtimeStream } from '../../utils';
import { SchemaConverter } from './schema-converter';
import {
  inline,
  literal,
  NEVER,
  object,
  printType,
  record,
  reference,
  STRING,
  text,
  TypeMember,
  TypeNode,
  union,
  UNKNOWN
} from './type-node';
import { TypeRegistry } from './type-registry';

/**
 * Declares the types the module clients infer theirs from, i.e. `AuthClient<AuthModuleType>` or
 * `ResourceClient<UserResourceModuleType>`: the type of every request and response of a module, `never` for the ones
 * the API does not have.
 *
 * @param {OpenApiDocument} document - The document.
 * @param {TypeRegistry} registry - The names of the generated types.
 * @return {string[]} The declarations.
 */
export function moduleTypes(
  document: OpenApiDocument,
  registry: TypeRegistry
): string[] {
  const usedTypes = (types: readonly string[], prefix: string): TypeMember[] =>
    types.map((type) => {
      const name = `${prefix}${capitalize(type)}`;
      return {
        name: type,
        type: registry.hasType(name) ? reference(name) : NEVER
      };
    });

  const identity = identityType(document, registry);
  const auth = usedTypes(
    AUTH_TYPES.filter((type) => type !== 'identity'),
    ''
  );
  const declarations = [
    declare(AUTH_MODULE_TYPE, [
      ...auth,
      { name: 'identity', type: identity ? reference(identity) : NEVER }
    ]),
    declare(ACCOUNT_MODULE_TYPE, usedTypes(ACCOUNT_TYPES, 'Account')),
    declare(TWO_FACTOR_MODULE_TYPE, usedTypes(TWO_FACTOR_TYPES, 'TwoFactor')),
    declare(HEALTH_MODULE_TYPE, usedTypes(HEALTH_TYPES, 'Health'))
  ];

  const payments = usedTypes(PAYMENTS_TYPES, 'Payments');
  if (payments.some(({ type }) => type !== NEVER)) {
    const records = Object.entries(PAYMENTS_RECORD_TYPES).map(
      ([name, resource]) => ({ name, type: recordType(resource, registry) })
    );
    declarations.push(declare(PAYMENTS_MODULE_TYPE, [...payments, ...records]));
  }

  for (const [name, members] of resourceTypes(document, registry)) {
    declarations.push(declare(`${name}${RESOURCE_MODULE_TYPE}`, members));
  }

  const realtime = realtimeSpec(document);
  if (realtime) {
    declarations.push(realtimeModuleType(realtime, registry));
  }
  return declarations;
}

/**
 * Declares the type of the `RealtimeClient` of the generated client: the payloads and parameters of the channels, the
 * actions and records of the resource events, the payloads, results and chunks of the actions, and the chunks and
 * parameters of the streams.
 *
 * @param {RealtimeSpec} spec - The realtime extension of the document.
 * @param {TypeRegistry} registry - The names of the generated types, holding the read type of a model.
 * @return {string} The declaration.
 */
export function realtimeModuleType(
  spec: RealtimeSpec,
  registry: TypeRegistry
): string {
  const schemas = new SchemaConverter({});
  const convert = (schema: RealtimeStream['chunk']) =>
    schemas.convert(schema, { closed: true });
  const params = (schema: RealtimeStream['chunk']): TypeMember => ({
    name: 'params',
    type: schema ? convert(schema) : text('undefined')
  });
  // The chunks of a stream: a string, the bytes of a `binary` stream, or the value of a `json` one
  const chunk = (name: string, stream: RealtimeStream): TypeMember => ({
    name,
    type:
      stream.codec === 'binary'
        ? text('Uint8Array')
        : stream.codec === 'json'
          ? convert(stream.chunk)
          : STRING
  });
  const group = <T>(
    name: string,
    parts: T[] | undefined,
    key: (part: T) => string,
    members: (part: T) => TypeMember[]
  ): TypeMember => ({
    name,
    type: object(
      (parts ?? []).map((part) => ({
        name: key(part),
        type: object(members(part))
      }))
    )
  });

  return declare(REALTIME_MODULE_TYPE, [
    group(
      'channels',
      spec.channels,
      ({ name }) => name,
      (channel) => [
        { name: 'payload', type: convert(channel.payload) },
        params(channel.params)
      ]
    ),
    group(
      'resources',
      spec.resources,
      ({ model }) => model,
      ({ model, actions }) => [
        {
          name: 'actions',
          type: union(
            actions.map((action) =>
              literal(typeof action === 'string' ? action : action.action)
            )
          )
        },
        { name: 'record', type: recordType(model, registry) }
      ]
    ),
    group(
      'actions',
      spec.actions,
      ({ name }) => name,
      (action) => [
        { name: 'payload', type: convert(action.payload) },
        { name: 'response', type: convert(action.response) },
        ...(action.stream ? [chunk('chunk', action.stream)] : []),
        ...(action.input ? [chunk('input', action.input)] : [])
      ]
    ),
    group(
      'streams',
      spec.streams,
      ({ name }) => name,
      (stream) => [chunk('chunk', stream), params(stream.params)]
    )
  ]);
}

/** The types of every resource by their kind. A kind a resource lacks is left out, and so are its operations. */
function resourceTypes(
  document: OpenApiDocument,
  registry: TypeRegistry
): Map<string, TypeMember[]> {
  const config: Partial<RoutePathConfig> | undefined = document[CONFIG_FIELD];
  const names = config?.resourcePaths?.map(({ name }) => name);
  const resources = new Map<string, TypeMember[]>();

  for (const kind of RESOURCE_TYPES) {
    const suffix = capitalize(kind);
    for (const type of new Set(registry.namedTypes.values())) {
      const resource = type.name.slice(0, -suffix.length);
      // A type named after the suffixes of another resource (i.e. `PostRelationCreate`) is not of a resource of its own
      if (
        resource &&
        type.name.endsWith(suffix) &&
        (!names || names.includes(resource))
      ) {
        const members = resources.get(resource) ?? [];
        members.push({ name: kind, type: reference(type.name) });
        resources.set(resource, members);
      }
    }
  }
  return resources;
}

/** The type of a record of a resource, or of any record without the routes reading it. */
function recordType(resource: string, registry: TypeRegistry): TypeNode {
  const name = `${resource}Single`;
  return registry.hasType(name) ? reference(name) : record(UNKNOWN);
}

/** The name of the type of the identity the `me` route of the auth module responds with. */
function identityType(
  document: OpenApiDocument,
  registry: TypeRegistry
): string | undefined {
  const config: Partial<RoutePathConfig> | undefined = document[CONFIG_FIELD];
  const path: any =
    document.paths?.[`${config?.routePrefixes?.auth ?? '/auth'}/me`];
  const $ref: string | undefined =
    path?.get?.responses?.['200']?.content?.['application/json']?.schema?.$ref;
  return $ref && registry.namedTypes.get($ref.split('/').pop()!)?.name;
}

function declare(name: string, members: TypeMember[]): string {
  return `export type ${name} = ${printType(inline(object(members)), { comments: false })};`;
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
