import {
  OpenApiAnnotations,
  OpenApiDocument,
  OpenApiReference,
  OpenApiSchema,
  OpenApiSchemaNode,
  Referenced
} from '../../types';
import {
  array,
  BOOLEAN,
  intersection,
  literal,
  NEVER,
  NULL,
  NUMBER,
  object,
  record,
  reference,
  STRING,
  text,
  tuple,
  TypeMember,
  TypeNode,
  union,
  UNKNOWN
} from './type-node';
import { TypeRegistry } from './type-registry';

/** The helper marking as required the properties an `allOf` requires of a schema it refers to. */
const REQUIRED_HELPER = 'WithRequired';

/** The path of a component of the document, which the generated types hold under the same path. */
const COMPONENT = /^#\/components\/[^/]+\/[^/]+$/;

/** The keywords of the constraints written as tags of the doc comment of a property. */
const CONSTRAINTS = [
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'pattern',
  'format'
] as const;

/** How the schemas below a part of the document are converted. */
export interface SchemaContext {
  /** The path the enums are named after, or undefined to write them as a union of their values. */
  path?: string;
  /** Whether the binary strings are the files of an upload. */
  upload?: boolean;
  /** Whether an object without properties accepts none, instead of any. */
  closed?: boolean;
}

/** Converts the schemas of a document to types. */
export class SchemaConverter {
  private requiredHelper?: string;
  /** The references being converted in place, to stop at the ones referring to themselves. */
  private readonly inlined = new Set<string>();

  constructor(
    private readonly document: Partial<OpenApiDocument>,
    private readonly registry?: TypeRegistry
  ) {}

  /**
   * Converts a schema.
   *
   * @param {OpenApiSchemaNode | undefined} schema - The schema.
   * @param {SchemaContext} context - How the schema is converted.
   * @return {TypeNode} The type of the values the schema accepts.
   */
  convert(
    schema: OpenApiSchemaNode | undefined,
    context: SchemaContext
  ): TypeNode {
    if (schema === undefined || schema === true) {
      return UNKNOWN;
    }
    if (schema === false) {
      return NEVER;
    }
    if (isReference(schema)) {
      return this.convertReference(schema.$ref, context);
    }
    const type = this.convertSchema(schema, context);
    return schema.nullable === true ? union([type, NULL]) : type;
  }

  /**
   * Resolves a part of the document that may be a reference.
   *
   * @param {Referenced<T>} part - The part, or a reference to it.
   * @return {T} The part.
   * @throws {Error} When the reference is to another file, or to nothing.
   */
  resolve<T extends object>(part: Referenced<T>): T {
    const seen = new Set<string>();
    let resolved = part;
    while (isReference(resolved)) {
      const { $ref } = resolved;
      if (seen.has($ref)) {
        throw new Error(`The reference ${$ref} refers to itself.`);
      }
      seen.add($ref);
      resolved = this.target($ref) as Referenced<T>;
    }
    return resolved;
  }

  /**
   * Converts a part of the document that may be a reference: a component is referred to by its key, anything else is
   * converted in place.
   *
   * @param {Referenced<T>} part - The part, or a reference to it.
   * @param {(part: T) => TypeNode} convert - Converts the part.
   * @return {TypeNode} The type of the part.
   */
  convertPart<T extends object>(
    part: Referenced<T>,
    convert: (part: T) => TypeNode
  ): TypeNode {
    const resolved = this.resolve(part);
    return isComponentReference(part)
      ? componentReference(part.$ref)
      : convert(resolved);
  }

  /** The declaration of the helper of the required properties, undefined when no type uses it. */
  helperDeclaration(): string | undefined {
    return (
      this.requiredHelper &&
      `type ${this.requiredHelper}<T, K extends keyof T> = T & { [P in K]-?: T[P] };`
    );
  }

  private convertSchema(
    schema: OpenApiSchema,
    context: SchemaContext
  ): TypeNode {
    if (schema.const !== undefined) {
      return literal(schema.const);
    }
    if (Array.isArray(schema.enum)) {
      return this.convertEnum(schema, schema.enum, context);
    }

    const alternatives = (['anyOf', 'oneOf'] as const)
      .filter((keyword) => schema[keyword]?.length)
      .map((keyword) =>
        union(
          schema[keyword]!.map((item, index) =>
            this.convert(item, below(context, keyword, String(index)))
          )
        )
      );
    return intersection([
      this.convertOwnType(schema, context),
      ...(schema.allOf ?? []).map((item) =>
        this.convertAllOf(item, schema.required ?? [], context)
      ),
      ...alternatives
    ]);
  }

