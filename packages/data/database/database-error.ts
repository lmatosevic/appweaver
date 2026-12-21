import {
  AppweaverError,
  ConfigurationError,
  DatabaseError,
  ErrorCode,
  ErrorDetails,
  ModuleErrorCode,
  ResourceModel,
  defineErrorTranslator,
  isAppweaverError,
  config
} from '@appweaver/common';
import { injectModel } from '@appweaver/core';
import { unmanagedDatabaseReason } from './database-config';

type DatabaseErrorCode = ModuleErrorCode<'DATABASE'>;

/** The constraint a driver adapter reports as violated. */
type AdapterConstraint =
  | { fields: string[] }
  | { index: string }
  | { foreignKey: Record<string, unknown> };

type PrismaError = Error & {
  code?: string;
  errorCode?: string;
  meta?: {
    modelName?: string;
    target?: string | string[];
    column_name?: string;
    field_name?: string;
    driverAdapterError?: {
      cause?: {
        kind?: string;
        constraint?: AdapterConstraint;
        column?: string;
        originalMessage?: string;
      };
    };
  };
};

/** The error codes of the error kinds a driver adapter reports. */
const ADAPTER_KINDS: Record<string, DatabaseErrorCode> = {
  UniqueConstraintViolation: ErrorCode.DatabaseUniqueViolation,
  ForeignKeyConstraintViolation: ErrorCode.DatabaseForeignKeyViolation,
  NullConstraintViolation: ErrorCode.DatabaseNullViolation,
  LengthMismatch: ErrorCode.DatabaseValueTooLong,
  ValueOutOfRange: ErrorCode.DatabaseValueOutOfRange,
  InvalidInputValue: ErrorCode.DatabaseInvalidValue,
  InconsistentColumnData: ErrorCode.DatabaseInvalidValue,
  TransactionWriteConflict: ErrorCode.DatabaseWriteConflict
};

/** The error codes of the Prisma error codes. */
const PRISMA_CODES: Record<string, DatabaseErrorCode> = {
  P2000: ErrorCode.DatabaseValueTooLong,
  P2002: ErrorCode.DatabaseUniqueViolation,
  P2003: ErrorCode.DatabaseForeignKeyViolation,
  P2006: ErrorCode.DatabaseInvalidValue,
  P2007: ErrorCode.DatabaseInvalidValue,
  P2011: ErrorCode.DatabaseNullViolation,
  P2020: ErrorCode.DatabaseValueOutOfRange,
  P2023: ErrorCode.DatabaseInvalidValue,
  P2025: ErrorCode.DatabaseRecordNotFound,
  P2034: ErrorCode.DatabaseWriteConflict
};

// The values the Prisma client rejects before reaching the database, i.e. a string for an Int field
const INVALID_ARGUMENT =
  /Argument `(\w+)`: Invalid value provided|Invalid value for argument `(\w+)`/;
const OUT_OF_RANGE_FIELD =
  /Unable to fit value \S+ into a 64-bit signed integer for field `(\w+)`/;

// The filter operators an invalid argument may be, which name no field
const PRISMA_OPERATORS = new Set([
  'equals',
  'not',
  'in',
  'notIn',
  'lt',
  'lte',
  'gt',
  'gte',
  'contains',
  'startsWith',
  'endsWith',
  'mode',
  'has',
  'hasSome',
  'hasEvery',
  'isEmpty',
  'some',
  'every',
  'none',
  'is',
  'isNot',
  'AND',
  'OR',
  'NOT',
  'path',
  'string_contains',
  'array_contains'
]);

// The connection errors, a connection pool timeout and too many connections
const UNAVAILABLE_CODES = /^P10\d\d$|^P2024$|^P2037$/;

/**
 * Checks whether an error was raised by the Prisma client.
 */
export function isPrismaError(error: unknown): error is PrismaError {
  return (
    error instanceof Error &&
    (error.name.startsWith('PrismaClient') ||
      /^P\d{4}$/.test(String((error as PrismaError).code)))
  );
}

/**
 * Translates an error of the Prisma client into a {@link DatabaseError}
 * describing what failed, i.e. which fields violate a unique constraint. Any
 * other error, i.e. an {@link AppweaverError} or a bug of the code the
 * operation runs, is returned as it is.
 *
 * @param {unknown} error The error the operation failed with.
 * @param {string} [model] The name of the model the operation ran on, used when
 * the error does not name one.
 * @return {unknown} The translated error keeping the Prisma error as its
 * cause, or the error as it is.
 */
