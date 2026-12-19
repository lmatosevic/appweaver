import { OpenAPI3 } from 'openapi-typescript';
import { REALTIME_FIELD, REALTIME_MODULE_TYPE } from '../constants';

/** A JSON Schema of the `x-appweaver-realtime` extension, as TypeBox writes it. */
type JsonSchema = Record<string, any> | boolean | undefined;

/** The `x-appweaver-realtime` extension of an OpenAPI document of an Appweaver API with `@appweaver/realtime`. */
export type RealtimeSpec = {
  routePrefix: string;
  transports: string[];
  anonymous: boolean;
  channels: { name: string; payload: JsonSchema; params?: JsonSchema }[];
  resources: {
    model: string;
    channel: string;
    actions: (string | { action: string })[];
  }[];
  actions: {
    name: string;
    payload: JsonSchema;
    response?: JsonSchema;
    stream?: SpecStream;
    input?: SpecStream;
  }[];
  streams?: (SpecStream & { name: string; params?: JsonSchema })[];
};

/** The chunks of a stream of the extension. */
type SpecStream = { codec: string; mimeType?: string; chunk?: JsonSchema };

/**
 * Reads the `x-appweaver-realtime` extension of an OpenAPI document.
 *
 * @param {OpenAPI3} schema - The OpenAPI document.
 * @return {RealtimeSpec | undefined} The extension, or `undefined` for an API without realtime routes.
 */
export function realtimeSpec(schema: OpenAPI3): RealtimeSpec | undefined {
  const spec = (schema as unknown as Record<string, unknown>)[
    REALTIME_FIELD
  ] as RealtimeSpec | undefined;
  return spec?.routePrefix ? spec : undefined;
}

/**
 * Builds the `RealtimeModuleType` typing the `RealtimeClient` of the generated client: the payloads and parameters
 * of the channels, the actions and records of the resource events, the payloads, results and chunks of the actions,
 * and the chunks and parameters of the streams.
 *
 * @param {RealtimeSpec} spec - The extension of the OpenAPI document.
 * @param {string} typeContent - The generated types, naming the read type of a model (`<Model>Single`).
 * @return {string} The declaration of the type.
 */
export function realtimeModuleType(
  spec: RealtimeSpec,
  typeContent: string
): string {
  const channels = (spec.channels ?? []).map(
    (channel) =>
      `${propertyKey(channel.name)}: { payload: ${schemaToType(channel.payload)}; params: ${
        channel.params ? schemaToType(channel.params) : 'undefined'
      } }`
  );
  const resources = (spec.resources ?? []).map((resource) => {
    const single = `${resource.model}Single`;
    const record = new RegExp(`export type ${single}\\b`).test(typeContent)
      ? single
      : 'Record<string, unknown>';
    const actions =
      resource.actions
        .map((a) => JSON.stringify(typeof a === 'string' ? a : a.action))
        .join(' | ') || 'never';
    return `${propertyKey(resource.model)}: { actions: ${actions}; record: ${record} }`;
  });
  const actions = (spec.actions ?? []).map(
    (action) =>
      `${propertyKey(action.name)}: { payload: ${schemaToType(action.payload)}; response: ${
        action.response ? schemaToType(action.response) : 'unknown'
      }${action.stream ? `; chunk: ${chunkType(action.stream)}` : ''}${
        action.input ? `; input: ${chunkType(action.input)}` : ''
      } }`
  );
  const streams = (spec.streams ?? []).map(
    (stream) =>
      `${propertyKey(stream.name)}: { chunk: ${chunkType(stream)}; params: ${
        stream.params ? schemaToType(stream.params) : 'undefined'
      } }`
  );

  return `export type ${REALTIME_MODULE_TYPE} = { channels: { ${channels.join('; ')} }; resources: { ${resources.join(
    '; '
  )} }; actions: { ${actions.join('; ')} }; streams: { ${streams.join('; ')} } };`;
}

/** The type of the chunks of a stream: a string, the bytes of a `binary` stream, or the value of a `json` one. */
function chunkType(stream: SpecStream): string {
  switch (stream.codec) {
    case 'binary':
      return 'Uint8Array';
    case 'json':
      return schemaToType(stream.chunk);
    default:
      return 'string';
  }
}

/**
 * Converts a JSON Schema of the extension to a TypeScript type.
 *
 * @param {JsonSchema} schema - The schema.
 * @return {string} The type.
 */
export function schemaToType(schema: JsonSchema): string {
  if (schema === undefined || schema === true) {
    return 'unknown';
  }
  if (schema === false) {
    return 'never';
  }

  let type: string;

  if ('const' in schema) {
    type = JSON.stringify(schema.const);
  } else if (Array.isArray(schema.enum)) {
    // A nullable enum lists `null` among its values, written once below
    type = schema.enum
      .filter((v: unknown) => v !== null || schema.nullable !== true)
      .map((v: unknown) => JSON.stringify(v))
      .join(' | ');
  } else if (Array.isArray(schema.anyOf) || Array.isArray(schema.oneOf)) {
    type = (schema.anyOf ?? schema.oneOf).map(wrapped).join(' | ');
  } else if (Array.isArray(schema.allOf)) {
    type = schema.allOf.map(wrapped).join(' & ');
  } else if (Array.isArray(schema.type)) {
    type = schema.type
      .map((t: string) => wrapped({ ...schema, type: t }))
      .join(' | ');
  } else {
    type = typeOf(schema);
  }

  return schema.nullable === true ? `${wrapped(type)} | null` : type;
}

function typeOf(schema: Record<string, any>): string {
  switch (schema.type) {
    case 'string':
      return 'string';
    case 'integer':
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'null':
      return 'null';
    case 'array':
      return `${wrapped(schema.items)}[]`;
    case 'object':
      return objectType(schema);
    case 'void':
      return 'void';
    case 'undefined':
      return 'undefined';
    default:
      return schema.properties ? objectType(schema) : 'unknown';
  }
}

function objectType(schema: Record<string, any>): string {
  const required = new Set<string>(schema.required ?? []);
  const properties = Object.entries<JsonSchema>(schema.properties ?? {}).map(
    ([key, property]) =>
      `${propertyKey(key)}${required.has(key) ? '' : '?'}: ${schemaToType(property)}`
  );

  const additional = schema.additionalProperties;
  if (additional && additional !== false) {
    properties.push(`[key: string]: ${schemaToType(additional)}`);
  }

  return properties.length > 0
    ? `{ ${properties.join('; ')} }`
    : 'Record<string, never>';
}

/** A type as an operand of a union, an intersection or an array. */
function wrapped(schema: JsonSchema | string): string {
  const type = typeof schema === 'string' ? schema : schemaToType(schema);
  return /[|&]/.test(type) && !/^\{.*\}$/.test(type) ? `(${type})` : type;
}

function propertyKey(key: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(key) ? key : JSON.stringify(key);
}
