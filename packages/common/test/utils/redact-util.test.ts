import { runInNewContext } from 'node:vm';

import {
  containsSecrets,
  isSecretName,
  REDACTED,
  redactSecrets,
  SECRET_NAMES
} from '../../utils/redact-util';

describe('redact-util', () => {
  describe('isSecretName', () => {
    test.each([
      'password',
      'passwordHash',
      'newPassword',
      'clientSecret',
      'accessToken',
      'refresh_token',
      'apiKey',
      'x-api-key',
      'DB_PASSWORD',
      'PRIVATE_KEY',
      'GOOGLE_CREDENTIALS',
      'passwd',
      'DB_PASSWD',
      'passphrase',
      'pass',
      'SMTP_PASS',
      'passwords',
      'authorization',
      'Authorization',
      'proxy-authorization',
      'cookie',
      'cookies',
      'set-cookie',
      'Set-Cookie',
      'secretKey',
      'STRIPE_SECRET_KEY',
      'secretAccessKey',
      'privateKey',
      'signingKey',
      'encryptionKey',
      'credential',
      'secrets',
      'sessionId',
      'session_id',
      'apiKeys',
      'accessTokens',
      'refreshTokens',
      'idTokens'
    ])('treats %s as a secret', (name) => {
      expect(isSecretName(name)).toBe(true);
    });

    test.each([
      'email',
      'title',
      'maxTokens',
      'tokenId',
      'keyHash',
      'tokens',
      'tokenCount',
      'tokenUsage',
      'inputTokens',
      'outputTokens',
      'totalTokens',
      'cachedInputTokens',
      'passwordUpdatedAt',
      'passwordMinLength',
      'keyword',
      'monkey',
      'bypass',
      'compass',
      'passed',
      'cookieName',
      'isAuthorization',
      'authorizationUrl',
      'checkoutSessionId',
      'sessionTimeout',
      'apiKeyId',
      'publicKey',
      'PWD'
    ])('treats %s as no secret', (name) => {
      expect(isSecretName(name)).toBe(false);
    });

    test('treats the extra names as secrets, in any case', () => {
      expect(isSecretName('Code', ['code'])).toBe(true);
      expect(isSecretName('postalCode', ['code'])).toBe(false);
    });

    test('covers every name the logger redacts', () => {
      expect(SECRET_NAMES.every((name) => isSecretName(name))).toBe(true);
    });
  });

  describe('containsSecrets', () => {
    test('finds a secret key with a value at any depth of the objects and arrays', () => {
      expect(containsSecrets({ a: { b: [{ c: { apiKey: 'k' } }] } })).toBe(
        true
      );
      expect(containsSecrets([{ Authorization: 'Bearer x' }])).toBe(true);
      expect(containsSecrets({ code: '1' }, ['code'])).toBe(true);
    });

    test('ignores the empty secrets, the class instances and the values', () => {
      class Credentials {
        password = 'secret';
      }
      expect(containsSecrets({ password: null, token: undefined })).toBe(false);
      expect(containsSecrets({ login: new Credentials() })).toBe(false);
      expect(containsSecrets({ err: new Error('boom') })).toBe(false);
      expect(containsSecrets({ usage: { inputTokens: 3 } })).toBe(false);
      expect(containsSecrets('password')).toBe(false);
      expect(containsSecrets(null)).toBe(false);
    });

    test('stops at a circular reference', () => {
      const value: Record<string, unknown> = { name: 'a' };
      value.self = value;
      value.list = [value];

      expect(containsSecrets(value)).toBe(false);
    });

    test('counts a value of more than a thousand objects as holding a secret', () => {
      const rows = (count: number) =>
        Array.from({ length: count }, (_, id) => ({ id }));

      expect(containsSecrets(rows(998))).toBe(false);
      expect(containsSecrets(rows(1000))).toBe(true);
    });

    test('tells what redactSecrets redacts', () => {
      const values = [
        { user: { name: 'Ann', secret: 's' } },
        { user: { name: 'Ann' } },
        { list: [[{ refreshToken: 'r' }]] }
      ];
      for (const value of values) {
        expect(containsSecrets(value)).toBe(
          JSON.stringify(redactSecrets(value)) !== JSON.stringify(value)
        );
      }
    });
  });

  describe('redactSecrets', () => {
    test('replaces the values of the secret keys, nested ones too', () => {
      const redacted = redactSecrets({
        email: 'user@test.com',
        password: 'Secret1!',
        nested: { token: 'abc', items: [{ apiKey: 'key', name: 'one' }] }
      });

      expect(redacted).toEqual({
        email: 'user@test.com',
        password: REDACTED,
        nested: { token: REDACTED, items: [{ apiKey: REDACTED, name: 'one' }] }
      });
    });

    test('redacts the extra keys', () => {
      expect(redactSecrets({ code: '123456' }, ['code'])).toEqual({
        code: REDACTED
      });
    });

    test('keeps the empty secrets and the values that are not plain objects', () => {
      const date = new Date();

      expect(redactSecrets({ password: null, date })).toEqual({
        password: null,
        date
      });
      expect(redactSecrets('password')).toBe('password');
      expect(redactSecrets(null)).toBeNull();
    });

    test('redacts the objects without the prototype of Object', () => {
      // How fast-querystring, the query parser of Fastify, builds a query
      const Query = function () {} as unknown as new () => Record<
        string,
        unknown
      >;
      Query.prototype = Object.create(null);
      const query = new Query();
      query.token = 'abc';
      query.page = '2';
      const record = Object.create(null);
      record.code = 'oauth-code';
      record.secret = 'Secret1!';
      const realm = runInNewContext(
        '({ apiKey: "key", nested: { password: "pw" } })'
      );

      expect(redactSecrets({ query, record, realm }, ['code'])).toEqual({
        query: { token: REDACTED, page: '2' },
        record: { code: REDACTED, secret: REDACTED },
        realm: { apiKey: REDACTED, nested: { password: REDACTED } }
      });
    });

    test('keeps the class instances as they are', () => {
      class Credentials {
        password = 'Secret1!';
      }
      const credentials = new Credentials();
      const buffer = Buffer.from('token');
      const map = new Map([['token', 'abc']]);

      const redacted = redactSecrets({ login: credentials, buffer, map });

      expect(redacted.login).toBe(credentials);
      expect(redacted.buffer).toBe(buffer);
      expect(redacted.map).toBe(map);
    });

    test('leaves the original value unchanged', () => {
      const value = { password: 'Secret1!' };

      redactSecrets(value);

      expect(value.password).toBe('Secret1!');
    });

    test('copies a value shared by many keys once', () => {
      let value: Record<string, unknown> = { password: 'Secret1!' };
      // 2^30 paths lead to the leaf, through 30 shared objects
      for (let i = 0; i < 30; i++) {
        value = { left: value, right: value };
      }

      const redacted = redactSecrets(value) as Record<string, any>;

      expect(redacted.left).toBe(redacted.right);
      let leaf = redacted;
      for (let i = 0; i < 30; i++) {
        leaf = leaf.right;
      }
      expect(leaf).toEqual({ password: REDACTED });
    });

    test('replaces a reference to an ancestor', () => {
      const value: Record<string, unknown> = { token: 'abc', name: 'root' };
      value.self = value;
      value.child = { parent: value, password: 'Secret1!' };

      expect(redactSecrets(value)).toEqual({
        token: REDACTED,
        name: 'root',
        self: '[Circular]',
        child: { parent: '[Circular]', password: REDACTED }
      });
    });

    test('stops at a deep nesting', () => {
      let value: Record<string, unknown> = { password: 'deep' };
      for (let i = 0; i < 40; i++) {
        value = { child: value };
      }

      expect(() => redactSecrets(value)).not.toThrow();
    });
  });
});