  private convertEnum(
    schema: OpenApiSchema,
    values: unknown[],
    context: SchemaContext
  ): TypeNode {
    const named =
      this.registry &&
      context.path !== undefined &&
      values.length > 0 &&
      values.every((v) => typeof v === 'string' || typeof v === 'number');
    return named
      ? reference(this.registry.declareEnum(context.path!, schema))
      : union(values.map(literal));
  }

  /** The type of the keywords of the schema itself, its compositions aside. */
  private convertOwnType(
    schema: OpenApiSchema,
    context: SchemaContext
  ): TypeNode {
    if (Array.isArray(schema.type)) {
      return union(
        schema.type.map((type) =>
          this.convertOwnType({ ...schema, type }, context)
        )
      );
    }

    switch (schema.type) {
      case 'string':
        return context.upload && schema.format === 'binary'
          ? text('File')
          : STRING;
      case 'number':
      case 'integer':
        return NUMBER;
      case 'boolean':
        return BOOLEAN;
      case 'null':
        return NULL;
      case 'void':
      case 'undefined':
        return text(schema.type);
      case 'array':
        return this.convertArray(schema, context);
      case 'object':
        return this.convertObject(schema, context);
      default:
        if (schema.items || schema.prefixItems) {
          return this.convertArray(schema, context);
        }
        return schema.properties ||
          schema.additionalProperties ||
          schema.patternProperties
          ? this.convertObject(schema, context)
          : UNKNOWN;
    }
  }

  private convertArray(
    schema: OpenApiSchema,
    context: SchemaContext
  ): TypeNode {
    const items =
      schema.prefixItems ??
      (Array.isArray(schema.items) ? schema.items : undefined);
    return items
      ? tuple(items.map((item) => this.convert(item, context)))
      : array(this.convert(schema.items as OpenApiSchemaNode, context));
  }

  private convertObject(
    schema: OpenApiSchema,
    context: SchemaContext
  ): TypeNode {
    const parts: TypeNode[] = [];

    const properties = Object.entries(schema.properties ?? {});
    if (properties.length) {
      parts.push(
        object(
          properties.map(
            ([name, property]): TypeMember => ({
              name,
              type: this.convert(property, below(context, name)),
              optional: !schema.required?.includes(name),
              readonly: (property as OpenApiSchema).readOnly === true,
              docs: schemaDocs(property)
            })
          )
        )
      );
    }

    const values = [
      ...(schema.additionalProperties ? [schema.additionalProperties] : []),
      ...Object.values(schema.patternProperties ?? {})
    ];
    if (values.length) {
      const type = union(values.map((value) => this.convert(value, context)));
      parts.push(object([{ name: 'key: string', type, index: true }]));
    }

    if (parts.length) {
      return intersection(parts);
    }
    if (schema.allOf?.length || schema.anyOf?.length || schema.oneOf?.length) {
      return UNKNOWN;
    }
    return record(context.closed ? NEVER : UNKNOWN);
  }

  /** The type of a part of an `allOf`, with the properties the schema holding it requires. */
  private convertAllOf(
    part: OpenApiSchemaNode,
    required: string[],
    context: SchemaContext
  ): TypeNode {
    if (typeof part === 'boolean') {
      return this.convert(part, context);
    }
    if (!isReference(part)) {
      return this.convert(
        { ...part, required: [...required, ...(part.required ?? [])] },
        context
      );
    }

    const type = this.convert(part, context);
    const target = this.resolve<OpenApiSchema>(part);
    const missing = required.filter(
      (name) => target.properties?.[name] && !target.required?.includes(name)
    );
    if (!missing.length || !this.registry) {
      return type;
    }
    this.requiredHelper ??= this.registry.claim(REQUIRED_HELPER);
    return reference(this.requiredHelper, type, union(missing.map(literal)));
  }

