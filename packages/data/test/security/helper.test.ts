import { argon2Sync, randomBytes } from 'node:crypto';
import {
  AuthUser,
  configOverrides,
  RESOURCE_AUTH,
  RESOURCE_MODEL_TYPE,
  RESOURCE_SERVICE_TYPE,
  RESOURCE_TYPE,
  RESOURCE_NAME,
  AuthError
} from '@appweaver/common';
import { define } from '@appweaver/core';
import { resetContext } from '@appweaver/testing';
import { createAuthService } from '../../security/create-auth-resources';
import {
  checkApiKeyScope,
  checkPassword,
  hasPermission,
  hasPermissions,
  hashPassword,
  hasRole,
  hasRoles,
  isOAuth2Enabled,
  isTwoFactorEnabled,
  needsRehash,
  resourceAuthModel,
  resourceAuthService,
  scopeAuthUser,
  userPermissions,
  usesConnectedAccounts,
  registerPasswordCheck,
  updatePasswordHash,
  validatePassword,
  validatePasswordComplexity
} from '../../security/helper';

/** Hashes a password into a PHC string with the given Argon2id parameters. */
const argon2Hash = (
  password: string,
  { m, t, p }: { m: number; t: number; p: number }
) => {
  const salt = randomBytes(16);
  const key = argon2Sync('argon2id', {
    message: password,
    nonce: salt,
    memory: m,
    passes: t,
    parallelism: p,
    tagLength: 32
  });
  const encode = (bytes: Buffer) => bytes.toString('base64').replace(/=+$/, '');
  return `$argon2id$v=19$m=${m},t=${t},p=${p}$${encode(salt)}$${encode(key)}`;
};

const authUser = (roles: any[] = []): AuthUser =>
  ({ id: 1, roles }) as AuthUser;

const role = (name: string, permissions: string[] = []) => ({
  name,
  permissions: permissions.map((p) => ({ name: p }))
});

