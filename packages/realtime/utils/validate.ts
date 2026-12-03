import { Static, TSchema } from 'typebox';
import { Compile, Validator } from 'typebox/compile';
import {
  ErrorCode,
  RealtimeError,
  registerSchemaFormats
} from '@appweaver/common';

const compiled = new WeakMap<TSchema, Validator>();

/**
 * Checks a value against a schema, compiled once per schema, with the string formats of `registerSchemaFormats`.
 *
 * @param {TSchema} schema - The schema.
 * @param {unknown} value - The value to check.
 * @return {Object} The value, typed by the schema.
 * @throws {RealtimeError} `REALTIME_PAYLOAD_INVALID` with the errors of the value.
 */
export function validatePayload<T extends TSchema>(
  schema: T,
  value: unknown
): Static<T> {
  let check = compiled.get(schema);
  if (!check) {
    registerSchemaFormats();
    check = Compile<TSchema, Validator>(schema);
    compiled.set(schema, check);
  }

  if (!check.Check(value)) {
    const errors = [...check.Errors(value)].map((e) => ({
      path: e.instancePath || '/',
      message: e.message
    }));
    throw new RealtimeError(
      ErrorCode.RealtimePayloadInvalid,
      'Invalid realtime payload',
      { errors }
    );
  }

  return value as Static<T>;
}
