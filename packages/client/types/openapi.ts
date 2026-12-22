/** A reference to another part of the document. */
export interface OpenApiReference {
  $ref: string;
  description?: string;
}

/** A part of the document, or a reference to it. */
export type Referenced<T> = T | OpenApiReference;

/** The parts of an OpenAPI object written as documentation. */
export interface OpenApiAnnotations {
  title?: string;
  summary?: string;
  description?: string;
  deprecated?: boolean;
  default?: unknown;
  example?: unknown;
  examples?: unknown;
}

/** A JSON Schema as OpenAPI 3.0 and 3.1 write it, with the keywords deciding the generated type. */
export interface OpenApiSchema extends OpenApiAnnotations {
  type?: string | string[];
  format?: string;
  const?: unknown;
  enum?: unknown[];
  nullable?: boolean;
  readOnly?: boolean;
  properties?: Record<string, OpenApiSchemaNode>;
  required?: string[];
  additionalProperties?: OpenApiSchemaNode;
  patternProperties?: Record<string, OpenApiSchemaNode>;
  items?: OpenApiSchemaNode | OpenApiSchemaNode[];
  prefixItems?: OpenApiSchemaNode[];
  allOf?: OpenApiSchemaNode[];
  anyOf?: OpenApiSchemaNode[];
  oneOf?: OpenApiSchemaNode[];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  pattern?: string;
  'x-enum-varnames'?: string[];
  'x-enumNames'?: string[];
}

/** A schema, a reference to one, or a boolean accepting everything or nothing. */
export type OpenApiSchemaNode = Referenced<OpenApiSchema> | boolean;

export interface OpenApiMediaType {
  schema?: OpenApiSchemaNode;
}

export interface OpenApiHeader extends OpenApiAnnotations {
  required?: boolean;
  schema?: OpenApiSchemaNode;
  content?: Record<string, OpenApiMediaType>;
}

export interface OpenApiParameter extends OpenApiAnnotations {
  name: string;
  in: string;
  required?: boolean;
  schema?: OpenApiSchemaNode;
}

export interface OpenApiRequestBody extends OpenApiAnnotations {
  required?: boolean;
  content?: Record<string, OpenApiMediaType>;
}

export interface OpenApiResponse extends OpenApiAnnotations {
  headers?: Record<string, Referenced<OpenApiHeader>>;
  content?: Record<string, OpenApiMediaType>;
}

export interface OpenApiOperation extends OpenApiAnnotations {
  operationId?: string;
  tags?: string[];
  parameters?: Referenced<OpenApiParameter>[];
  requestBody?: Referenced<OpenApiRequestBody>;
  responses?: Record<string, Referenced<OpenApiResponse>>;
  /** The extensions of an Appweaver API. */
  [extension: `x-${string}`]: any;
}

/** The operations of a path by their method, and the parameters they share. */
export interface OpenApiPathItem {
  parameters?: Referenced<OpenApiParameter>[];
  get?: OpenApiOperation;
  put?: OpenApiOperation;
  post?: OpenApiOperation;
  delete?: OpenApiOperation;
  options?: OpenApiOperation;
  head?: OpenApiOperation;
  patch?: OpenApiOperation;
  trace?: OpenApiOperation;
}

export interface OpenApiComponents {
  schemas?: Record<string, OpenApiSchemaNode>;
  responses?: Record<string, Referenced<OpenApiResponse>>;
  parameters?: Record<string, Referenced<OpenApiParameter>>;
  requestBodies?: Record<string, Referenced<OpenApiRequestBody>>;
  headers?: Record<string, Referenced<OpenApiHeader>>;
  pathItems?: Record<string, Referenced<OpenApiPathItem>>;
  securitySchemes?: Record<string, unknown>;
}

/** An OpenAPI 3.0 or 3.1 document. */
export interface OpenApiDocument {
  openapi: string;
  info: { title: string; version: string; description?: string };
  servers?: { url: string; description?: string }[];
  paths?: Record<string, Referenced<OpenApiPathItem>>;
  webhooks?: Record<string, Referenced<OpenApiPathItem>>;
  components?: OpenApiComponents;
  tags?: unknown[];
  security?: unknown[];
  /** The extensions of an Appweaver API. */
  [extension: `x-${string}`]: any;
}