export function toDatabaseError(error: unknown, model?: string): unknown {
  if (isAppweaverError(error) || !isPrismaError(error)) {
    return error;
  }

  const options = { cause: error };
  const prismaCode = error.code ?? error.errorCode;
  const modelName = error.meta?.modelName ?? model;
  const cause = error.meta?.driverAdapterError?.cause;
  const code =
    (cause?.kind ? ADAPTER_KINDS[cause.kind] : undefined) ??
    (prismaCode ? PRISMA_CODES[prismaCode] : undefined) ??
    validationErrorCode(error);

  if (!code) {
    if (prismaCode && UNAVAILABLE_CODES.test(prismaCode)) {
      return new DatabaseError(
        ErrorCode.DatabaseUnavailable,
        'Database is unavailable',
        {},
        options
      );
    }
    return new DatabaseError(
      ErrorCode.DatabaseOperationFailed,
      `${modelName ?? 'Database'} operation failed`,
      { model: modelName, prismaCode },
      options
    );
  }

  const subject = modelName ?? 'Record';

  switch (code) {
    case ErrorCode.DatabaseRecordNotFound:
      return new DatabaseError(
        code,
        `${subject} not found`,
        { model: modelName },
        options
      );
    case ErrorCode.DatabaseWriteConflict:
      return new DatabaseError(
        code,
        `${subject} was changed by a concurrent operation, retry the operation`,
        { model: modelName },
        options
      );
  }

  const constraint = violatedConstraint(cause);
  const fields = violatedFields(error, modelName, constraint, cause?.column);
  const details: ErrorDetails<typeof code> = {
    model: modelName,
    fields,
    ...(constraint && 'index' in constraint
      ? { constraint: constraint.index }
      : {})
  };

  return new DatabaseError(
    code,
    violationMessage(code, subject, fields),
    details,
    options
  );
}

/**
 * Checks whether an error was raised because the user of the connection lacks a privilege, i.e. a PostgreSQL
 * `insufficient_privilege` (`42501`) on a `CREATE` or on a table the user does not own.
 *
 * @param {unknown} error The error an operation failed with.
 * @return {boolean} Whether the database refused the operation for a missing privilege.
 */
export function isPrivilegeError(error: unknown): boolean {
  for (
    let current: any = error, depth = 0;
    current && depth < 5;
    current = current.cause, depth++
  ) {
    // A raw query error of the driver adapter, or the error of the driver itself
    const cause = current.meta?.driverAdapterError?.cause ?? current;
    if (cause.code === '42501') {
      return true;
    }
  }
  return false;
}

/**
 * The error of a part of the database the application finds missing or out of date while it does not manage the
 * database, so it never creates it: the application managing the database sets it up with `weaver migrate`.
 *
 * @param {string} problem - What is wrong, i.e. `The full-text index of Post is not up to date`.
 * @return {ConfigurationError} The `CONFIGURATION_INVALID` error.
 */
export function unmanagedSetupError(problem: string): ConfigurationError {
  return new ConfigurationError(
    ErrorCode.ConfigurationInvalid,
    `${problem}, and the application does not manage its database (${unmanagedDatabaseReason()}): run ` +
      '`weaver migrate` in the application managing it'
  );
}

/**
 * Returns the explanation of a Prisma error, without the invocation and the
 * code frame its message starts with, i.e. "Unique constraint failed on the
 * fields: (`email`)".
 */
export function prismaErrorMessage(error: Error): string {
  const lines = error.message
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  return lines[lines.length - 1] ?? error.name;
}

/** The violations the Prisma client reports before reaching the database. */
function validationErrorCode(
  error: PrismaError
): DatabaseErrorCode | undefined {
  if (error.name !== 'PrismaClientValidationError') {
    return undefined;
  }
  if (/Argument `\w+` is missing/.test(error.message)) {
    return ErrorCode.DatabaseNullViolation;
  }
  // A value of a filter or of written data the field cannot hold
  if (INVALID_ARGUMENT.test(error.message)) {
    return ErrorCode.DatabaseInvalidValue;
  }
  return OUT_OF_RANGE_FIELD.test(error.message)
    ? ErrorCode.DatabaseValueOutOfRange
    : undefined;
}

/** Returns the model fields an error reports as violated, normalized from the
 * columns the database reports. */
function violatedFields(
  error: PrismaError,
  modelName: string | undefined,
  constraint: AdapterConstraint | undefined,
  column: string | undefined
): string[] {
  const model = modelName ? injectModel(modelName, false) : undefined;
  return reportedColumns(error, constraint, column, model).map((name) =>
    modelField(unquote(name), model)
  );
}

/** Returns the columns an error reports as violated, the ones of a named index
 * resolved from the constraints of its model. */
