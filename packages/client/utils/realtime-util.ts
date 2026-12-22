import { REALTIME_FIELD } from '../constants';
import { OpenApiDocument, OpenApiSchemaNode } from '../types';

/** The `x-appweaver-realtime` extension of an OpenAPI document of an Appweaver API with `@appweaver/realtime`. */
export type RealtimeSpec = {
  routePrefix: string;
  transports: string[];
  anonymous: boolean;
  channels: {
    name: string;
    payload?: OpenApiSchemaNode;
    params?: OpenApiSchemaNode;
  }[];
  resources: {
    model: string;
    channel: string;
    actions: (string | { action: string })[];
  }[];
  actions: {
    name: string;
    payload?: OpenApiSchemaNode;
    response?: OpenApiSchemaNode;
    stream?: RealtimeStream;
    input?: RealtimeStream;
  }[];
  streams?: (RealtimeStream & { name: string; params?: OpenApiSchemaNode })[];
};

/** The chunks of a stream of the extension. */
export type RealtimeStream = {
  codec: string;
  mimeType?: string;
  chunk?: OpenApiSchemaNode;
};

/**
 * Reads the `x-appweaver-realtime` extension of an OpenAPI document.
 *
 * @param {OpenApiDocument} schema - The OpenAPI document.
 * @return {RealtimeSpec | undefined} The extension, or `undefined` for an API without realtime routes.
 */
export function realtimeSpec(
  schema: OpenApiDocument
): RealtimeSpec | undefined {
  const spec: RealtimeSpec | undefined = schema[REALTIME_FIELD];
  return spec?.routePrefix ? spec : undefined;
}
