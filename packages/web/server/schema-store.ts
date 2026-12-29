import { errorCodes, FastifyServerOptions } from 'fastify';

type Schema = Record<string, unknown>;

type SchemaBucket = NonNullable<
  NonNullable<FastifyServerOptions['schemaController']>['bucket']
>;

const FLUENT_SCHEMA = Symbol.for('fluent-schema-object');

/**
 * Creates the store of the shared schemas of a server, keeping one copy of a
 * schema for every encapsulated context it is added to. A schema added to a
 * context is also added to each context created inside it by then, and the
 * store of Fastify copies it for each one, so the contexts hold equal but
 * distinct schemas and each compiles a validator of its own. Sharing the copy
 * lets them share one compiler, see `strictValidator`.
 *
 * It otherwise behaves as the store of Fastify: a schema is copied when added,
 * needs an `$id` not taken in its context, and a schema added inside a context
 * is not seen outside of it.
 *
 * The contexts share the stored schemas, so a schema read with `getSchema` or
 * `getSchemas` must never be changed in place: the change would reach every
 * context, though not the validators compiled by then. A variant is made
 * from a copy, added under an `$id` of its own.
 *
 * @return {SchemaBucket} The store factory for the `schemaController.bucket`
 * server option.
 */
export function sharedSchemaStore(): SchemaBucket {
  // The copy of every added schema, by the object it was added as
  const copies = new WeakMap<object, Schema>();

  return ((parentSchemas?: Record<string, Schema>) => {
    const store: Record<string, Schema> = { ...parentSchemas };

    return {
      add(input: Schema): void {
        const source = unwrap(input);
        const id = source.$id;
        if (!id || typeof id !== 'string') {
          throw new errorCodes.FST_ERR_SCH_MISSING_ID();
        }
        if (store[id]) {
          throw new errorCodes.FST_ERR_SCH_ALREADY_PRESENT(id);
        }

        // A schema changed since it was added elsewhere gets a copy of its own
        let copy = copies.get(input);
        if (!copy || !isCopyOf(copy, source)) {
          copy = clone(source) as Schema;
          copies.set(input, copy);
        }
        store[id] = copy;
      },
      getSchema: (id: string): Schema | undefined => store[id],
      getSchemas: (): Record<string, Schema> => ({ ...store })
    };
  }) as unknown as SchemaBucket;
}

function unwrap(input: Schema): Schema {
  const fluent =
    input.isFluentSchema ||
    input.isFluentJSONSchema ||
    (input as Record<symbol, unknown>)[FLUENT_SCHEMA];
  return fluent ? (input.valueOf() as Schema) : input;
}

// Copies the enumerable properties, the inherited ones too, as Fastify does
function clone(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(clone);
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  if (value instanceof Date) {
    return new Date(value);
  }

  const copy: Schema = {};
  for (const key in value) {
    copy[key] = clone((value as Schema)[key]);
  }
  return copy;
}

// Whether copying the value again would give the same copy
function isCopyOf(copy: unknown, value: unknown): boolean {
  if (Array.isArray(value)) {
    return (
      Array.isArray(copy) &&
      copy.length === value.length &&
      value.every((item, index) => isCopyOf(copy[index], item))
    );
  }
  if (!value || typeof value !== 'object') {
    return Object.is(copy, value);
  }
  if (!copy || typeof copy !== 'object' || Array.isArray(copy)) {
    return false;
  }
  if (value instanceof Date) {
    return copy instanceof Date && copy.getTime() === value.getTime();
  }

  let count = 0;
  for (const key in value) {
    count++;
    if (
      !Object.hasOwn(copy, key) ||
      !isCopyOf((copy as Schema)[key], (value as Schema)[key])
    ) {
      return false;
    }
  }
  return !(copy instanceof Date) && Object.keys(copy).length === count;
}
