import { configOverrides, ErrorCode, ResourceError } from '@appweaver/common';
import {
  isPrismaError,
  isPrivilegeError,
  prismaErrorMessage,
  toDatabaseError,
  unmanagedSetupError
} from '../../database/database-error';
import { createModel } from '../../factory/create-model';
import { resetContext } from '@appweaver/testing';

/** Creates an error shaped like a known request error of the Prisma client. */
const prismaError = (
  code: string,
  meta: Record<string, unknown> = {},
  message = 'Prisma failed'
) =>
  Object.assign(new Error(message), {
    name: 'PrismaClientKnownRequestError',
    code,
    meta
  });

/** The metadata of a driver adapter error of the given kind. */
const adapterMeta = (
  modelName: string,
  kind: string,
  cause: Record<string, unknown> = {}
) => ({ modelName, driverAdapterError: { cause: { kind, ...cause } } });

describe('database-error', () => {
  beforeEach(() => {
    resetContext();
    createModel({
      name: 'Team',
      scalars: { name: { type: 'string' } }
    });
    createModel({
      name: 'Member',
      scalars: {
        email: { type: 'string', unique: true },
        slug: { type: 'string' },
        tenant: { type: 'string' }
      },
      relations: { team: { model: 'Team', type: 'oneToMany', owner: true } },
      unique: [['slug', 'tenant']]
    });
  });

  describe('isPrismaError', () => {
    test('recognizes the errors of the Prisma client', () => {
      expect(isPrismaError(prismaError('P2002'))).toBe(true);
      expect(
        isPrismaError(
          Object.assign(new Error('x'), { name: 'PrismaClientValidationError' })
        )
      ).toBe(true);
    });

    test('rejects other errors', () => {
      expect(isPrismaError(new Error('x'))).toBe(false);
      expect(isPrismaError({ code: 'P2002' })).toBe(false);
    });
  });

  describe('toDatabaseError', () => {
    test('returns an AppweaverError as it is', () => {
      const error = new ResourceError(ErrorCode.ResourceNotFound, 'Missing', {
        model: 'Member'
      });

      expect(toDatabaseError(error, 'Member')).toBe(error);
    });

    test('returns an error not raised by the Prisma client as it is', () => {
      const error = new TypeError('Cannot read properties of undefined');

      expect(toDatabaseError(error, 'Member')).toBe(error);
    });

    test('reports a foreign key column as its relation', () => {
      const error: any = toDatabaseError(
        prismaError(
          'P2003',
          adapterMeta('Member', 'ForeignKeyConstraintViolation', {
            constraint: { fields: ['"teamId"'] }
          })
        )
      );

      expect(error).toMatchObject({ details: { fields: ['team'] } });
    });

    test('strips the table of a reported column', () => {
      const error: any = toDatabaseError(
        prismaError(
          'P2000',
          adapterMeta('Member', 'LengthMismatch', { column: 'Member.slug' })
        )
      );

      expect(error).toMatchObject({ details: { fields: ['slug'] } });
    });

    test('translates a unique violation reported with its fields', () => {
      const error: any = toDatabaseError(
        prismaError(
          'P2002',
          adapterMeta('Member', 'UniqueConstraintViolation', {
            constraint: { fields: ['email'] }
          })
        )
      );

      expect(error).toMatchObject({
        code: ErrorCode.DatabaseUniqueViolation,
        message: 'Member with the same email already exists',
        details: { model: 'Member', fields: ['email'] }
      });
    });

    test('resolves the fields of a unique violation reported by its index', () => {
      const error: any = toDatabaseError(
        prismaError(
          'P2002',
          adapterMeta('Member', 'UniqueConstraintViolation', {
            constraint: { index: 'Member_slug_tenant_key' }
          })
        )
      );

      expect(error).toMatchObject({
        message: 'Member with the same slug and tenant already exists',
        details: {
          fields: ['slug', 'tenant'],
          constraint: 'Member_slug_tenant_key'
        }
      });
    });

    test('reads the unique constraint of SQL Server from its message, its adapter reporting the table', () => {
      const violation = (originalMessage: string) =>
        toDatabaseError(
          prismaError(
            'P2002',
            adapterMeta('Member', 'UniqueConstraintViolation', {
              constraint: { index: 'dbo.Member' },
              originalMessage
            })
          )
        );

      expect(
        violation(
          "Violation of UNIQUE KEY constraint 'Member_slug_tenant_key'. Cannot insert duplicate key in object " +
            "'dbo.Member'. The duplicate key value is (a, b)."
        )
      ).toMatchObject({
        message: 'Member with the same slug and tenant already exists',
        details: {
          fields: ['slug', 'tenant'],
          constraint: 'Member_slug_tenant_key'
        }
      });
      expect(
        violation(
          "Cannot insert duplicate key row in object 'dbo.Member' with unique index 'Member_email_key'. " +
            'The duplicate key value is (a).'
        )
      ).toMatchObject({
        details: { fields: ['email'], constraint: 'Member_email_key' }
      });
    });

    test('resolves the fields of a single field unique index', () => {
      const error: any = toDatabaseError(
        prismaError('P2002', {
          modelName: 'Member',
          target: 'Member_email_key'
        })
      );

      expect(error.details).toMatchObject({ fields: ['email'] });
    });

    test('resolves the relation of a foreign key index', () => {
      const error: any = toDatabaseError(
        prismaError(
          'P2003',
          adapterMeta('Member', 'ForeignKeyConstraintViolation', {
            constraint: { index: 'Member_teamId_fkey' }
          })
        )
      );

      expect(error).toMatchObject({
        code: ErrorCode.DatabaseForeignKeyViolation,
        details: { fields: ['team'] }
      });
    });

    test('leaves the fields of an unknown index empty', () => {
      const error: any = toDatabaseError(
        prismaError(
          'P2002',
          adapterMeta('Member', 'UniqueConstraintViolation', {
            constraint: { index: 'custom_index' }
          })
        )
      );

      expect(error).toMatchObject({
        message: 'Member violates a unique constraint',
        details: { fields: [], constraint: 'custom_index' }
      });
    });

    test('translates the violation of a raw query by its adapter kind', () => {
      const error: any = toDatabaseError(
        prismaError(
          'P2010',
          adapterMeta('Member', 'NullConstraintViolation', {
            constraint: { fields: ['"slug"'] }
          })
        )
      );

      expect(error).toMatchObject({
        code: ErrorCode.DatabaseNullViolation,
        message: "Member field 'slug' is required"
      });
    });

    test('translates a value too long for its column', () => {
      const error: any = toDatabaseError(
        prismaError(
          'P2000',
          adapterMeta('Member', 'LengthMismatch', { column: 'slug' })
        )
      );

      expect(error).toMatchObject({
        code: ErrorCode.DatabaseValueTooLong,
        message: "Member field 'slug' value is too long",
        details: { fields: ['slug'] }
      });
    });

    test('translates a missing argument of the client validation', () => {
      const error: any = toDatabaseError(
        Object.assign(new Error('Argument `slug` is missing.'), {
          name: 'PrismaClientValidationError'
        }),
        'Member'
      );

      expect(error).toMatchObject({
        code: ErrorCode.DatabaseNullViolation,
        details: { model: 'Member', fields: ['slug'] }
      });
    });

    test.each([
      [
        'Argument `email`: Invalid value provided. Expected StringFilter or String, provided Int.',
        ErrorCode.DatabaseInvalidValue,
        ['email']
      ],
      [
        'Invalid value for argument `createdAt`: input contains invalid characters. Expected ISO-8601 DateTime.',
        ErrorCode.DatabaseInvalidValue,
        ['createdAt']
      ],
      [
        'Argument `in`: Invalid value provided. Expected Int or ListIntFieldRefInput, provided (String).',
        ErrorCode.DatabaseInvalidValue,
        []
      ],
      [
        'Unable to fit value 100000000000000000000 into a 64-bit signed integer for field `id`',
        ErrorCode.DatabaseValueOutOfRange,
        ['id']
      ]
    ])(
      'translates a value the client validation rejects: %s',
      (message, code, fields) => {
        const error: any = toDatabaseError(
          Object.assign(new Error(`Invalid invocation\n\n${message}`), {
            name: 'PrismaClientValidationError'
          }),
          'Member'
        );

        expect(error).toMatchObject({
          code,
          details: { model: 'Member', fields }
        });
      }
    );

    test('translates a record that is not found', () => {
      expect(
        toDatabaseError(prismaError('P2025', { modelName: 'Member' }))
      ).toMatchObject({
        code: ErrorCode.DatabaseRecordNotFound,
        message: 'Member not found'
      });
    });

    test('translates a write conflict', () => {
      expect(toDatabaseError(prismaError('P2034'), 'Member')).toMatchObject({
        code: ErrorCode.DatabaseWriteConflict
      });
    });

    test('translates a connection error', () => {
      expect(toDatabaseError(prismaError('P1001'))).toMatchObject({
        code: ErrorCode.DatabaseUnavailable
      });
    });

    test('keeps the Prisma code of an untranslated error', () => {
      const cause = prismaError('P2016', { modelName: 'Member' });

      const error: any = toDatabaseError(cause);

      expect(error).toMatchObject({
        code: ErrorCode.DatabaseOperationFailed,
        details: { model: 'Member', prismaCode: 'P2016' }
      });
      expect(error.cause).toBe(cause);
    });
  });

  describe('prismaErrorMessage', () => {
    test('returns the explanation without the invocation and code frame', () => {
      const error = new Error(
        [
          '',
          'Invalid `prisma.user.create()` invocation in',
          '/app/src/user.ts:4:21',
          '',
          '  3 |',
          '→ 4 |   await db.user.create(',
          '',
          'Unique constraint failed on the fields: (`email`)'
        ].join('\n')
      );

      expect(prismaErrorMessage(error)).toBe(
        'Unique constraint failed on the fields: (`email`)'
      );
    });

    test('falls back to the name of an error without a message', () => {
      const error = Object.assign(new Error(''), {
        name: 'PrismaClientUnknownRequestError'
      });

      expect(prismaErrorMessage(error)).toBe('PrismaClientUnknownRequestError');
    });
  });

  describe('unmanagedSetupError', () => {
    afterEach(() => {
      delete configOverrides.DATABASE_MANAGED;
    });

    test('sends to the application managing the database', () => {
      configOverrides.DATABASE_MANAGED = false;

      expect(
        unmanagedSetupError('The full-text index of Post is not up to date')
      ).toMatchObject({
        code: ErrorCode.ConfigurationInvalid,
        message:
          'The full-text index of Post is not up to date, and the application does not manage its database ' +
          '(database.managed is false): run `weaver migrate` in the application managing it'
      });
    });
  });

  describe('isPrivilegeError', () => {
    const adapterError = (cause: object) =>
      Object.assign(new Error('Raw query failed'), {
        code: 'P2010',
        meta: { driverAdapterError: { cause } }
      });

    test('detects the insufficient privilege of PostgreSQL', () => {
      expect(
        isPrivilegeError(adapterError({ kind: 'postgres', code: '42501' }))
      ).toBe(true);
    });

    test('detects it in the cause of an error', () => {
      const driverError = Object.assign(new Error('Driver failed'), {
        cause: { kind: 'postgres', code: '42501' }
      });

      expect(
        isPrivilegeError(new Error('Setup failed', { cause: driverError }))
      ).toBe(true);
      expect(
        isPrivilegeError(
          Object.assign(new Error('must be owner'), { code: '42501' })
        )
      ).toBe(true);
    });

    test('ignores the other errors', () => {
      expect(
        isPrivilegeError(adapterError({ kind: 'postgres', code: '42P01' }))
      ).toBe(false);
      expect(
        isPrivilegeError(adapterError({ kind: 'DatabaseNotReachable' }))
      ).toBe(false);
      expect(isPrivilegeError(new Error('Connection lost'))).toBe(false);
      expect(isPrivilegeError(undefined)).toBe(false);
    });
  });
});