function reportedColumns(
  error: PrismaError,
  constraint: AdapterConstraint | undefined,
  column: string | undefined,
  model: ResourceModel | undefined
): string[] {
  if (constraint && 'fields' in constraint) {
    return constraint.fields;
  }
  if (constraint && 'index' in constraint) {
    return indexColumns(constraint.index, model);
  }
  if (column) {
    return [column];
  }

  const target = error.meta?.target;
  if (Array.isArray(target)) {
    return target;
  }
  if (typeof target === 'string') {
    return indexColumns(target, model);
  }

  const missing = error.message.match(/Argument `(\w+)` is missing/);
  if (missing) {
    return [missing[1]];
  }
  const argument =
    error.message.match(INVALID_ARGUMENT) ??
    error.message.match(OUT_OF_RANGE_FIELD);
  if (argument) {
    const name = argument[1] ?? argument[2];
    return PRISMA_OPERATORS.has(name) ? [] : [name];
  }

  const field = error.meta?.field_name ?? error.meta?.column_name;
  return field ? [field] : [];
}

/**
 * Returns the model field a column holds: the relation of a foreign key
 * column, i.e. `author` for `authorId`, and the column itself otherwise. A
 * column reported with its table, i.e. `Post.title`, is stripped of it.
 */
function modelField(column: string, model: ResourceModel | undefined): string {
  const name = column.slice(column.lastIndexOf('.') + 1);
  const relation = name.endsWith('Id') ? name.slice(0, -2) : undefined;
  return relation && model?.config.relations?.[relation] ? relation : name;
}

/**
 * Returns the constraint a driver adapter reports as violated. The SQL Server adapter reports the table of a unique
 * violation in place of its constraint, which its message names.
 */
function violatedConstraint(
  cause:
    | {
        kind?: string;
        constraint?: AdapterConstraint;
        originalMessage?: string;
      }
    | undefined
): AdapterConstraint | undefined {
  const named =
    cause?.kind === 'UniqueConstraintViolation'
      ? cause.originalMessage?.match(
          /^Violation of (?:UNIQUE KEY|PRIMARY KEY) constraint '([^']+)'|with unique index '([^']+)'/
        )
      : undefined;
  return named ? { index: named[1] ?? named[2] } : cause?.constraint;
}

/**
 * Resolves the columns of a named index from the constraints of its model,
 * following the default Prisma naming of `<Table>_<columns>_key` for a unique
 * constraint and `<Table>_<column>_fkey` for a foreign key.
 */
function indexColumns(
  index: string,
  model: ResourceModel | undefined
): string[] {
  if (!model) {
    return [];
  }

  const table = model.config.tableName ?? model.name;
  const candidates: string[][] = [
    ...(model.config.unique ?? []).map((entry) =>
      (Array.isArray(entry)
        ? entry
        : typeof entry === 'string'
          ? [entry]
          : (entry.fields ?? [])
      ).map(stripOrder)
    ),
    ...Object.entries(model.config.scalars ?? {})
      .filter(([, scalar]) => scalar.unique)
      .map(([name]) => [name]),
    ...Object.keys(model.config.relations ?? {}).map((name) => [`${name}Id`])
  ];

  return (
    candidates.find((columns) =>
      ['key', 'fkey'].some(
        (suffix) => index === `${table}_${columns.join('_')}_${suffix}`
      )
    ) ?? []
  );
}

function violationMessage(
  code: DatabaseErrorCode,
  subject: string,
  fields: string[]
): string {
  const quoted = fields.map((field) => `'${field}'`).join(', ');
  const plural = fields.length > 1;

  switch (code) {
    case ErrorCode.DatabaseUniqueViolation:
      return fields.length > 0
        ? `${subject} with the same ${fields.join(' and ')} already exists`
        : `${subject} violates a unique constraint`;
    case ErrorCode.DatabaseNullViolation:
      return fields.length > 0
        ? `${subject} field${plural ? 's' : ''} ${quoted} ${plural ? 'are' : 'is'} required`
        : `${subject} is missing a required field`;
    case ErrorCode.DatabaseValueTooLong:
      return fields.length > 0
        ? `${subject} field ${quoted} value is too long`
        : `${subject} field value is too long`;
    case ErrorCode.DatabaseValueOutOfRange:
      return fields.length > 0
        ? `${subject} field ${quoted} value is out of range`
        : `${subject} field value is out of range`;
    case ErrorCode.DatabaseForeignKeyViolation:
      return fields.length > 0
        ? `${subject} relation ${quoted} references a missing record, or is still referenced by another record`
        : `${subject} violates a relation constraint`;
    default:
      return fields.length > 0
        ? `${subject} field ${quoted} value is invalid`
        : `${subject} field value is invalid`;
  }
}

function unquote(name: string): string {
  return name.replace(/^[`"[]|[`"\]]$/g, '');
}

function stripOrder(field: string): string {
  return field.replace(/^[-+]/, '');
}

// The Prisma errors reach the API as a DatabaseError naming the violated
// constraint, with the message of Prisma only when the server enables it
defineErrorTranslator({
  name: 'database',
  matches: isPrismaError,
  translate: (error) => toDatabaseError(error) as AppweaverError,
  describe: (error) => prismaErrorMessage(error as Error),
  exposeDescription: () =>
    config.bool('SERVER_ERROR_DATABASE_MESSAGE_ENABLED', false)
});
