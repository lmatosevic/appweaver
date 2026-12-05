import { Database, ErrorCode, makeHash, AuthError } from '@appweaver/common';
import { define } from '@appweaver/core';
import { DatabaseSecurityStore } from '../../../security/store/database-security-store';
import { resetContext } from '@appweaver/testing';
import { createDatabaseStub, DatabaseStub } from '@appweaver/testing';

describe('database-security-store', () => {
  let db: DatabaseStub;
  let store: DatabaseSecurityStore;

  beforeEach(() => {
    resetContext();
    db = createDatabaseStub(['OneTimeToken']);
    define(db.database, Database as any);
    store = new DatabaseSecurityStore();
  });

  afterAll(() => {
    resetContext();
  });

  describe('generateOneTimeToken', () => {
    test('returns a token and stores only its hash', async () => {
      const token = await store.generateOneTimeToken(
        'verifyEmail',
        { id: 1 },
        1000
      );

      expect(token).toMatch(/^[\da-f]{64}$/);

      const stored = db.lastQuery('create').args.data;
      expect(stored.tokenHash).toBe(makeHash(token));
      expect(stored.tokenHash).not.toBe(token);
    });

    test('stores the purpose and the payload', async () => {
      await store.generateOneTimeToken('verifyEmail', { userId: 7 }, 1000);

      expect(db.lastQuery('create').args.data).toMatchObject({
        purpose: 'verifyEmail',
        data: { userId: 7 }
      });
    });

    test('sets the expiration from the given ttl', async () => {
      const before = Date.now();

      await store.generateOneTimeToken('verifyEmail', {}, 60_000);

      const expiresAt = db.lastQuery('create').args.data.expiresAt as Date;
      expect(expiresAt.getTime()).toBeGreaterThanOrEqual(before + 60_000);
      expect(expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 60_000);
    });

    test('stores the token alone, the expired ones left to the maintenance job', async () => {
      await store.generateOneTimeToken('verifyEmail', {}, 1000);

      expect(db.queries.map((query) => query.method)).toEqual(['create']);
    });

    test('generates a different token on every call', async () => {
      const first = await store.generateOneTimeToken('verifyEmail', {}, 1000);
      const second = await store.generateOneTimeToken('verifyEmail', {}, 1000);

      expect(first).not.toBe(second);
    });
  });

  describe('deleteExpiredTokens', () => {
    test('deletes the tokens expired before a time, in batches', async () => {
      let calls = 0;
      db.setResult('OneTimeToken', 'findMany', () =>
        calls++ === 0 ? [{ id: 1 }, { id: 2 }] : [{ id: 3 }]
      );
      db.setResult('OneTimeToken', 'deleteMany', (args: any) => ({
        count: args.where.id.in.length
      }));
      const now = new Date('2026-12-01T00:00:00.000Z');

      await expect(store.deleteExpiredTokens(now, 2)).resolves.toBe(3);
      expect(db.lastQuery('findMany').args).toEqual({
        where: { expiresAt: { lt: now } },
        select: { id: true },
        take: 2
      });
    });

    test('deletes nothing without an expired token', async () => {
      db.setResult('OneTimeToken', 'findMany', []);

      await expect(store.deleteExpiredTokens()).resolves.toBe(0);
      expect(db.queries.map((query) => query.method)).toEqual(['findMany']);
    });
  });

  describe('useOneTimeToken', () => {
    const validToken = {
      id: 10,
      purpose: 'verifyEmail',
      data: { userId: 7 },
      expiresAt: new Date(Date.now() + 60_000)
    };

    beforeEach(() => {
      db.setResult('OneTimeToken', 'findUnique', validToken);
      db.setResult('OneTimeToken', 'deleteMany', { count: 1 });
    });

    test('returns the stored payload and consumes the token', async () => {
      await expect(
        store.useOneTimeToken('token', 'verifyEmail')
      ).resolves.toEqual({ userId: 7 });

      expect(db.lastQuery('deleteMany').args.where).toEqual({ id: 10 });
    });

    test('looks the token up by its hash', async () => {
      await store.useOneTimeToken('token', 'verifyEmail');

      expect(db.lastQuery('findUnique').args.where).toEqual({
        tokenHash: makeHash('token')
      });
    });

    test('rejects an unknown token', async () => {
      db.setResult('OneTimeToken', 'findUnique', null);

      await expect(
        store.useOneTimeToken('token', 'verifyEmail')
      ).rejects.toThrow('Invalid or expired token provided');
    });

    test('rejects a token issued for another purpose and keeps it', async () => {
      await expect(
        store.useOneTimeToken('token', 'passwordReset')
      ).rejects.toThrow('Invalid or expired token provided');

      expect(db.queries.some((query) => query.method === 'deleteMany')).toBe(
        false
      );
    });

    test('rejects an expired token', async () => {
      db.setResult('OneTimeToken', 'findUnique', {
        ...validToken,
        expiresAt: new Date(Date.now() - 1000)
      });

      await expect(
        store.useOneTimeToken('token', 'verifyEmail')
      ).rejects.toBeInstanceOf(AuthError);
    });

    test('rejects a token whose content fails validation', async () => {
      await expect(
        store.useOneTimeToken('token', 'verifyEmail', () => ({
          valid: false,
          message: 'Token content mismatch'
        }))
      ).rejects.toThrow('Token content mismatch');
    });

    test('keeps a token that fails validation for another attempt', async () => {
      await expect(
        store.useOneTimeToken('token', 'verifyEmail', () => ({
          valid: false,
          message: 'Token content mismatch'
        }))
      ).rejects.toThrow();

      expect(db.queries.some((query) => query.method === 'deleteMany')).toBe(
        false
      );
    });

    test('replaces the data of a token failing validation over the state it read', async () => {
      db.setResult('OneTimeToken', 'updateMany', { count: 1 });

      await expect(
        store.useOneTimeToken('token', 'verifyEmail', () => ({
          valid: false,
          message: 'Invalid code',
          data: { userId: 7, attempts: 1 }
        }))
      ).rejects.toThrow('Invalid code');

      expect(db.lastQuery('updateMany').args).toEqual({
        where: { id: 10, expiresAt: validToken.expiresAt },
        data: {
          data: { userId: 7, attempts: 1 },
          expiresAt: new Date(validToken.expiresAt.getTime() - 1)
        }
      });
    });

    test('counts a failure again over the state a concurrent use wrote', async () => {
      const counted = { ...validToken, data: { userId: 7, attempts: 1 } };
      db.setResult(
        'OneTimeToken',
        'findUnique',
        jest
          .fn()
          .mockResolvedValueOnce(validToken)
          .mockResolvedValueOnce(counted)
      );
      db.setResult(
        'OneTimeToken',
        'updateMany',
        jest
          .fn()
          .mockResolvedValueOnce({ count: 0 })
          .mockResolvedValueOnce({ count: 1 })
      );
      const seen: number[] = [];

      await expect(
        store.useOneTimeToken('token', 'verifyEmail', (data: any) => {
          seen.push(data.attempts ?? 0);
          return {
            valid: false,
            message: 'Invalid code',
            data: { ...data, attempts: (data.attempts ?? 0) + 1 }
          };
        })
      ).rejects.toThrow('Invalid code');

      expect(seen).toEqual([0, 1]);
      expect(db.lastQuery('updateMany').args.data.data).toEqual({
        userId: 7,
        attempts: 2
      });
    });

    test('counts every wrong code however many concurrent uses wrote first', async () => {
      const states = Array.from({ length: 9 }, (_, attempts) => ({
        ...validToken,
        data: { userId: 7, attempts }
      }));
      const findUnique = jest.fn();
      const updateMany = jest.fn();
      for (const state of states) {
        findUnique.mockResolvedValueOnce(state);
        updateMany.mockResolvedValueOnce({ count: 0 });
      }
      findUnique.mockResolvedValueOnce({
        ...validToken,
        data: { userId: 7, attempts: 9 }
      });
      updateMany.mockResolvedValueOnce({ count: 1 });
      db.setResult('OneTimeToken', 'findUnique', findUnique);
      db.setResult('OneTimeToken', 'updateMany', updateMany);

      await expect(
        store.useOneTimeToken('token', 'verifyEmail', (data: any) => ({
          valid: false,
          message: 'Invalid code',
          data: { ...data, attempts: data.attempts + 1 }
        }))
      ).rejects.toThrow('Invalid code');

      expect(updateMany).toHaveBeenCalledTimes(10);
      expect(db.lastQuery('updateMany').args.data.data).toEqual({
        userId: 7,
        attempts: 10
      });
    });

    test('revokes a token failing validation', async () => {
      const error = new Error('Too many attempts');

      await expect(
        store.useOneTimeToken('token', 'verifyEmail', () => ({
          valid: false,
          message: 'Invalid code',
          revoke: true,
          error
        }))
      ).rejects.toBe(error);

      expect(db.lastQuery('deleteMany').args.where).toEqual({ id: 10 });
    });

    test('consumes a token that passes validation', async () => {
      await expect(
        store.useOneTimeToken('token', 'verifyEmail', () => ({
          valid: true,
          message: 'OK'
        }))
      ).resolves.toEqual({ userId: 7 });

      expect(db.lastQuery('deleteMany')).toBeDefined();
    });

    test('rejects a token already consumed by a concurrent use', async () => {
      db.setResult('OneTimeToken', 'deleteMany', { count: 0 });

      await expect(
        store.useOneTimeToken('token', 'verifyEmail')
      ).rejects.toMatchObject({
        code: ErrorCode.AuthInvalidToken,
        message: 'Invalid or expired token provided'
      });
    });
  });
});