  /** The type of a reference: the name of its schema, or the schema itself when the generated types do not hold it. */
  private convertReference($ref: string, context: SchemaContext): TypeNode {
    const target = this.target($ref);
    const [, kind, key] = pointer($ref);
    if (COMPONENT.test($ref) && kind === 'schemas') {
      const name = this.registry?.namedTypes.get(key)?.name;
      return name ? reference(name) : componentReference($ref);
    }

    if (this.inlined.has($ref)) {
      return UNKNOWN;
    }
    this.inlined.add($ref);
    const type = this.convert(target as OpenApiSchemaNode, {
      ...context,
      path: context.path && pointer($ref).join('/')
    });
    this.inlined.delete($ref);
    return type;
  }

  /** The part of the document a reference is to. */
  private target($ref: string): unknown {
    if (!$ref.startsWith('#/')) {
      throw new Error(
        `The reference ${$ref} is to another file. Bundle the schema into a single file first.`
      );
    }
    let target: unknown = this.document;
    for (const segment of pointer($ref)) {
      target =
        target && typeof target === 'object'
          ? (target as Record<string, unknown>)[segment]
          : undefined;
    }
    if (target === undefined) {
      throw new Error(`The reference ${$ref} is to nothing in the schema.`);
    }
    return target;
  }
}

/** Whether a part of the document is a reference to another one. */
export function isReference(part: unknown): part is OpenApiReference {
  return typeof (part as OpenApiReference | undefined)?.$ref === 'string';
}

/** Whether a part of the document is a reference to a component of it. */
export function isComponentReference(part: unknown): part is OpenApiReference {
  return isReference(part) && COMPONENT.test(part.$ref);
}

/** The type a reference to a component is read from, i.e. `components["schemas"]["Pet"]`. */
export function componentReference($ref: string): TypeNode {
  const [root, ...segments] = pointer($ref);
  return reference(
    `${root}${segments.map((segment) => `[${JSON.stringify(segment)}]`).join('')}`
  );
}

/**
 * The lines of the doc comment of a schema: its constraints, its title and the tags of its annotations.
 *
 * @param {OpenApiSchemaNode} schema - The schema.
 * @return {string[]} The lines, none for a schema without documentation.
 */
export function schemaDocs(schema: OpenApiSchemaNode): string[] {
  if (typeof schema === 'boolean') {
    return [];
  }
  const { type, nullable, enum: values, ...rest } = schema as OpenApiSchema;
  const lines = CONSTRAINTS.filter((name) => rest[name] !== undefined).map(
    (name) => `@${name} ${rest[name]}`
  );
  lines.push(...annotationDocs(rest));

  if (rest.const !== undefined) {
    lines.push('@constant');
  }
  if (values) {
    const name = Array.isArray(type) ? type.join('|') : (type ?? 'unknown');
    lines.push(`@enum {${name}${nullable ? '|null' : ''}}`);
  }
  return lines;
}

/**
 * The lines of the doc comment of an annotated part of the document, i.e. an operation or a parameter.
 *
 * @param {OpenApiAnnotations} part - The part.
 * @return {string[]} The lines, none for a part without documentation.
 */
export function annotationDocs(part: OpenApiAnnotations): string[] {
  const lines = [part.title, part.summary].filter((line) => !!line) as string[];
  const tag = (name: string, value: unknown) => {
    if (value !== undefined) {
      const content =
        typeof value === 'string' ? value : JSON.stringify(value, null, 2);
      lines.push(`@${name} ${content}`);
    }
  };

  if (part.deprecated) {
    lines.push('@deprecated');
  }
  tag('description', part.description || undefined);
  tag('default', part.default);
  tag('example', part.example);
  if (Array.isArray(part.examples)) {
    part.examples.forEach((example) => tag('example', example));
  }
  return lines;
}

/** The segments of the path of a reference. */
function pointer($ref: string): string[] {
  return $ref
    .slice(2)
    .split('/')
    .map((segment) =>
      decodeURIComponent(segment).replace(/~1/g, '/').replace(/~0/g, '~')
    );
}

/** The context of a schema below another one. */
function below(context: SchemaContext, ...segments: string[]): SchemaContext {
  return context.path === undefined
    ? context
    : { ...context, path: [context.path, ...segments].join('/') };
}