describe('helper', () => {
  beforeEach(() => {
    resetContext();
  });

  afterAll(() => {
    resetContext();
  });

  describe('validatePassword', () => {
    test('runs the registered checks after the complexity', async () => {
      const breached = jest.fn(async (password: string) =>
        password === 'Breached!Pass1' ? 'The password was breached' : undefined
      );
      registerPasswordCheck(breached);

      await expect(validatePassword('Str0ng!Pass')).resolves.toMatchObject({
        valid: true
      });
      await expect(validatePassword('Breached!Pass1')).resolves.toEqual({
        valid: false,
        message: 'The password was breached'
      });
      await expect(validatePassword('weak')).resolves.toMatchObject({
        valid: false
      });
      expect(breached).toHaveBeenCalledTimes(2);
    });
  });

  describe('validatePasswordComplexity', () => {
    test('accepts a password satisfying every rule', () => {
      expect(validatePasswordComplexity('Str0ng!Pass')).toEqual({
        valid: true,
        message: 'OK'
      });
    });

    test('rejects a password shorter than the minimum length', () => {
      const result = validatePasswordComplexity('Ab1!');

      expect(result.valid).toBe(false);
      expect(result.message).toContain('at least 8 characters long');
    });

    test('rejects a password longer than the maximum length', () => {
      const result = validatePasswordComplexity(`Ab1!${'a'.repeat(200)}`);

      expect(result.valid).toBe(false);
      expect(result.message).toContain('must not be longer than');
    });

    test('rejects a password without an uppercase character', () => {
      const result = validatePasswordComplexity('str0ng!pass');

      expect(result.valid).toBe(false);
      expect(result.message).toContain('uppercase');
    });

    test('rejects a password without a lowercase character', () => {
      const result = validatePasswordComplexity('STR0NG!PASS');

      expect(result.valid).toBe(false);
      expect(result.message).toContain('lowercase');
    });

    test('rejects a password without a numeric character', () => {
      const result = validatePasswordComplexity('Strong!Pass');

      expect(result.valid).toBe(false);
      expect(result.message).toContain('numeric');
    });

    test('rejects a password without a special character', () => {
      const result = validatePasswordComplexity('Str0ngPass');

      expect(result.valid).toBe(false);
      expect(result.message).toContain('special');
    });
  });

  describe('hashPassword / checkPassword', () => {
    test('hashes a password into an Argon2id PHC string with its parameters', async () => {
      const hash = await hashPassword('Str0ng!Pass');

      expect(hash).toMatch(
        /^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/
      );
      expect(hash).not.toContain('Str0ng!Pass');
    });

    test('produces a different hash for the same password', async () => {
      const [first, second] = await Promise.all([
        hashPassword('Str0ng!Pass'),
        hashPassword('Str0ng!Pass')
      ]);

      expect(first).not.toBe(second);
    });

    test('verifies a matching password', async () => {
      const hash = await hashPassword('Str0ng!Pass');

      await expect(checkPassword('Str0ng!Pass', hash)).resolves.toBe(true);
    });

    test('rejects a wrong password', async () => {
      const hash = await hashPassword('Str0ng!Pass');

      await expect(checkPassword('wrong', hash)).resolves.toBe(false);
    });

    test('verifies a hash made with other parameters', async () => {
      // A hash keeps verifying after the parameters of new hashes are raised
      const hash = argon2Hash('Str0ng!Pass', { m: 1024, t: 3, p: 2 });

      await expect(checkPassword('Str0ng!Pass', hash)).resolves.toBe(true);
      await expect(checkPassword('wrong', hash)).resolves.toBe(false);
    });

    test('rejects a hash in another format', async () => {
      const salt = randomBytes(16).toString('base64');
      const key = randomBytes(64).toString('base64');

      await expect(
        checkPassword(
          'Str0ng!Pass',
          '$2b$10$oqzdcdLy7UMCSsqwyWv2muoEzKdcqb9g.ra.g/kRus25d8UYxPCQa'
        )
      ).resolves.toBe(false);
      await expect(
        checkPassword('Str0ng!Pass', `$scrypt$ln=15,r=8,p=1$${salt}$${key}`)
      ).resolves.toBe(false);
      await expect(checkPassword('Str0ng!Pass', '')).resolves.toBe(false);
    });

    test('rejects a hash of another Argon2 version', async () => {
      const hash = await hashPassword('Str0ng!Pass');

      await expect(
        checkPassword('Str0ng!Pass', hash.replace('v=19', 'v=16'))
      ).resolves.toBe(false);
    });

    test('rejects a hash with unbounded parameters', async () => {
      const hash = await hashPassword('Str0ng!Pass');

      await expect(
        checkPassword('Str0ng!Pass', hash.replace('m=19456', 'm=4194304'))
      ).resolves.toBe(false);
      await expect(
        checkPassword('Str0ng!Pass', hash.replace('t=2', 't=100'))
      ).resolves.toBe(false);
      await expect(
        checkPassword('Str0ng!Pass', hash.replace('p=1', 'p=64'))
      ).resolves.toBe(false);
    });
  });

  describe('needsRehash', () => {
    test('accepts a hash with the current parameters', async () => {
      const hash = await hashPassword('Str0ng!Pass');

      expect(needsRehash(hash)).toBe(false);
    });

    test('flags a hash with other parameters', () => {
      expect(
        needsRehash(argon2Hash('Str0ng!Pass', { m: 1024, t: 2, p: 1 }))
      ).toBe(true);
      expect(
        needsRehash(argon2Hash('Str0ng!Pass', { m: 19456, t: 3, p: 1 }))
      ).toBe(true);
    });

    test('flags a hash in another format', () => {
      expect(needsRehash('$2b$10$oqzdcdLy7UMCSsqwyWv2muoEzKdcqb9g')).toBe(true);
      expect(needsRehash('')).toBe(true);
    });
  });

  describe('updatePasswordHash', () => {
    test('sets the password hash and removes the plain password', async () => {
      const user: any = { id: 1, password: 'Str0ng!Pass' };

      await updatePasswordHash(user, 'Str0ng!Pass');

      expect(user.password).toBeUndefined();
      expect(user.passwordHash).toBeDefined();
      await expect(
        checkPassword('Str0ng!Pass', user.passwordHash)
      ).resolves.toBe(true);
    });

    test('does not set a logout timestamp by default', async () => {
      const user: any = {};

      await updatePasswordHash(user, 'Str0ng!Pass');

      expect(user.logoutAt).toBeUndefined();
    });

    test('sets the logout timestamp when requested', async () => {
      const user: any = {};

      await updatePasswordHash(user, 'Str0ng!Pass', true);

      expect(user.logoutAt).toBeInstanceOf(Date);
    });

    test('only removes the plain password when no password is given', async () => {
      const user: any = { password: 'ignored', passwordHash: 'existing' };

      await updatePasswordHash(user);

      expect(user.password).toBeUndefined();
      expect(user.passwordHash).toBe('existing');
    });

    test('throws for a password that does not satisfy the complexity rules', async () => {
      await expect(updatePasswordHash({}, 'weak')).rejects.toThrow(AuthError);
      await expect(updatePasswordHash({}, 'weak')).rejects.toThrow(
        'at least 8 characters long'
      );
    });
  });

  describe('isOAuth2Enabled', () => {
    afterEach(() => {
      delete configOverrides.SECURITY_OAUTH2_GITHUB_ENABLED;
    });

    test('reports disabled when no provider is turned on', () => {
      expect(isOAuth2Enabled()).toBe(false);
    });

    test('reports enabled when a provider is turned on', () => {
      configOverrides.SECURITY_OAUTH2_GITHUB_ENABLED = true;

      expect(isOAuth2Enabled()).toBe(true);
    });
  });

  describe('usesConnectedAccounts', () => {
    afterEach(() => {
      delete configOverrides.SECURITY_OAUTH2_GITHUB_ENABLED;
      delete configOverrides.BLOCKCHAIN_AUTH_ENABLED;
    });

    test('reports unused without an OAuth2 provider or the wallet sign-in', () => {
      expect(usesConnectedAccounts()).toBe(false);
    });

    test('reports used with an OAuth2 provider', () => {
      configOverrides.SECURITY_OAUTH2_GITHUB_ENABLED = true;

      expect(usesConnectedAccounts()).toBe(true);
    });

    test('reports used with the wallet sign-in', () => {
      configOverrides.BLOCKCHAIN_AUTH_ENABLED = true;

      expect(usesConnectedAccounts()).toBe(true);
    });
  });

  describe('isTwoFactorEnabled', () => {
    afterEach(() => {
      delete configOverrides.SECURITY_ACCOUNT_TWO_FACTOR_ENABLED;
      delete configOverrides.DATABASE_KEEP_TABLES;
    });

    test('reports disabled by default', () => {
      expect(isTwoFactorEnabled()).toBe(false);
    });

    test('reports enabled when 2FA is turned on', () => {
      configOverrides.SECURITY_ACCOUNT_TWO_FACTOR_ENABLED = true;

      expect(isTwoFactorEnabled()).toBe(true);
    });

    test('reports enabled when the database table is kept', () => {
      configOverrides.SECURITY_ACCOUNT_TWO_FACTOR_ENABLED = false;
      configOverrides.DATABASE_KEEP_TABLES = ['TwoFactorMethod'];

      expect(isTwoFactorEnabled()).toBe(true);
    });
  });

  describe('hasRole', () => {
    test('detects an assigned role', () => {
      expect(hasRole(authUser([role('Admin')]), 'Admin')).toBe(true);
    });

    test('returns false for a missing role', () => {
      expect(hasRole(authUser([role('User')]), 'Admin')).toBe(false);
      expect(hasRole(authUser(), 'Admin')).toBe(false);
    });
  });

  describe('hasRoles', () => {
    const user = authUser([role('User'), role('Editor')]);

    test('returns true when no roles are required', () => {
      expect(hasRoles(user, undefined)).toBe(true);
    });

    test('matches any role with the or operator', () => {
      expect(hasRoles(user, ['Admin', 'Editor'])).toBe(true);
      expect(hasRoles(user, ['Admin'])).toBe(false);
    });

    test('requires every role with the and operator', () => {
      expect(hasRoles(user, ['User', 'Editor'], 'and')).toBe(true);
      expect(hasRoles(user, ['User', 'Admin'], 'and')).toBe(false);
    });

    test('returns false for an empty role list with the or operator', () => {
      expect(hasRoles(user, [])).toBe(false);
      expect(hasRoles(user, [], 'and')).toBe(true);
    });
  });

  describe('hasPermission', () => {
    test('detects a permission granted through a role', () => {
      const user = authUser([role('Editor', ['post:write'])]);

      expect(hasPermission(user, 'post:write')).toBe(true);
      expect(hasPermission(user, 'post:delete')).toBe(false);
    });

    test('collects permissions from every role', () => {
      const user = authUser([
        role('Reader', ['post:read']),
        role('Editor', ['post:write'])
      ]);

      expect(hasPermission(user, 'post:read')).toBe(true);
      expect(hasPermission(user, 'post:write')).toBe(true);
    });
  });

  describe('userPermissions', () => {
    const owner = authUser([
      { id: 1, name: 'Admin', permissions: [{ id: 10, name: 'post:delete' }] },
      {
        id: 2,
        name: 'Editor',
        permissions: [
          { id: 20, name: 'post:read' },
          { id: 10, name: 'post:delete' }
        ]
      }
    ]);

    test('returns the permissions of the roles, each once', () => {
      expect(userPermissions(owner)).toEqual([
        { id: 10, name: 'post:delete' },
        { id: 20, name: 'post:read' }
      ]);
    });

    test('returns the permissions a user is narrowed to', () => {
      const user = { ...owner, permissions: [{ id: 20, name: 'post:read' }] };

      expect(userPermissions(user)).toEqual([{ id: 20, name: 'post:read' }]);
      expect(hasPermission(user, 'post:delete')).toBe(false);
    });
  });

  describe('scopeAuthUser', () => {
    const owner = authUser([
      { id: 1, name: 'Admin', permissions: [{ id: 10, name: 'post:delete' }] },
      {
        id: 2,
        name: 'Editor',
        permissions: [
          { id: 20, name: 'post:read' },
          { id: 21, name: 'post:write' }
        ]
      }
    ]);

    test('keeps the owner for a key without a scope', () => {
      expect(scopeAuthUser(owner, {})).toBe(owner);
      expect(scopeAuthUser(owner, { roles: [], permissions: null })).toBe(
        owner
      );
    });

    test('keeps the roles of the key with their permissions', () => {
      const user = scopeAuthUser(owner, { roles: [{ id: 2 }] });

      expect(hasRole(user, 'Editor')).toBe(true);
      expect(hasRole(user, 'Admin')).toBe(false);
      expect(hasPermission(user, 'post:write')).toBe(true);
      expect(hasPermission(user, 'post:delete')).toBe(false);
    });

    test('keeps the permissions of the key among all the roles, without a role', () => {
      const user = scopeAuthUser(owner, { permissions: [{ id: 10 }] });

      expect(user.roles).toEqual([]);
      expect(hasPermission(user, 'post:delete')).toBe(true);
      expect(hasPermission(user, 'post:read')).toBe(false);
    });

    test('keeps the permissions of the key among the ones of its roles', () => {
      const user = scopeAuthUser(owner, {
        roles: [{ id: 2 }],
        permissions: [{ id: 20 }, { id: 10 }]
      });

      expect(user.permissions).toEqual([{ id: 20, name: 'post:read' }]);
      expect(user.roles).toEqual([
        { id: 2, name: 'Editor', permissions: [{ id: 20, name: 'post:read' }] }
      ]);
    });

    test('drops a role or a permission the owner no longer holds', () => {
      const user = scopeAuthUser(owner, {
        roles: [{ id: 3 }],
        permissions: [{ id: 99 }]
      });

      expect(user.roles).toEqual([]);
      expect(user.permissions).toEqual([]);
    });

    test('leaves the owner unchanged', () => {
      scopeAuthUser(owner, { roles: [{ id: 2 }], permissions: [{ id: 20 }] });

      expect(owner.roles).toHaveLength(2);
      expect(owner.permissions).toBeUndefined();
    });
  });

  describe('checkApiKeyScope', () => {
    const owner = authUser([
      { id: 2, name: 'Editor', permissions: [{ id: 20, name: 'post:read' }] }
    ]);

    test('accepts the roles and the permissions the owner holds', () => {
      expect(() =>
        checkApiKeyScope(owner, { roles: [2], permissions: [{ id: '20' }] })
      ).not.toThrow();
      expect(() => checkApiKeyScope(owner, {})).not.toThrow();
      expect(() =>
        checkApiKeyScope(owner, { roles: null, permissions: 20 })
      ).not.toThrow();
    });

    test('rejects the roles and the permissions the owner does not hold', () => {
      expect(() =>
        checkApiKeyScope(owner, {
          roles: [2, { id: 1 }],
          permissions: [20, 10]
        })
      ).toThrow(
        expect.objectContaining({
          code: 'AUTH_API_KEY_PERMISSION_DENIED',
          details: { roles: ['1'], permissions: ['10'] }
        })
      );
    });
  });

  describe('hasPermissions', () => {
    const user = authUser([role('Editor', ['post:read', 'post:write'])]);

    test('returns true when no permissions are required', () => {
      expect(hasPermissions(user, undefined)).toBe(true);
    });

    test('matches any permission with the or operator', () => {
      expect(hasPermissions(user, ['post:delete', 'post:read'])).toBe(true);
      expect(hasPermissions(user, ['post:delete'])).toBe(false);
    });

    test('requires every permission with the and operator', () => {
      expect(hasPermissions(user, ['post:read', 'post:write'], 'and')).toBe(
        true
      );
      expect(hasPermissions(user, ['post:read', 'post:delete'], 'and')).toBe(
        false
      );
    });
  });

  describe('resourceAuthModel', () => {
    test('returns the model flagged as the auth model', () => {
      const user = {
        name: 'User',
        config: { name: 'User' },
        [RESOURCE_TYPE]: RESOURCE_MODEL_TYPE,
        [RESOURCE_AUTH]: true
      } as any;
      const post = {
        name: 'Post',
        config: { name: 'Post' },
        [RESOURCE_TYPE]: RESOURCE_MODEL_TYPE
      } as any;

      define(post);
      define(user);

      expect(resourceAuthModel()).toBe(user);
    });

    test('returns undefined without an auth model', () => {
      define({
        name: 'Post',
        config: { name: 'Post' },
        [RESOURCE_TYPE]: RESOURCE_MODEL_TYPE
      } as any);

      expect(resourceAuthModel()).toBeUndefined();
    });
  });

  describe('resourceAuthService', () => {
    test('returns the service flagged as the auth service', () => {
      const userService = {
        modelName: 'User',
        [RESOURCE_TYPE]: RESOURCE_SERVICE_TYPE,
        [RESOURCE_AUTH]: true,
        [RESOURCE_NAME]: 'User'
      } as any;

      define(userService, 'User');

      expect(resourceAuthService()).toBe(userService);
    });

    test('returns undefined without an auth service', () => {
      expect(resourceAuthService()).toBeUndefined();
    });

    test('still resolves an auth service that was replaced by its instance', () => {
      const service = createAuthService({ modelName: 'User' });

      // The context swaps the class for its instance on the first injection. Mirrored here without a database, since
      // every later caller has to keep finding it: the auth marker must be reachable from an instance, not just the
      // class.
      const instance = Object.create(service.prototype);
      instance[RESOURCE_TYPE] = RESOURCE_SERVICE_TYPE;
      instance[RESOURCE_NAME] = 'User';

      define(instance, 'User', 'override');

      expect(resourceAuthService()).toBe(instance);
    });
  });
});
