import { Type } from 'typebox';
import {
  configOverrides,
  ConfigurationError,
  ErrorCode
} from '@appweaver/common';
import {
  formatConfigRows,
  readConfigReport,
  redactRecordSecrets,
  redactUrlPassword
} from '../../config/config-report';

describe('config-report', () => {
  afterEach(() => {
    delete configOverrides.REPORT_PORT;
  });

  describe('readConfigReport', () => {
    test('names each section failing to parse once', () => {
      const failing = (section: string, error: string) => {
        const fail = () => {
          throw new ConfigurationError(
            ErrorCode.ConfigurationInvalid,
            `Invalid config of section "${section}": ${error}`,
            { errors: [error] }
          );
        };
        return {
          get HOST(): unknown {
            return fail();
          },
          get PORT(): unknown {
            return fail();
          }
        };
      };
      const schema = Type.Object({ HOST: Type.String(), PORT: Type.Integer() });

      const { rows, errors } = readConfigReport([
        {
          section: 'database',
          prefix: 'DATABASE_',
          schema,
          values: failing('database', 'DATABASE_PORT: must be integer')
        },
        {
          section: 'other',
          prefix: 'OTHER_',
          schema,
          values: failing('other', 'OTHER_HOST: must be string')
        }
      ]);

      expect(rows).toEqual([]);
      expect(errors).toEqual([
        'Invalid config of section "database": DATABASE_PORT: must be integer',
        'Invalid config of section "other": OTHER_HOST: must be string'
      ]);
    });

    test('reads every key with its source, hiding the secrets', () => {
      configOverrides.REPORT_PORT = 8080;

      const { rows, errors } = readConfigReport([
        {
          section: 'report',
          prefix: 'REPORT_',
          schema: Type.Object({
            PORT: Type.Integer(),
            PASSWORD: Type.String(),
            TOKEN_SALT: Type.String({ secret: true })
          }),
          values: { PORT: 8080, PASSWORD: 'p4ss', TOKEN_SALT: undefined }
        }
      ]);

      expect(errors).toEqual([]);
      expect(rows).toEqual([
        { key: 'REPORT_PASSWORD', value: '********', source: 'default' },
        { key: 'REPORT_PORT', value: 8080, source: 'override' },
        { key: 'REPORT_TOKEN_SALT', value: undefined, source: 'default' }
      ]);
    });

    test('hides the password of a connection URL', () => {
      const { rows } = readConfigReport([
        {
          section: 'store',
          prefix: 'STORE_',
          schema: Type.Object({ URL: Type.String() }),
          values: { URL: 'postgresql://app:s3cret@localhost:5432/shop' }
        }
      ]);

      expect(rows[0].value).toBe(
        'postgresql://app:********@localhost:5432/shop'
      );
    });

    test('collects the error of a section failing to parse', () => {
      const values = {};
      Object.defineProperty(values, 'URL', {
        enumerable: true,
        get: () => {
          throw new ConfigurationError(
            ErrorCode.ConfigurationInvalid,
            'Invalid config of section "broken"'
          );
        }
      });

      const { rows, errors } = readConfigReport([
        {
          section: 'broken',
          prefix: 'BROKEN_',
          schema: Type.Object({ URL: Type.String() }),
          values
        }
      ]);

      expect(rows).toEqual([]);
      expect(errors).toEqual(['Invalid config of section "broken"']);
    });
  });

  describe('formatConfigRows', () => {
    test('aligns the keys and the sources', () => {
      expect(
        formatConfigRows([
          { key: 'A', value: 1, source: 'env' },
          { key: 'LONGER', value: undefined, source: 'default' }
        ])
      ).toEqual(['A       env       1', 'LONGER  default   ']);
    });
  });

  describe('redactUrlPassword', () => {
    test.each([
      [
        'postgresql://app:s3cret@localhost:5432/shop',
        'postgresql://app:********@localhost:5432/shop'
      ],
      [
        'mysql://app:p@ss@db/shop?ssl=true',
        'mysql://app:********@db/shop?ssl=true'
      ],
      [
        'redis://:s3cret@localhost:6379/0',
        'redis://:********@localhost:6379/0'
      ],
      [
        'sqlserver://db:1433;database=shop;user=sa;password=s3cret;encrypt=true',
        'sqlserver://db:1433;database=shop;user=sa;password=********;encrypt=true'
      ],
      [
        'https://api.example.com/v1?api_key=s3cret&model=a',
        'https://api.example.com/v1?api_key=********&model=a'
      ],
      [
        'wss://node.example.com/ws?access_token=s3cret',
        'wss://node.example.com/ws?access_token=********'
      ],
      ['Authorization: Bearer s3cret', 'Authorization: ********'],
      ['x-api-key: s3cret', 'x-api-key: ********']
    ])('hides the password of %s', (url, redacted) => {
      expect(redactUrlPassword(url)).toBe(redacted);
    });

    test.each([
      'redis://localhost:6379/0',
      'mysql://app@db/shop',
      'file:./data/shop.db',
      'http://localhost:3000/a:b@c',
      'https://api.example.com/v1?model=a&key-id=1',
      'X-Frame-Options: DENY'
    ])('keeps %s without a password', (url) => {
      expect(redactUrlPassword(url)).toBe(url);
    });

    test('hides the credentials of every string of an array', () => {
      expect(
        redactUrlPassword([
          'Authorization: Bearer s3cret',
          'X-Title: shop',
          'redis://:s3cret@cache:6379'
        ])
      ).toEqual([
        'Authorization: ********',
        'X-Title: shop',
        'redis://:********@cache:6379'
      ]);
    });

    test('keeps the values that are not strings', () => {
      expect(redactUrlPassword(8080)).toBe(8080);
      expect(redactUrlPassword(undefined)).toBeUndefined();
    });
  });

  describe('redactRecordSecrets', () => {
    const endpoints = Type.Record(
      Type.String(),
      Type.Object({
        baseUrl: Type.Optional(Type.String()),
        apiKey: Type.Optional(Type.String()),
        token: Type.Optional(Type.String({ secret: true })),
        headers: Type.Optional(Type.Array(Type.String()))
      })
    );

    test('hides the secret properties of every entry', () => {
      expect(
        redactRecordSecrets(
          {
            main: {
              baseUrl: 'https://user:pass@example.com/v1',
              apiKey: 'sk-1',
              token: 't',
              headers: ['Authorization: Bearer sk-2', 'X-Title: shop']
            },
            local: { baseUrl: 'http://localhost:11434/v1' },
            broken: null
          },
          endpoints
        )
      ).toEqual({
        main: {
          baseUrl: 'https://user:********@example.com/v1',
          apiKey: '********',
          token: '********',
          headers: ['Authorization: ********', 'X-Title: shop']
        },
        local: { baseUrl: 'http://localhost:11434/v1' },
        broken: null
      });
    });

    test('hides the secrets of a record inside an entry by their names', () => {
      const channels = Type.Record(
        Type.String(),
        Type.Object({
          options: Type.Optional(Type.Record(Type.String(), Type.Unknown()))
        })
      );

      expect(
        redactRecordSecrets(
          {
            inbox: {
              options: {
                apiKey: 'k',
                mailbox: 'INBOX',
                proxy: 'http://user:pass@proxy:8080',
                oauth: { clientSecret: 's', tenant: 't' },
                scopes: ['a']
              }
            }
          },
          channels
        )
      ).toEqual({
        inbox: {
          options: {
            apiKey: '********',
            mailbox: 'INBOX',
            proxy: 'http://user:********@proxy:8080',
            oauth: { clientSecret: '********', tenant: 't' },
            scopes: ['a']
          }
        }
      });
    });

    test('keeps the values of other keys', () => {
      expect(
        redactRecordSecrets(
          { a: 'b' },
          Type.Record(Type.String(), Type.String())
        )
      ).toEqual({ a: 'b' });
      expect(redactRecordSecrets('text', Type.String())).toBe('text');
      expect(redactRecordSecrets(undefined, endpoints)).toBeUndefined();
    });
  });
});
