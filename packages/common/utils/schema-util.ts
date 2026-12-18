import {
  Static,
  TEvaluate,
  TIntersect,
  TObject,
  TObjectOptions,
  TSchema,
  TStringOptions,
  Type
} from 'typebox';
import { Value } from 'typebox/value';
import { isPlainObject } from './type-util';

/**
 * A schema read as the JSON Schema it is: TypeBox types declare none of the keywords of a schema (`$id`, `type`,
 * `properties`, ...) or of the options the framework adds (`hidden`, `nullable`, ...), so a schema is read through this
 * type.
 */
export type SchemaNode = TSchema & Record<string, any>;

/**
 * Reads a schema as the JSON Schema it is (see `SchemaNode`).
 *
 * @param schema - The schema to read.
 * @return The same schema, typed with its keywords.
 */
export const schemaNode = (schema: TSchema): SchemaNode => schema as SchemaNode;

/**
 * Creates an object type of the properties of every object, a property of several objects being the intersection of its
 * types. Only the given options are kept, never those of the objects (`$id`, `additionalProperties`).
 *
 * @param objects - The object types to compose.
 * @param options - The options of the composed object.
 * @return The composed object type.
 */
export const Composite = <const Objects extends TObject[]>(
  objects: [...Objects],
  options: TObjectOptions = {}
): TEvaluate<TIntersect<Objects>> => {
  const evaluated = Type.Evaluate(Type.Intersect(objects)) as TSchema;
  const properties = Type.IsObject(evaluated) ? evaluated.properties : {};
  return Type.Object(properties, options) as unknown as TEvaluate<
    TIntersect<Objects>
  >;
};

/**
 * Defines a string-based enumerated type derived from the values of an object.
 *
 * @template T - An object whose values represent the valid string enumeration options.
 *
 * @param {T} value - An object containing the valid values for the enumeration. The values of this object must be
 * strings, as they will form the enumeration.
 * @param {TStringOptions} [options={}] - Optional configuration options that can be passed to customize the resulting
 * string enumeration.
 *
 * @return A type-safe string enumeration constructed from the values of the provided object.
 */
export const StringEnum = <T extends object>(
  value: T,
  options: TStringOptions = {}
) => {
  return Type.Unsafe<T[keyof T]>({
    type: 'string',
    enum: Object.values(value),
    ...options
  });
};

/**
 * A function that returns a type definition representing a string formatted as a date-time.
 *
 * This function uses the `Type.Unsafe` method to define a custom type for a date string.
 * The resulting type expects a `string` with the format `date-time`, as per ISO 8601 standard.
 *
 * The type includes metadata such as example value and an optional set of additional properties
 * passed through the `options` parameter.
 *
 * @param {object} [options={}] - Optional configuration object to extend the base type definition.
 *                                It accepts all properties that can be used with `Type.Unsafe`.
 * @return A type definition for a string formatted as a `date-time`.
 */
export const StringDate = (options: TStringOptions = {}) =>
  Type.Unsafe<Date>({
    type: 'string',
    format: 'date-time',
    example: '2026-03-24T16:35:09.521Z',
    ...options
  });

/**
 * Creates a generic JSON type schema with optional customization.
 *
 * This utility generates a type schema that matches any JSON-valid structure.
 * It merges a base schema with additional options if provided, allowing
 * for more flexible and tailored type definitions.
 *
 * @param {object} [options={}] - An optional object containing additional configuration
 * for the type schema. These options are passed to `Type.Unsafe`.
 * @return A schema representing a type that matches any valid JSON structure,
 * extended with the specified customizations.
 */
export const AnyJson = (options: Record<string, unknown> = {}) =>
  Type.Any({
    example: {},
    ...options
  });

/**
 * A utility function that makes a given schema nullable by allowing it to accept `null` values.
 *
 * The function produces a schema that includes either the provided schema type or `null`.
 * It ensures compatibility with various schema constructs by safely handling unions,
 * references, and other cases where the schema might already include or allow nullable behavior.
 * The `hidden` option of a wrapped schema is kept on the nullable one, so the field stays hidden. A nullable enum
 * lists `null` among its values, without which a validator rejects it.
 *
 * @template T - The base schema type that the function should make nullable.
 * @param {T} schema - The schema to be extended with nullability support.
 * @return Returns an optional schema that accepts both the original type and the `null` type.
 */
export const Nullable = <T extends TSchema>(schema: T) => {
  const values: unknown = schemaNode(schema).enum;

  return Type.Optional(
    Type.Unsafe<Static<T> | null>({
      ...(Type.IsUnion(schema) || Type.IsAny(schema) || Type.IsRef(schema)
        ? Type.Union(
            [schema, Type.Null()],
            schemaNode(schema).hidden ? { hidden: true } : {}
          )
        : {
            ...schema,
            nullable: true,
            // An enum takes only its values, so `null` is one of them
            ...(Array.isArray(values) && !values.includes(null)
              ? { enum: [...values, null] }
              : {})
          })
    })
  );
};

/**
 * A utility function that builds a TypeScript Enum schema using specified string values,
 * adhering to the `TypeBox` library's schema definition requirements.
 *
 * @template T - A type constraint extending from `TSchema`, representing the schema type.
 * @param {string[]} [values] - An optional array of strings to define the enum values.
 *                               Each string in the array becomes both the key and value
 *                               in the resulting enum definition.
 * @return A schema object representing the constructed enum definition.
 */
export const EnumType = <T extends TSchema>(values?: string[]) =>
  Type.Enum(Object.fromEntries(values?.map((k) => [k, k]) ?? []));

/**
 * Constructs a new type that wraps a given schema, making it optionally null.
 *
 * This utility takes a schema and returns a new schema that is the union of the original schema
 * and a null type, allowing the resulting type to accept `null` as a valid value. Furthermore,
 * the resulting type is marked as optional, meaning it can be omitted from objects where it's used.
 *
 * @template T The base schema type to which `null` and optionality are added.
 * @param {T} schema The schema to extend with `null` and optionality.
 * @return A new schema type combining the provided schema, nullability, and optionality.
 */
export const NullType = <T extends TSchema>(schema: T) =>
  Type.Optional(Type.Union([schema, Type.Null()]));

/**
 * Converts a value to the types of its schema like `Value.Convert` of TypeBox (`'5'` to `5`, `'true'` to `true`), but
 * keeps every `null` and empty string, which TypeBox turns into `'null'`, `0` or `false`, for the check of the schema
 * to accept or reject: a `null` sent for a string never becomes the string `'null'`.
 *
 * @param {TSchema} schema - The schema of the value.
 * @param {unknown} value - The value to convert, left unchanged.
 * @return {unknown} The converted value.
 */
export function convertValue(schema: TSchema, value: unknown): unknown {
  return keepUnconverted(value, Value.Convert(schema, Value.Clone(value)));
}

/** Puts the `null` and empty string values of the original value back into its conversion. */
function keepUnconverted(original: unknown, converted: unknown): unknown {
  if (original === null || original === '') {
    return original;
  }
  if (
    Array.isArray(original) &&
    Array.isArray(converted) &&
    original.length === converted.length
  ) {
    return converted.map((item, index) =>
      keepUnconverted(original[index], item)
    );
  }
  if (isPlainObject(original) && isPlainObject(converted)) {
    const result = { ...(converted as Record<string, unknown>) };
    for (const [key, item] of Object.entries(
      original as Record<string, unknown>
    )) {
      result[key] = keepUnconverted(item, result[key]);
    }
    return result;
  }
  return converted;
}
