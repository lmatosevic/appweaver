import { argon2Sync, createHash, randomBytes } from 'node:crypto';
import { TrustedDeviceService } from '../../security/two-factor/trusted-device-service';
import {
  AUTH_IDENTIFIER_CHANGE,
  OneTimeTokenPurpose,
  AuthError,
  AuthScope,
  AuthSource,
  AuthUser,
  CONFIG,
  ErrorCode,
  Events,
  Memory,
  RESOURCE_AUTH,
  RESOURCE_MODEL_TYPE,
  RESOURCE_NAME,
  RESOURCE_SERVICE_TYPE,
  RESOURCE_TYPE,
  ResourceError,
  SecurityStore,
  SessionStore
} from '@appweaver/common';
import { jwtConfig, securityConfig } from '../../security/security-config';
import { configOverrides } from '@appweaver/common';
import { context } from '@appweaver/core/internal';
import {
  define,
  inject,
  injectAll,
  CacheService,
  RequestScope,
  runInRequestScope
} from '@appweaver/core';
import {
  AuthIdentifierChangeListener,
  FileService,
  checkPassword,
  hashPassword,
  arePoliciesSkipped
} from '@appweaver/data';
import { AuthService } from '../../security/auth-service';
import { OAuth2Service } from '../../security/oauth2/oauth2-service';
import { resetContext, runTestsAsAnonymous } from '@appweaver/testing';
import { prismaError } from '@appweaver/testing';
import { InMemory, MemorySessionStore } from '@appweaver/core/drivers';

// The policies apply to the calls of a request, not to the application's own calls
runTestsAsAnonymous();

describe('auth-service', () => {
  let authUserService: any;
  let securityStore: any;
  let connectedAccountService: any;
  let cacheService: any;
  let fileService: any;
  let signedTokens: any[];
  let eventListeners: Record<string, (data: any) => Promise<void>>;
  let service: AuthService;

  /** An Argon2id hash with a lower memory cost than the current one. */
  const outdatedHash = (password: string) => {
    const salt = randomBytes(16);
    const key = argon2Sync('argon2id', {
      message: password,
      nonce: salt,
      memory: 1024,
      passes: 2,
      parallelism: 1,
      tagLength: 32
    });
    const encode = (bytes: Buffer) =>
      bytes.toString('base64').replace(/=+$/, '');
    return `$argon2id$v=19$m=1024,t=2,p=1$${encode(salt)}$${encode(key)}`;
  };

  /** Registers the TwoFactorMethod service with the given methods of every user, before the service is created. */
  const useTwoFactorMethods = (methods: object[]) => {
    const methodService = {
      modelName: 'TwoFactorMethod',
      client: { findMany: jest.fn().mockResolvedValue(methods) }
    };
    context.resource.services.set('TwoFactorMethod', methodService as any);
    service = new AuthService();
    return methodService;
  };

  const user = (overrides: Partial<AuthUser> = {}): AuthUser => ({
    id: 1,
    email: 'user@test.com',
    enabled: true,
    roles: [],
    ...overrides
  });

  beforeEach(() => {
    resetContext();
    configOverrides.SECURITY_ACCOUNT_TWO_FACTOR_ENABLED = true;

    authUserService = {
      modelName: 'User',
      client: { name: 'User' },
      find: jest.fn(),
      single: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
      update: jest
        .fn()
        .mockImplementation(async (id, data) => ({ id, ...data })),
      [RESOURCE_TYPE]: RESOURCE_SERVICE_TYPE,
      [RESOURCE_AUTH]: true,
      [RESOURCE_NAME]: 'User',
      [CONFIG]: {}
    };
    define(authUserService, 'User');

    context.resource.models.set('User', {
      name: 'User',
      [RESOURCE_TYPE]: RESOURCE_MODEL_TYPE,
      [RESOURCE_AUTH]: true
    } as any);

    connectedAccountService = {
      modelName: 'ConnectedAccount',
      single: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 1 }),
      update: jest.fn().mockResolvedValue({ id: 1 })
    };
    context.resource.services.set('ConnectedAccount', connectedAccountService);

    securityStore = {
      useOneTimeToken: jest.fn(),
      createOneTimeToken: jest.fn()
    };
    define(securityStore, SecurityStore as any);

    cacheService = {
      // Suffixed like the real key, so a key built by hand does not match it
      buildCacheKey: jest
        .fn()
        .mockImplementation((data: any) => `${data.baseKey}:inv`),
      getCachedValue: jest.fn().mockResolvedValue(null),
      addToCache: jest.fn().mockResolvedValue(true),
      removeCachedValue: jest.fn().mockResolvedValue(true)
    };
    define(cacheService, CacheService);

    eventListeners = {};
    define(
      {
        onResourceEvent: jest.fn((model, event, listener) => {
          eventListeners[`${model}.${event}`] = listener;
          return `${model}.${event}`;
        })
      },
      Events as any
    );

    fileService = {
      saveBuffer: jest.fn().mockResolvedValue({ id: 1 })
    };
    define(fileService, FileService);

    // exchangeToken delegates the OAuth2 account linking to it
    define(new OAuth2Service(), OAuth2Service);
    define(new TrustedDeviceService(), TrustedDeviceService);

    signedTokens = [];
    define(
      {
        instance: {
          jwt: {
            sign: (payload: any, options: any) => {
              signedTokens.push({ payload, options });
              return `token-${signedTokens.length}`;
            }
          }
        }
      },
      'HttpServer',
      'override'
    );

    service = new AuthService();
  });

  afterEach(() => {
    delete configOverrides.SECURITY_ACCOUNT_TWO_FACTOR_FORCED;
    delete configOverrides.SECURITY_ACCOUNT_TWO_FACTOR_ENABLED;
    delete configOverrides.SECURITY_JWT_REFRESH_ENABLED;
  });

  afterAll(() => {
    resetContext();
  });

  describe('findById', () => {
    test('returns the cached user without querying the service', async () => {
      cacheService.getCachedValue.mockResolvedValue(user());

      await expect(service.findById(1)).resolves.toMatchObject({ id: 1 });
      expect(authUserService.find).not.toHaveBeenCalled();
    });

    test('loads and caches the user on a cache miss', async () => {
      authUserService.find.mockResolvedValue(user());

      await expect(service.findById(1)).resolves.toMatchObject({ id: 1 });

      expect(authUserService.find).toHaveBeenCalledWith(1);
      expect(cacheService.addToCache).toHaveBeenCalledWith(
        'auth:1:inv',
        expect.objectContaining({ id: 1 }),
        securityConfig.CACHE_TTL
      );
    });

    test('adds the confirmed 2FA methods of the user by their priority', async () => {
      authUserService.find.mockResolvedValue(user());
      const methodService = useTwoFactorMethods([
        { type: 'Sms', priority: 2, confirmedAt: new Date() },
        { type: 'Totp', priority: 3, confirmedAt: null },
        { type: 'Email', priority: 1, confirmedAt: new Date() }
      ]);

      await expect(service.findById(1)).resolves.toMatchObject({
        twoFactorMethods: ['Email', 'Sms']
      });
      expect(methodService.client.findMany).toHaveBeenCalledWith({
        where: { userId: 1 }
      });
      expect(cacheService.addToCache).toHaveBeenCalledWith(
        'auth:1:inv',
        expect.objectContaining({ twoFactorMethods: ['Email', 'Sms'] }),
        securityConfig.CACHE_TTL
      );
    });

    test('adds the 2FA methods without the cache', async () => {
      configOverrides.CACHE_ENABLED = false;
      authUserService.find.mockResolvedValue(user());
      useTwoFactorMethods([
        { type: 'Sms', priority: 0, confirmedAt: new Date() }
      ]);

      try {
        await expect(service.findById(1)).resolves.toMatchObject({
          twoFactorMethods: ['Sms']
        });
      } finally {
        delete configOverrides.CACHE_ENABLED;
      }
    });

    test('reads the user every time without a cache provider', async () => {
      context.definitions.splice(
        context.definitions.findIndex(({ name }) => name === CacheService.name),
        1
      );
      service = new AuthService();
      authUserService.find.mockResolvedValue(user());
      authUserService.single.mockResolvedValue(user());

      await service.findById(1);
      await expect(service.findById(1)).resolves.toMatchObject({ id: 1 });
      expect(authUserService.find).toHaveBeenCalledTimes(2);
      await expect(
        service.findByUsername('user@test.com')
      ).resolves.toMatchObject({ id: 1 });
      await expect(service.evictCachedUsers(user())).resolves.toBeUndefined();
    });

    test('returns no user without querying the 2FA methods', async () => {
      authUserService.find.mockResolvedValue(null);
      const methodService = useTwoFactorMethods([]);

      await expect(service.findById(1)).resolves.toBeNull();
      expect(methodService.client.findMany).not.toHaveBeenCalled();
    });

    test('returns no user for an id that does not exist, i.e. the subject of a token of a deleted user', async () => {
      authUserService.find.mockRejectedValue(
        new ResourceError(ErrorCode.ResourceNotFound, 'User not found', {
          model: 'User',
          id: 1
        })
      );

      await expect(service.findById(1)).resolves.toBeNull();
    });

    test('wraps a lookup failure into a server error', async () => {
      authUserService.find.mockRejectedValue(prismaError('P2010', 'db down'));

      await expect(service.findById(1)).rejects.toMatchObject({
        code: ErrorCode.DatabaseOperationFailed,
        message: expect.stringContaining('operation failed')
      });
    });
  });

  describe('findByUsername', () => {
    test('queries the user by email', async () => {
      authUserService.single.mockResolvedValue(user());

      await expect(
        service.findByUsername('user@test.com')
      ).resolves.toMatchObject({ id: 1 });
      expect(authUserService.single).toHaveBeenCalledWith({
        email: 'user@test.com'
      });
    });

    test('returns null when no user matches', async () => {
      await expect(
        service.findByUsername('missing@test.com')
      ).resolves.toBeNull();
    });

    test('does not cache a missing user', async () => {
      await service.findByUsername('missing@test.com');

      expect(cacheService.addToCache).not.toHaveBeenCalled();
    });

    test('returns the cached user', async () => {
      cacheService.getCachedValue.mockResolvedValue(user());

      await expect(
        service.findByUsername('user@test.com')
      ).resolves.toMatchObject({ id: 1 });
      expect(authUserService.single).not.toHaveBeenCalled();
    });
  });

  describe('authenticate', () => {
    test('returns the user for valid credentials', async () => {
      const passwordHash = await hashPassword('Str0ng!Pass');
      authUserService.single.mockResolvedValue(user({ passwordHash }));

      await expect(
        service.authenticate('user@test.com', 'Str0ng!Pass')
      ).resolves.toMatchObject({ id: 1 });
    });

    test('rejects an unknown user', async () => {
      await expect(
        service.authenticate('missing@test.com', 'Str0ng!Pass')
      ).rejects.toMatchObject({
        code: ErrorCode.AuthInvalidCredentials,
        message: expect.stringContaining('Invalid user credentials')
      });
    });

    test('rejects a disabled user', async () => {
      const passwordHash = await hashPassword('Str0ng!Pass');
      authUserService.single.mockResolvedValue(
        user({ passwordHash, enabled: false })
      );

      await expect(
        service.authenticate('user@test.com', 'Str0ng!Pass')
      ).rejects.toMatchObject({ code: ErrorCode.AuthInvalidCredentials });
    });

    test('rejects a user without a password hash', async () => {
      authUserService.single.mockResolvedValue(user());

      await expect(
        service.authenticate('user@test.com', 'Str0ng!Pass')
      ).rejects.toMatchObject({ code: ErrorCode.AuthInvalidCredentials });
    });

    test('rejects an invalid password', async () => {
      const passwordHash = await hashPassword('Str0ng!Pass');
      authUserService.single.mockResolvedValue(user({ passwordHash }));

      await expect(
        service.authenticate('user@test.com', 'wrong')
      ).rejects.toMatchObject({
        code: ErrorCode.AuthInvalidCredentials,
        message: expect.stringContaining('Invalid user credentials')
      });
    });

    test('rejects an unknown user and an invalid password alike', async () => {
      const passwordHash = await hashPassword('Str0ng!Pass');
      authUserService.single.mockResolvedValue(user({ passwordHash }));
      const invalidPassword = await service
        .authenticate('user@test.com', 'wrong')
        .catch((e) => e);

      authUserService.single.mockResolvedValue(null);
      const unknownUser = await service
        .authenticate('missing@test.com', 'wrong')
        .catch((e) => e);

      expect(unknownUser.code).toBe(invalidPassword.code);
      expect(unknownUser.message).toBe(invalidPassword.message);
    });

    test('keeps a hash made with the current parameters', async () => {
      const passwordHash = await hashPassword('Str0ng!Pass');
      authUserService.single.mockResolvedValue(user({ passwordHash }));

      await service.authenticate('user@test.com', 'Str0ng!Pass');

      expect(authUserService.update).not.toHaveBeenCalled();
    });

    test('rehashes a hash made with outdated parameters', async () => {
      const passwordHash = outdatedHash('Str0ng!Pass');
      authUserService.single.mockResolvedValue(user({ passwordHash }));

      await service.authenticate('user@test.com', 'Str0ng!Pass');

      expect(authUserService.update).toHaveBeenCalledWith(1, {
        passwordHash: expect.stringMatching(
          /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/
        )
      });
      const [, data] = authUserService.update.mock.calls[0];
      await expect(
        checkPassword('Str0ng!Pass', data.passwordHash)
      ).resolves.toBe(true);
    });

    test('authenticates the user when the rehash fails', async () => {
      const passwordHash = outdatedHash('Str0ng!Pass');
      authUserService.single.mockResolvedValue(user({ passwordHash }));
      authUserService.update.mockRejectedValue(new Error('Database down'));

      await expect(
        service.authenticate('user@test.com', 'Str0ng!Pass')
      ).resolves.toMatchObject({ id: 1 });
    });
  });

  describe('authorize', () => {
    test('allows an enabled user without route restrictions', () => {
      expect(() => service.authorize(user(), '/api/posts')).not.toThrow();
    });

    test('rejects a missing user', () => {
      expect(() => service.authorize(null, '/api/posts')).toThrow(
        'Unauthorized access'
      );
    });

    test('rejects a disabled user', () => {
      expect(() =>
        service.authorize(user({ enabled: false }), '/api/posts')
      ).toThrow('Unauthorized access');
    });

    const seconds = (date: Date) => Math.floor(date.getTime() / 1000);

    test('rejects a token for another route', () => {
      const payload = {
        scope: AuthScope.Auth,
        iat: Math.floor(Date.now() / 1000),
        aud: 'http://localhost/mcp'
      } as never;

      expect(() =>
        service.authorize(user(), '/api/posts', {}, payload)
      ).toThrow('not authorized to access requested URL');
    });

    test('rejects a token issued before the last logout', () => {
      const logoutAt = new Date();

      expect(() =>
        service.authorize(user({ logoutAt }), '/api/posts', {}, {
          scope: AuthScope.Auth,
          iat: seconds(logoutAt) - 1
        } as any)
      ).toThrow('Unauthorized access');
    });

    test('accepts a token issued after the last logout', () => {
      const logoutAt = new Date(Date.now() - 5000);

      expect(() =>
        service.authorize(user({ logoutAt }), '/api/posts', {}, {
          scope: AuthScope.Auth,
          iat: seconds(logoutAt) + 1
        } as any)
      ).not.toThrow();
    });

    test('accepts a token without its issue time in milliseconds issued within the same second as the logout', () => {
      const logoutAt = new Date();

      expect(() =>
        service.authorize(user({ logoutAt }), '/api/posts', {}, {
          scope: AuthScope.Auth,
          iat: seconds(logoutAt)
        } as any)
      ).not.toThrow();
    });

    test('compares the logout with the issue time of the token in milliseconds', () => {
      const logoutAt = new Date(Math.floor(Date.now() / 1000) * 1000 + 500);
      const authorize = (iatMs: number) =>
        service.authorize(user({ logoutAt }), '/api/posts', {}, {
          scope: AuthScope.Auth,
          iat: seconds(logoutAt),
          iatMs
        } as any);

      expect(() => authorize(logoutAt.getTime() - 1)).toThrow(
        'Unauthorized access'
      );
      expect(() => authorize(logoutAt.getTime())).not.toThrow();
    });

    test('rejects a token whose scope does not allow the url', () => {
      expect(() =>
        service.authorize(user(), '/auth/refresh', {}, {
          scope: AuthScope.Auth,
          iat: Math.floor(Date.now() / 1000)
        } as any)
      ).toThrow('not authorized to access requested URL');
    });

    test('rejects a user without the required role', () => {
      expect(() =>
        service.authorize(user(), '/api/posts', { roles: ['Admin'] })
      ).toThrow('Forbidden access');
    });

    test('accepts a user with the required role', () => {
      const admin = user({
        roles: [{ name: 'Admin', permissions: [] }] as any
      });

      expect(() =>
        service.authorize(admin, '/api/posts', { roles: ['Admin'] })
      ).not.toThrow();
    });

    test('rejects a user without the required permission', () => {
      expect(() =>
        service.authorize(user(), '/api/posts', { permissions: ['post:write'] })
      ).toThrow('Forbidden access');
    });
  });

  describe('login', () => {
    describe('with a trusted device', () => {
      let devices: Record<string, jest.Mock>;

      beforeEach(async () => {
        devices = {
          enabled: jest.fn().mockReturnValue(true),
          use: jest.fn().mockResolvedValue({
            deviceToken: 'rotated',
            deviceTokenExpiresIn: 2_592_000
          }),
          trust: jest.fn().mockResolvedValue({
            deviceToken: 'trusted',
            deviceTokenExpiresIn: 2_592_000
          })
        };
        define(devices as any, TrustedDeviceService, 'override');
        service = new AuthService();
        const passwordHash = await hashPassword('Str0ng!Pass');
        authUserService.single.mockResolvedValue(user({ passwordHash }));
        useTwoFactorMethods([
          { type: 'Totp', priority: 0, confirmedAt: new Date() }
        ]);
      });

      test('skips 2FA, answering the rotated device token', async () => {
        const tokens = await service.login('user@test.com', 'Str0ng!Pass', {
          deviceToken: 'device',
          label: 'Firefox'
        });

        expect(devices.use).toHaveBeenCalledWith(
          expect.objectContaining({ id: 1 }),
          'device',
          'Firefox'
        );
        expect(signedTokens[0].payload.scope).toBe(AuthScope.Auth);
        expect(tokens).toMatchObject({
          deviceToken: 'rotated',
          deviceTokenExpiresIn: 2_592_000
        });
      });

      test('asks for 2FA when the device token does not skip it', async () => {
        devices.use.mockResolvedValue(null);

        const tokens = await service.login('user@test.com', 'Str0ng!Pass', {
          deviceToken: 'unknown'
        });

        expect(signedTokens[0].payload.scope).toBe(AuthScope.TwoFactor);
        expect(tokens).not.toHaveProperty('deviceToken');
      });

      test('never checks a device of a user without 2FA', async () => {
        useTwoFactorMethods([]);

        await service.login('user@test.com', 'Str0ng!Pass', {
          deviceToken: 'device'
        });

        expect(devices.use).not.toHaveBeenCalled();
      });

      test('trusts the device of a passed challenge asking for it', async () => {
        securityStore.useOneTimeToken.mockResolvedValue({
          authUserId: 1,
          authSource: AuthSource.Password,
          twoFactorVerified: true,
          rememberDevice: true
        });
        authUserService.find.mockResolvedValue(user());

        const tokens = await service.exchangeToken('ott-token', undefined, {
          label: 'Firefox'
        });

        expect(devices.trust).toHaveBeenCalledWith(
          expect.objectContaining({ id: 1 }),
          'Firefox'
        );
        expect(tokens.deviceToken).toBe('trusted');
      });

      test('skips 2FA of an OAuth2 sign-in on a trusted device', async () => {
        securityStore.useOneTimeToken.mockResolvedValue({
          authUserId: 1,
          authSource: AuthSource.OAuth2Google
        });
        authUserService.find.mockResolvedValue(user());

        const tokens = await service.exchangeToken('ott-token', undefined, {
          deviceToken: 'device'
        });

        expect(signedTokens[0].payload).toMatchObject({
          scope: AuthScope.Auth,
          source: AuthSource.OAuth2Google
        });
        expect(tokens.deviceToken).toBe('rotated');
      });
    });
    test('returns the access and refresh tokens', async () => {
      const passwordHash = await hashPassword('Str0ng!Pass');
      authUserService.single.mockResolvedValue(user({ passwordHash }));

      const tokens = await service.login('user@test.com', 'Str0ng!Pass');

      expect(tokens.accessToken).toBe('token-1');
      expect(tokens.refreshToken).toBe('token-2');
      expect(tokens.expiresIn).toBe(jwtConfig.EXPIRES_IN / 1000);
      expect(tokens.refreshExpiresIn).toBe(jwtConfig.REFRESH_EXPIRES_IN / 1000);
    });

    test('signs the access token with the auth scope', async () => {
      const passwordHash = await hashPassword('Str0ng!Pass');
      authUserService.single.mockResolvedValue(user({ passwordHash }));

      await service.login('user@test.com', 'Str0ng!Pass');

      expect(signedTokens[0].payload).toMatchObject({
        scope: AuthScope.Auth,
        source: AuthSource.Password,
        sub: 1,
        username: 'user@test.com'
      });
      expect(signedTokens[1].payload.scope).toBe(AuthScope.Refresh);
      expect(signedTokens[1].payload.jti).toEqual(expect.any(String));
      expect(signedTokens[0].payload).not.toHaveProperty('jti');
    });

    test('issues a 2FA scoped token for a user with a 2FA method', async () => {
      const passwordHash = await hashPassword('Str0ng!Pass');
      authUserService.single.mockResolvedValue(user({ passwordHash }));
      useTwoFactorMethods([
        { type: 'Email', priority: 1, confirmedAt: new Date() },
        { type: 'Totp', priority: 0, confirmedAt: new Date() }
      ]);

      const tokens = await service.login('user@test.com', 'Str0ng!Pass');

      expect(signedTokens[0].payload.scope).toBe(AuthScope.TwoFactor);
      expect(tokens.twoFactorMethods).toEqual(['Totp', 'Email']);
    });

    test('never issues a refresh token of a 2FA scoped sign-in', async () => {
      const passwordHash = await hashPassword('Str0ng!Pass');
      authUserService.single.mockResolvedValue(user({ passwordHash }));
      useTwoFactorMethods([
        { type: 'Totp', priority: 0, confirmedAt: new Date() }
      ]);

      const tokens = await service.login('user@test.com', 'Str0ng!Pass');

      // The refresh route only takes the refresh scope, so it cannot skip the challenge
      expect(signedTokens[1].payload.scope).toBe(AuthScope.TwoFactor);
      expect(signedTokens[1].options.expiresIn).toBe(
        jwtConfig.EXPIRES_IN / 1000
      );
      expect(tokens.refreshExpiresIn).toBe(jwtConfig.EXPIRES_IN / 1000);
    });

    test('ignores an unconfirmed 2FA method', async () => {
      const passwordHash = await hashPassword('Str0ng!Pass');
      authUserService.single.mockResolvedValue(user({ passwordHash }));
      useTwoFactorMethods([{ type: 'Totp', priority: 0, confirmedAt: null }]);

      const tokens = await service.login('user@test.com', 'Str0ng!Pass');

      expect(signedTokens[0].payload.scope).toBe(AuthScope.Auth);
      expect(tokens).not.toHaveProperty('twoFactorMethods');
    });

    test('issues a 2FA scoped token with the default method when forced', async () => {
      configOverrides.SECURITY_ACCOUNT_TWO_FACTOR_FORCED = true;
      const passwordHash = await hashPassword('Str0ng!Pass');
      authUserService.single.mockResolvedValue(
        user({ passwordHash, verifiedEmail: true })
      );

      const tokens = await service.login('user@test.com', 'Str0ng!Pass');

      expect(signedTokens[0].payload.scope).toBe(AuthScope.TwoFactor);
      expect(tokens.twoFactorMethods).toEqual(['Email']);
    });

    test('issues the tokens of the enroll scope to a forced user without a verified email', async () => {
      configOverrides.SECURITY_ACCOUNT_TWO_FACTOR_FORCED = true;
      const passwordHash = await hashPassword('Str0ng!Pass');
      authUserService.single.mockResolvedValue(
        user({ passwordHash, verifiedEmail: false })
      );

      const tokens = await service.login('user@test.com', 'Str0ng!Pass');

      expect(signedTokens[0].payload.scope).toBe(AuthScope.Enroll);
      expect(signedTokens[1].payload.scope).toBe(AuthScope.Enroll);
      expect(tokens).toMatchObject({ twoFactorEnroll: true });
      expect(tokens.refreshExpiresIn).toBe(tokens.expiresIn);
    });

    test('issues full tokens with the end of the grace period of a forced user', async () => {
      configOverrides.SECURITY_ACCOUNT_TWO_FACTOR_FORCED = true;
      configOverrides.SECURITY_ACCOUNT_TWO_FACTOR_GRACE_PERIOD = '7d';
      const passwordHash = await hashPassword('Str0ng!Pass');
      authUserService.single.mockResolvedValue(
        user({
          passwordHash,
          verifiedEmail: false,
          createdAt: new Date()
        })
      );

      const tokens = await service.login('user@test.com', 'Str0ng!Pass');

      expect(signedTokens[0].payload.scope).toBe(AuthScope.Auth);
      expect(tokens.enrollBy).toEqual(expect.any(String));
      delete configOverrides.SECURITY_ACCOUNT_TWO_FACTOR_GRACE_PERIOD;
    });

    test('issues regular tokens with 2FA disabled', async () => {
      configOverrides.SECURITY_ACCOUNT_TWO_FACTOR_ENABLED = false;
      const passwordHash = await hashPassword('Str0ng!Pass');
      authUserService.single.mockResolvedValue(
        user({ passwordHash, twoFactorMethods: ['Email'] })
      );

      await service.login('user@test.com', 'Str0ng!Pass');

      expect(signedTokens[0].payload.scope).toBe(AuthScope.Auth);
    });
  });

  describe('signIn', () => {
    let devices: Record<string, jest.Mock>;

    const totp = { type: 'Totp', priority: 0, confirmedAt: new Date() };

    beforeEach(() => {
      devices = {
        enabled: jest.fn().mockReturnValue(true),
        use: jest.fn().mockResolvedValue({
          deviceToken: 'rotated',
          deviceTokenExpiresIn: 2_592_000
        })
      };
      define(devices as any, TrustedDeviceService, 'override');
      service = new AuthService();
      authUserService.find.mockResolvedValue(user());
    });

    test('issues the tokens of the source', async () => {
      const tokens = await service.signIn(1, AuthSource.Wallet);

      expect(authUserService.find).toHaveBeenCalledWith(1);
      expect(tokens).toEqual({
        accessToken: 'token-1',
        refreshToken: 'token-2',
        expiresIn: jwtConfig.EXPIRES_IN / 1000,
        refreshExpiresIn: jwtConfig.REFRESH_EXPIRES_IN / 1000
      });
      expect(signedTokens[0].payload).toMatchObject({
        scope: AuthScope.Auth,
        source: AuthSource.Wallet,
        sub: 1,
        username: 'user@test.com'
      });
      expect(signedTokens[1].payload).toMatchObject({
        scope: AuthScope.Refresh,
        source: AuthSource.Wallet
      });
    });

    test('keeps the 2FA of a user with a method, loaded with the user', async () => {
      useTwoFactorMethods([totp]);

      const tokens = await service.signIn(1, AuthSource.Wallet);

      expect(signedTokens[0].payload.scope).toBe(AuthScope.TwoFactor);
      // No refresh token skipping the challenge
      expect(signedTokens[1].payload.scope).toBe(AuthScope.TwoFactor);
      expect(tokens.twoFactorMethods).toEqual(['Totp']);
      expect(devices.use).not.toHaveBeenCalled();
    });

    test('keeps the 2FA forced for a user', async () => {
      configOverrides.SECURITY_ACCOUNT_TWO_FACTOR_FORCED = true;
      authUserService.find.mockResolvedValue(user({ verifiedEmail: false }));

      const tokens = await service.signIn(1, AuthSource.Wallet);

      expect(signedTokens[0].payload.scope).toBe(AuthScope.Enroll);
      expect(tokens).toMatchObject({ twoFactorEnroll: true });
    });

    test('skips 2FA on a trusted device, answering the rotated device token', async () => {
      useTwoFactorMethods([totp]);

      const tokens = await service.signIn(1, AuthSource.Wallet, {
        deviceToken: 'device',
        label: 'Firefox'
      });

      expect(devices.use).toHaveBeenCalledWith(
        user({ twoFactorMethods: ['Totp'] }),
        'device',
        'Firefox'
      );
      expect(signedTokens[0].payload).toMatchObject({
        scope: AuthScope.Auth,
        source: AuthSource.Wallet
      });
      expect(tokens).toMatchObject({
        deviceToken: 'rotated',
        deviceTokenExpiresIn: 2_592_000
      });
    });

    test('asks for 2FA when the device token does not skip it', async () => {
      useTwoFactorMethods([totp]);
      devices.use.mockResolvedValue(null);

      const tokens = await service.signIn(1, AuthSource.Wallet, {
        deviceToken: 'unknown'
      });

      expect(signedTokens[0].payload.scope).toBe(AuthScope.TwoFactor);
      expect(tokens).not.toHaveProperty('deviceToken');
    });

    test('never checks a device of a user without 2FA', async () => {
      await service.signIn(1, AuthSource.Wallet, {
        deviceToken: 'device'
      });

      expect(devices.use).not.toHaveBeenCalled();
      expect(signedTokens[0].payload.scope).toBe(AuthScope.Auth);
    });

    test.each([
      ['a disabled user', user({ enabled: false })],
      ['a user who does not exist', null]
    ])('rejects %s', async (_name, found) => {
      authUserService.find.mockResolvedValue(found);

      const error = await service
        .signIn(1, AuthSource.Wallet, { deviceToken: 'device' })
        .catch((e) => e);

      expect(error).toBeInstanceOf(AuthError);
      expect(error.code).toBe(ErrorCode.AuthInvalidCredentials);
      expect(signedTokens).toEqual([]);
      expect(devices.use).not.toHaveBeenCalled();
    });
  });

  describe('evictCachedUsers', () => {
    test('removes every user by its id and email once', async () => {
      await service.evictCachedUsers(user(), user(), undefined);

      expect(cacheService.removeCachedValue.mock.calls).toEqual([
        ['auth:1:inv'],
        ['auth:user@test.com:inv']
      ]);
    });
  });

  describe('generateAuthTokens', () => {
    test('leaves the issue time to the signer', async () => {
      await service.generateAuthTokens(user());

      expect(signedTokens[0].payload).not.toHaveProperty('iat');
      expect(signedTokens[1].payload).not.toHaveProperty('iat');
    });

    test('keeps the given scope and source', async () => {
      await service.generateAuthTokens(
        user(),
        AuthScope.Auth,
        AuthSource.OAuth2Google
      );

      expect(signedTokens[0].payload.source).toBe(AuthSource.OAuth2Google);
    });

    test('answers the access token alone, of no session, without refresh tokens', async () => {
      configOverrides.SECURITY_JWT_REFRESH_ENABLED = false;
      const store = { start: jest.fn() };
      define(store as any, SessionStore);

      const tokens = await service.generateAuthTokens(user());

      expect(tokens).toEqual({
        accessToken: 'token-1',
        refreshToken: '',
        expiresIn: jwtConfig.EXPIRES_IN / 1000,
        refreshExpiresIn: 0
      });
      expect(signedTokens).toHaveLength(1);
      expect(signedTokens[0].payload.scope).toBe(AuthScope.Auth);
      expect(signedTokens[0].payload).not.toHaveProperty('sid');
      expect(store.start).not.toHaveBeenCalled();
    });

    test('answers the token of a 2FA scope alone without refresh tokens', async () => {
      configOverrides.SECURITY_JWT_REFRESH_ENABLED = false;

      const tokens = await service.generateAuthTokens(
        user(),
        AuthScope.TwoFactor
      );

      expect(tokens.refreshToken).toBe('');
      expect(tokens.refreshExpiresIn).toBe(0);
      expect(signedTokens).toHaveLength(1);
    });

    test('names the signed-in user in the request scope, for the audit log', async () => {
      const scope: RequestScope = { source: 'http' };

      await runInRequestScope(scope, () =>
        service.generateAuthTokens(user({ id: 5 }))
      );

      expect(scope.userId).toBe(5);
    });

    test('names the tenant of the signed-in user in the request scope', async () => {
      const scope: RequestScope = { source: 'http' };

      await runInRequestScope(scope, () =>
        service.generateAuthTokens({ ...user({ id: 5 }), tenantId: 3 })
      );

      expect(scope).toMatchObject({ userId: 5, tenantId: 3 });
    });

    test('throws when the server is not initialized', async () => {
      context.definitions.splice(
        context.definitions.findIndex((def) => def.name === 'HttpServer'),
        1
      );

      await expect(service.generateAuthTokens(user())).rejects.toThrow(
        'Server instance not initialized'
      );
    });
  });

  describe('exchangeToken', () => {
    test('rejects a token issued before the email address of the user changed', async () => {
      securityStore.useOneTimeToken.mockResolvedValue({
        authUserId: 1,
        authSource: AuthSource.OAuth2Google,
        email: 'previous@test.com'
      });
      authUserService.find.mockResolvedValue(user());

      await expect(service.exchangeToken('ott-token')).rejects.toMatchObject({
        code: ErrorCode.AuthInvalidToken
      });
      expect(signedTokens).toEqual([]);
    });

    test('exchanges a token issued for the address in another letter case', async () => {
      securityStore.useOneTimeToken.mockResolvedValue({
        authUserId: 1,
        authSource: AuthSource.OAuth2Google,
        email: 'User@Test.com'
      });
      authUserService.find.mockResolvedValue(user());

      await service.exchangeToken('ott-token');

      expect(signedTokens[0].payload).toMatchObject({ scope: AuthScope.Auth });
    });

    test('issues a 2FA scoped token for an OAuth2 user with a 2FA method', async () => {
      securityStore.useOneTimeToken.mockResolvedValue({
        authUserId: 1,
        authSource: AuthSource.OAuth2Google
      });
      authUserService.find.mockResolvedValue(user());
      useTwoFactorMethods([
        { type: 'Sms', priority: 0, confirmedAt: new Date() }
      ]);

      const tokens = await service.exchangeToken('ott-token');

      expect(signedTokens[0].payload).toMatchObject({
        scope: AuthScope.TwoFactor,
        source: AuthSource.OAuth2Google
      });
      expect(tokens.twoFactorMethods).toEqual(['Sms']);
    });

    test('issues auth tokens for a token of a passed 2FA challenge', async () => {
      securityStore.useOneTimeToken.mockResolvedValue({
        authUserId: 1,
        authSource: AuthSource.OAuth2Google,
        twoFactorVerified: true
      });
      authUserService.find.mockResolvedValue(user());
      useTwoFactorMethods([
        { type: 'Sms', priority: 0, confirmedAt: new Date() }
      ]);

      await service.exchangeToken('ott-token');

      expect(signedTokens[0].payload).toMatchObject({
        scope: AuthScope.Auth,
        source: AuthSource.OAuth2Google
      });
    });

    test('exchanges the token of a sign-in started with a PKCE challenge for its verifier only', async () => {
      const verifier = 'v'.repeat(43);
      securityStore.useOneTimeToken.mockResolvedValue({
        authUserId: 1,
        authSource: AuthSource.Password,
        codeChallenge: createHash('sha256').update(verifier).digest('base64url')
      });
      authUserService.find.mockResolvedValue(user());

      await expect(service.exchangeToken('ott-token')).rejects.toMatchObject({
        code: ErrorCode.AuthInvalidToken
      });
      await expect(
        service.exchangeToken('ott-token', undefined, {}, 'w'.repeat(43))
      ).rejects.toMatchObject({ code: ErrorCode.AuthInvalidToken });
      expect(signedTokens).toHaveLength(0);

      await service.exchangeToken('ott-token', undefined, {}, verifier);

      expect(signedTokens[0].payload).toMatchObject({ scope: AuthScope.Auth });
    });

    test('exchanges a valid one time token for auth tokens', async () => {
      securityStore.useOneTimeToken.mockResolvedValue({
        authUserId: 1,
        authSource: AuthSource.OAuth2Google
      });
      authUserService.find.mockResolvedValue(user());

      const tokens = await service.exchangeToken('ott-token');

      expect(securityStore.useOneTimeToken).toHaveBeenCalledWith(
        'ott-token',
        OneTimeTokenPurpose.Authentication
      );
      expect(tokens.accessToken).toBe('token-1');
      expect(signedTokens[0].payload.source).toBe(AuthSource.OAuth2Google);
    });

    test('rejects a token of a disabled user', async () => {
      securityStore.useOneTimeToken.mockResolvedValue({
        authUserId: 1,
        authSource: AuthSource.Password
      });
      authUserService.find.mockResolvedValue(user({ enabled: false }));

      await expect(service.exchangeToken('ott-token')).rejects.toMatchObject({
        code: ErrorCode.AuthUserNotFound
      });
    });

    test('links the provider account after a successful exchange', async () => {
      securityStore.useOneTimeToken.mockResolvedValue({
        authUserId: 1,
        authSource: AuthSource.OAuth2Google,
        providerAccountId: '42',
        scope: 'profile email'
      });
      authUserService.find.mockResolvedValue(user());

      await service.exchangeToken('ott-token');

      expect(connectedAccountService.create).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: AuthSource.OAuth2Google,
          providerAccountId: '42',
          scope: 'profile email'
        })
      );
    });

    test('marks an unverified email as verified after an OAuth2 exchange, ending the links and sessions made before', async () => {
      securityStore.useOneTimeToken.mockResolvedValue({
        authUserId: 1,
        authSource: AuthSource.OAuth2Google,
        providerAccountId: '42',
        emailVerified: true
      });
      authUserService.find.mockResolvedValue(user({ verifiedEmail: false }));
      const unlink = jest
        .spyOn(OAuth2Service.prototype, 'unlinkConnectedAccounts')
        .mockResolvedValue(1);

      await service.exchangeToken('ott-token');

      expect(unlink).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), {
        source: AuthSource.OAuth2Google,
        providerAccountId: '42'
      });
      expect(authUserService.update).toHaveBeenCalledWith(1, {
        verifiedEmail: true,
        logoutAt: expect.any(Date)
      });
      unlink.mockRestore();
    });

    test('removes every way into the account set up before its address was proven', async () => {
      const client = {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        findMany: jest.fn().mockResolvedValue([{ id: 7 }])
      };
      const remove = jest.fn();
      for (const name of [
        'ApiKey',
        'TwoFactorMethod',
        'TwoFactorRecoveryCode'
      ]) {
        context.resource.services.set(name, {
          modelName: name,
          client,
          delete: remove
        } as any);
      }
      connectedAccountService.client = {
        findMany: jest.fn().mockResolvedValue([])
      };

      await service.claimAccount(
        user({ verifiedEmail: false, phone: '+1', verifiedPhone: true }),
        { data: { passwordHash: 'hash' } }
      );

      expect(client.deleteMany).toHaveBeenCalledTimes(2);
      expect(client.deleteMany).toHaveBeenCalledWith({ where: { userId: 1 } });
      expect(remove).toHaveBeenCalledWith(7);
      expect(authUserService.update).toHaveBeenCalledWith(1, {
        passwordHash: 'hash',
        verifiedEmail: true,
        logoutAt: expect.any(Date),
        phone: null,
        verifiedPhone: false
      });
    });

    test('keeps the links of an account whose password confirmed the exchange', async () => {
      securityStore.useOneTimeToken.mockResolvedValue({
        authUserId: 1,
        authSource: AuthSource.OAuth2Google,
        providerAccountId: '42',
        emailVerified: true,
        passwordRequired: true
      });
      authUserService.find.mockResolvedValue(
        user({
          verifiedEmail: false,
          passwordHash: await hashPassword('Str0ng!Pass')
        })
      );
      const unlink = jest.spyOn(
        OAuth2Service.prototype,
        'unlinkConnectedAccounts'
      );

      await service.exchangeToken('ott-token', 'Str0ng!Pass');

      expect(unlink).not.toHaveBeenCalled();
      expect(authUserService.update).toHaveBeenCalledWith(1, {
        verifiedEmail: true
      });
      unlink.mockRestore();
    });

    test('leaves the email unverified when the provider did not verify it', async () => {
      securityStore.useOneTimeToken.mockResolvedValue({
        authUserId: 1,
        authSource: AuthSource.OAuth2Microsoft,
        providerAccountId: '42',
        emailVerified: false
      });
      authUserService.find.mockResolvedValue(user({ verifiedEmail: false }));

      await service.exchangeToken('ott-token');

      expect(authUserService.update).not.toHaveBeenCalledWith(1, {
        verifiedEmail: true
      });
    });

    test('leaves an already verified email untouched', async () => {
      securityStore.useOneTimeToken.mockResolvedValue({
        authUserId: 1,
        authSource: AuthSource.OAuth2Google,
        providerAccountId: '42'
      });
      authUserService.find.mockResolvedValue(user({ verifiedEmail: true }));

      await service.exchangeToken('ott-token');

      expect(authUserService.update).not.toHaveBeenCalled();
    });

    test('does not verify the email when the confirmation fails', async () => {
      securityStore.useOneTimeToken.mockResolvedValue({
        authUserId: 1,
        authSource: AuthSource.OAuth2Google,
        providerAccountId: '42',
        passwordRequired: true
      });
      authUserService.find.mockResolvedValue(
        user({
          verifiedEmail: false,
          passwordHash: await hashPassword('Str0ng!Pass')
        })
      );

      await expect(
        service.exchangeToken('ott-token', 'WrongPass1!')
      ).rejects.toMatchObject({ code: ErrorCode.AuthInvalidCredentials });
      expect(authUserService.update).not.toHaveBeenCalled();
    });

    test('rejects a flagged token when no password is supplied', async () => {
      securityStore.useOneTimeToken.mockResolvedValue({
        authUserId: 1,
        authSource: AuthSource.OAuth2Google,
        providerAccountId: '42',
        passwordRequired: true
      });
      authUserService.find.mockResolvedValue(
        user({ passwordHash: await hashPassword('Str0ng!Pass') })
      );

      await expect(service.exchangeToken('ott-token')).rejects.toMatchObject({
        code: ErrorCode.AuthPasswordRequired,
        message: expect.stringContaining('Password confirmation is required')
      });
      expect(connectedAccountService.create).not.toHaveBeenCalled();
    });

    test('rejects a flagged token when the password is wrong', async () => {
      securityStore.useOneTimeToken.mockResolvedValue({
        authUserId: 1,
        authSource: AuthSource.OAuth2Google,
        providerAccountId: '42',
        passwordRequired: true
      });
      authUserService.find.mockResolvedValue(
        user({ passwordHash: await hashPassword('Str0ng!Pass') })
      );

      await expect(
        service.exchangeToken('ott-token', 'WrongPass1!')
      ).rejects.toMatchObject({ code: ErrorCode.AuthInvalidCredentials });
      expect(connectedAccountService.create).not.toHaveBeenCalled();
    });

    test('links the account once the correct password confirms the flagged token', async () => {
      securityStore.useOneTimeToken.mockResolvedValue({
        authUserId: 1,
        authSource: AuthSource.OAuth2Google,
        providerAccountId: '42',
        passwordRequired: true
      });
      authUserService.find.mockResolvedValue(
        user({ passwordHash: await hashPassword('Str0ng!Pass') })
      );

      const tokens = await service.exchangeToken('ott-token', 'Str0ng!Pass');

      expect(tokens.accessToken).toBe('token-1');
      expect(connectedAccountService.create).toHaveBeenCalled();
    });
  });

  describe('changePassword', () => {
    test('rejects an invalid current password', async () => {
      const passwordHash = await hashPassword('Str0ng!Pass');

      await expect(
        service.changePassword(user({ passwordHash }), 'wrong', 'New!Pass123')
      ).rejects.toMatchObject({
        code: ErrorCode.AuthPasswordInvalid,
        message: expect.stringContaining('current password invalid')
      });
    });

    test('rejects a new password that fails the complexity rules', async () => {
      const passwordHash = await hashPassword('Str0ng!Pass');

      await expect(
        service.changePassword(user({ passwordHash }), 'Str0ng!Pass', 'weak')
      ).rejects.toMatchObject({ code: ErrorCode.AuthPasswordWeak });
    });

    test('updates the password hash and returns new tokens', async () => {
      const passwordHash = await hashPassword('Str0ng!Pass');
      const authUser = user({ passwordHash });
      authUserService.single.mockImplementation(async () => ({
        ...authUser,
        passwordHash: authUserService.updatedHash
      }));
      authUserService.update.mockImplementation(
        async (_id: number, data: any) => {
          authUserService.updatedHash = data.passwordHash;
          return { ...authUser, ...data };
        }
      );

      const forgetAll = jest
        .spyOn(TrustedDeviceService.prototype, 'forgetAll')
        .mockResolvedValue(0);

      const tokens = await service.changePassword(
        authUser,
        'Str0ng!Pass',
        'New!Pass123'
      );

      expect(forgetAll).toHaveBeenCalledWith(1);
      forgetAll.mockRestore();

      expect(authUserService.update).toHaveBeenCalledWith(
        1,
        expect.objectContaining({
          passwordHash: expect.any(String),
          logoutAt: expect.any(Date)
        })
      );
      expect(tokens.accessToken).toBeDefined();
    });

    test('returns tokens of the auth scope to a user with 2FA', async () => {
      const passwordHash = await hashPassword('Str0ng!Pass');
      useTwoFactorMethods([
        { type: 'Totp', priority: 0, confirmedAt: new Date() }
      ]);

      const tokens = await service.changePassword(
        user({ passwordHash, twoFactorMethods: ['Totp'] }),
        'Str0ng!Pass',
        'New!Pass123'
      );

      expect(signedTokens[0].payload).toMatchObject({
        scope: AuthScope.Auth,
        source: AuthSource.Password
      });
      expect(signedTokens[1].payload.scope).toBe(AuthScope.Refresh);
      expect(tokens).not.toHaveProperty('twoFactorMethods');
    });
  });

  describe('refreshTokens', () => {
    let memory: InMemory;

    /** Signs in the user, returning the payload of the refresh token. */
    const signIn = async (authUser: AuthUser = user()) => {
      await service.generateAuthTokens(authUser);
      return refreshPayload();
    };

    /** The payload of the last refresh token signed. */
    const refreshPayload = () => ({
      ...signedTokens[signedTokens.length - 1].payload,
      iat: Math.floor(Date.now() / 1000)
    });

    const reused = { code: ErrorCode.AuthRefreshTokenReused };

    beforeEach(() => {
      memory = new InMemory();
      define(memory, Memory);
      define(new MemorySessionStore(), SessionStore);
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    test('keeps the current refresh token of a new session', async () => {
      const payload = await signIn();

      expect(payload).toMatchObject({
        scope: AuthScope.Refresh,
        jti: expect.any(String),
        sid: expect.any(String)
      });
      await expect(memory.get(`refresh:${payload.sid}`)).resolves.toMatchObject(
        {
          state: {
            branches: [{ jti: payload.jti, issuedAt: expect.any(Number) }]
          },
          userId: '1',
          label: null
        }
      );
    });

    test('gives both tokens one CSRF token with the cookies enabled alone', async () => {
      await service.generateAuthTokens(user());
      expect(signedTokens.slice(-2).map(({ payload }) => payload.csrf)).toEqual(
        [undefined, undefined]
      );

      configOverrides.SECURITY_COOKIES_ENABLED = true;
      await service.generateAuthTokens(user());
      const [access, refresh] = signedTokens.slice(-2);
      expect(access.payload.csrf).toMatch(/^[\w-]{24}$/);
      expect(refresh.payload.csrf).toBe(access.payload.csrf);

      // Kept by a refresh, so the other tabs of the browser go on with the token they hold
      await service.refreshTokens(user(), refresh.payload);
      expect(signedTokens.slice(-2).map(({ payload }) => payload.csrf)).toEqual(
        [access.payload.csrf, access.payload.csrf]
      );
      delete configOverrides.SECURITY_COOKIES_ENABLED;
    });

    test('names the session in the access token, and its device in the session', async () => {
      await service.generateAuthTokens(
        user(),
        AuthScope.Auth,
        AuthSource.Password,
        undefined,
        'F'.repeat(300)
      );
      const [access, refresh] = signedTokens.slice(-2);

      expect(access.payload.scope).toBe(AuthScope.Auth);
      expect(access.payload.sid).toBe(refresh.payload.sid);
      expect(access.payload.jti).toBeUndefined();
      const sessions = await inject(SessionStore).list('1');
      expect(sessions).toEqual([
        expect.objectContaining({
          id: refresh.payload.sid,
          label: 'F'.repeat(200)
        })
      ]);
    });

    test('ends the sessions of a user who is logged out', async () => {
      await signIn();
      await signIn();
      expect(await inject(SessionStore).list('1')).toHaveLength(2);

      await service.logout(1);

      expect(await inject(SessionStore).list('1')).toEqual([]);
    });

    test('replaces the refresh token of the session, signing out on a later use of the replaced one', async () => {
      const first = await signIn();
      const now = Date.now();
      jest.spyOn(Date, 'now').mockReturnValue(now);

      const tokens = await service.refreshTokens(user(), first);
      const second = refreshPayload();

      expect(tokens.refreshToken).toEqual(expect.any(String));
      expect(second).toMatchObject({ sid: first.sid });
      expect(second.jti).not.toBe(first.jti);

      jest.spyOn(Date, 'now').mockReturnValue(now + 16_000);
      await expect(service.refreshTokens(user(), first)).rejects.toMatchObject(
        reused
      );
      expect(authUserService.update).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ logoutAt: expect.any(Date) })
      );
      await expect(service.refreshTokens(user(), second)).rejects.toMatchObject(
        { code: ErrorCode.AuthInvalidToken }
      );
    });

    test('keeps the audience of the tokens it refreshes', async () => {
      await service.generateAuthTokens(
        user(),
        AuthScope.Auth,
        AuthSource.Password,
        'http://localhost/mcp'
      );

      await service.refreshTokens(user(), refreshPayload());

      expect(signedTokens.slice(-4).map(({ payload }) => payload.aud)).toEqual(
        Array(4).fill('http://localhost/mcp')
      );
    });

    test('accepts the replaced token for the refreshes concurrent with its own, as of the tabs of a browser', async () => {
      const first = await signIn();
      const now = Date.now();
      const clock = jest.spyOn(Date, 'now').mockReturnValue(now);

      const tokens = await Promise.all([
        service.refreshTokens(user(), first),
        service.refreshTokens(user(), first),
        service.refreshTokens(user(), first)
      ]);

      expect(new Set(tokens.map(({ refreshToken }) => refreshToken)).size).toBe(
        3
      );
      expect(authUserService.update).not.toHaveBeenCalled();
      // Any new token continues the session
      await expect(
        service.refreshTokens(user(), refreshPayload())
      ).resolves.toBeDefined();

      // Past the grace the replaced token was copied
      clock.mockReturnValue(now + 15_000);
      await expect(service.refreshTokens(user(), first)).rejects.toMatchObject(
        reused
      );
    });

    test('ends the session of a reused token alone when configured, the other sessions of the user going on', async () => {
      configOverrides.SECURITY_JWT_REFRESH_REUSE_SIGN_OUT = 'session';
      const other = await signIn();
      const first = await signIn();
      const now = Date.now();
      const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
      await service.refreshTokens(user(), first);
      const second = refreshPayload();

      clock.mockReturnValue(now + 16_000);
      await expect(service.refreshTokens(user(), first)).rejects.toMatchObject(
        reused
      );

      expect(authUserService.update).not.toHaveBeenCalled();
      await expect(memory.has(`refresh:${first.sid}`)).resolves.toBe(false);
      await expect(service.refreshTokens(user(), second)).rejects.toMatchObject(
        { code: ErrorCode.AuthInvalidToken }
      );
      await expect(service.refreshTokens(user(), other)).resolves.toBeDefined();
      delete configOverrides.SECURITY_JWT_REFRESH_REUSE_SIGN_OUT;
    });

    test('accepts the replaced token for the configured time, and not at all with none', async () => {
      const now = Date.now();
      const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
      configOverrides.SECURITY_JWT_REFRESH_REUSE_GRACE = 60_000;
      const first = await signIn();
      await service.refreshTokens(user(), first);

      clock.mockReturnValue(now + 59_999);
      await expect(service.refreshTokens(user(), first)).resolves.toBeDefined();
      expect(authUserService.update).not.toHaveBeenCalled();

      configOverrides.SECURITY_JWT_REFRESH_REUSE_GRACE = 0;
      const second = await signIn();
      await service.refreshTokens(user(), second);
      await expect(service.refreshTokens(user(), second)).rejects.toMatchObject(
        reused
      );
      delete configOverrides.SECURITY_JWT_REFRESH_REUSE_GRACE;
    });

    test('continues both chains of a concurrent refresh, each signing out on a reuse of its replaced token', async () => {
      const first = await signIn();
      const now = Date.now();
      jest.spyOn(Date, 'now').mockReturnValue(now);

      await service.refreshTokens(user(), first);
      const one = refreshPayload();
      await service.refreshTokens(user(), first);
      const two = refreshPayload();

      // Each client goes on with its own token, one after the other
      jest.spyOn(Date, 'now').mockReturnValue(now + 60_000);
      await service.refreshTokens(user(), two);
      const twoNext = refreshPayload();
      await service.refreshTokens(user(), one);
      const oneNext = refreshPayload();
      await service.refreshTokens(user(), twoNext);
      await service.refreshTokens(user(), oneNext);
      expect(authUserService.update).not.toHaveBeenCalled();

      // A token its chain replaced, past the grace, was copied
      await expect(service.refreshTokens(user(), one)).rejects.toMatchObject(
        reused
      );
    });

    test('drops the chains whose token expired, and the oldest beyond ten', async () => {
      const first = await signIn();
      const now = Date.now();
      const spy = jest.spyOn(Date, 'now').mockReturnValue(now);

      // Every refresh with a current token is forked with the token it replaced
      let current = first;
      for (let i = 0; i < 11; i++) {
        spy.mockReturnValue(now + i * 1000);
        await service.refreshTokens(user(), current);
        const next = refreshPayload();
        await service.refreshTokens(user(), current);
        current = next;
      }
      const branches = async () =>
        (await memory.get<{ state: { branches: unknown[] } }>(
          `refresh:${first.sid}`
        ))!.state.branches;
      expect(await branches()).toHaveLength(10);

      // The two chains of the last fork outlive the others
      spy.mockReturnValue(now + 10_000 + jwtConfig.REFRESH_EXPIRES_IN - 1);
      await service.refreshTokens(user(), current);
      expect(await branches()).toHaveLength(2);
    });

    test('rejects the token of a session that ended without signing out', async () => {
      const payload = await signIn();
      await memory.delete(`refresh:${payload.sid}`);

      await expect(
        service.refreshTokens(user(), payload)
      ).rejects.toMatchObject({ code: ErrorCode.AuthInvalidToken });
      expect(authUserService.update).not.toHaveBeenCalled();
    });

    test('rejects a token without an ID or a session, or of another scope', async () => {
      const payload = await signIn();

      for (const token of [
        { ...payload, jti: undefined },
        { ...payload, sid: undefined },
        { ...payload, scope: AuthScope.Auth }
      ]) {
        await expect(
          service.refreshTokens(user(), token)
        ).rejects.toMatchObject({ code: ErrorCode.AuthInvalidToken });
      }
    });

    test('issues the tokens of the enroll scope once a forced user has to enrol, ending the session', async () => {
      const payload = await signIn();
      configOverrides.SECURITY_ACCOUNT_TWO_FACTOR_FORCED = true;

      const tokens = await service.refreshTokens(
        user({ verifiedEmail: false }),
        payload
      );

      expect(tokens).toMatchObject({ twoFactorEnroll: true });
      expect(refreshPayload().scope).toBe(AuthScope.Enroll);
      await expect(memory.has(`refresh:${payload.sid}`)).resolves.toBe(false);
    });

    test('issues the tokens of the 2FA scope when the user has to pass 2FA and the session did not', async () => {
      const payload = await signIn();
      configOverrides.SECURITY_ACCOUNT_TWO_FACTOR_FORCED = true;

      const tokens = await service.refreshTokens(
        user({ verifiedEmail: true }),
        payload
      );

      expect(tokens.twoFactorMethods).toEqual(['Email']);
      expect(refreshPayload().scope).toBe(AuthScope.TwoFactor);
    });

    test('keeps the auth scope of a session that passed 2FA', async () => {
      configOverrides.SECURITY_ACCOUNT_TWO_FACTOR_FORCED = true;
      const payload = await signIn(user({ verifiedEmail: true }));

      expect(payload.tfa).toBe(true);
      await service.refreshTokens(user({ verifiedEmail: true }), payload);

      expect(refreshPayload()).toMatchObject({
        scope: AuthScope.Refresh,
        tfa: true
      });
    });

    test('keeps the session when the tokens cannot be signed', async () => {
      const payload = await signIn();
      context.definitions.splice(
        context.definitions.findIndex((def) => def.name === 'HttpServer'),
        1
      );

      await expect(service.refreshTokens(user(), payload)).rejects.toThrow(
        'Server instance not initialized'
      );
      await expect(memory.get(`refresh:${payload.sid}`)).resolves.toMatchObject(
        {
          state: {
            branches: [{ jti: payload.jti, issuedAt: expect.any(Number) }]
          }
        }
      );
    });

    test('refuses every token without refresh tokens', async () => {
      const payload = await signIn();
      configOverrides.SECURITY_JWT_REFRESH_ENABLED = false;

      await expect(
        service.refreshTokens(user(), payload)
      ).rejects.toMatchObject({
        code: ErrorCode.AuthInvalidToken,
        message: 'Refresh tokens are disabled'
      });
    });

    test('refreshes without tracking the tokens without a session store', async () => {
      const payload = await signIn();
      context.definitions.splice(
        context.definitions.findIndex((def) => def.name === 'SessionStore'),
        1
      );

      await expect(
        service.refreshTokens(user(), payload)
      ).resolves.toBeDefined();
      await expect(
        service.refreshTokens(user(), payload)
      ).resolves.toBeDefined();
    });
  });

  describe('logout', () => {
    test('sets the logout timestamp and clears the cached user', async () => {
      await expect(service.logout(1)).resolves.toBe(true);

      expect(cacheService.removeCachedValue).toHaveBeenCalledWith('auth:1:inv');
      expect(authUserService.update).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ logoutAt: expect.any(Date) })
      );
    });
  });

  describe('constructor', () => {
    test('fails with a configuration error without an auth model', () => {
      context.resource.services.delete('User');

      expect(() => new AuthService()).toThrow(
        expect.objectContaining({
          code: 'CONFIGURATION_INVALID',
          message: expect.stringContaining('createAuthModel')
        })
      );
    });
  });

  describe('auth user events', () => {
    test('evicts the previous and current user on an update', async () => {
      await eventListeners['User.update']({
        previous: user({ email: 'old@test.com' }),
        current: user({ email: 'new@test.com' })
      });

      expect(cacheService.removeCachedValue.mock.calls.flat()).toEqual([
        'auth:1:inv',
        'auth:old@test.com:inv',
        'auth:new@test.com:inv'
      ]);
    });

    test('evicts a deleted user', async () => {
      await eventListeners['User.delete']({ current: user() });

      expect(cacheService.removeCachedValue.mock.calls.flat()).toEqual([
        'auth:1:inv',
        'auth:user@test.com:inv'
      ]);
    });

    test('evicts a user whose email address or phone number changed', async () => {
      const [{ listener }] = injectAll<{
        listener: AuthIdentifierChangeListener;
      }>(AUTH_IDENTIFIER_CHANGE);

      await listener({
        previous: user({ email: 'old@test.com' }),
        authUser: user({ email: 'new@test.com' }),
        email: true,
        phone: false
      });

      expect(cacheService.removeCachedValue.mock.calls.flat()).toEqual([
        'auth:1:inv',
        'auth:old@test.com:inv',
        'auth:new@test.com:inv'
      ]);
    });
  });

  describe('registerAuthUser', () => {
    test('creates the user from the configured registration data', async () => {
      authUserService[CONFIG] = {
        registrationData: (source: AuthSource, email: string) => ({
          email,
          source
        })
      };
      authUserService.create.mockImplementation(async (data: any) => ({
        id: 2,
        ...data
      }));

      const created = await service.registerAuthUser(
        AuthSource.Password,
        'new@test.com'
      );

      expect(authUserService.create).toHaveBeenCalledWith({
        email: 'new@test.com',
        source: AuthSource.Password,
        verifiedEmail: false
      });
      expect(created).toMatchObject({ id: 2 });
    });

    test('marks the email as verified for external sources', async () => {
      authUserService[CONFIG] = {
        registrationData: (_source: AuthSource, email: string) => ({ email })
      };
      authUserService.create.mockResolvedValue({ id: 2 });

      await service.registerAuthUser(AuthSource.OAuth2Google, 'new@test.com');

      expect(authUserService.create).toHaveBeenCalledWith(
        expect.objectContaining({ verifiedEmail: true })
      );
    });

    test('wraps a registration failure into a server error', async () => {
      authUserService[CONFIG] = {
        registrationData: () => {
          throw prismaError('P2010', 'invalid data');
        }
      };

      await expect(
        service.registerAuthUser(AuthSource.Password, 'new@test.com')
      ).rejects.toMatchObject({ code: ErrorCode.DatabaseOperationFailed });
    });

    test('saves the selected registration files once the user exists', async () => {
      const avatarFile = {
        name: 'avatar.png',
        mimeType: 'image/png',
        size: 3,
        data: Buffer.from('png')
      };

      authUserService[CONFIG] = {
        registrationData: (_source: AuthSource, email: string) => ({ email }),
        registrationFiles: (_source: AuthSource, data: any) => ({
          avatar: data?.avatarFile,
          banner: undefined
        })
      };
      authUserService.create.mockResolvedValue({ id: 2 });

      await service.registerAuthUser(
        AuthSource.OAuth2Google,
        'new@test.com',
        undefined,
        { avatarFile }
      );

      expect(fileService.saveBuffer).toHaveBeenCalledTimes(1);
      expect(fileService.saveBuffer).toHaveBeenCalledWith(
        'avatar',
        avatarFile,
        { id: 2 },
        authUserService.client
      );
    });

    test('registers the user without files when none are configured', async () => {
      authUserService[CONFIG] = {
        registrationData: (_source: AuthSource, email: string) => ({ email })
      };
      authUserService.create.mockResolvedValue({ id: 2 });

      await service.registerAuthUser(AuthSource.Password, 'new@test.com');

      expect(fileService.saveBuffer).not.toHaveBeenCalled();
    });

    test('completes the registration when a file cannot be saved', async () => {
      authUserService[CONFIG] = {
        registrationData: (_source: AuthSource, email: string) => ({ email }),
        registrationFiles: () => ({
          avatar: {
            name: 'avatar.png',
            mimeType: 'image/png',
            data: Buffer.from('png')
          }
        })
      };
      authUserService.create.mockResolvedValue({ id: 2 });
      fileService.saveBuffer.mockRejectedValue(new Error('unsupported type'));

      await expect(
        service.registerAuthUser(AuthSource.OAuth2Google, 'new@test.com')
      ).resolves.toMatchObject({ id: 2 });
    });
  });

  describe('updateAuthUser', () => {
    test('updates the user through the auth user service', async () => {
      await service.updateAuthUser(1, { email: 'new@test.com' });

      expect(authUserService.update).toHaveBeenCalledWith(1, {
        email: 'new@test.com'
      });
    });

    test('evicts the cached user by id and email after the update', async () => {
      await service.updateAuthUser(1, { email: 'new@test.com' });

      expect(cacheService.removeCachedValue).toHaveBeenCalledWith('auth:1:inv');
      expect(cacheService.removeCachedValue).toHaveBeenCalledWith(
        'auth:new@test.com:inv'
      );
      expect(authUserService.update.mock.invocationCallOrder[0]).toBeLessThan(
        cacheService.removeCachedValue.mock.invocationCallOrder[0]
      );
    });

    test('keeps the cached user when the update fails', async () => {
      authUserService.update.mockRejectedValue(prismaError('P2010', 'db down'));

      await expect(service.updateAuthUser(1, {})).rejects.toThrow();
      expect(cacheService.removeCachedValue).not.toHaveBeenCalled();
    });

    test('wraps an update failure into a server error', async () => {
      authUserService.update.mockRejectedValue(prismaError('P2010', 'db down'));

      await expect(service.updateAuthUser(1, {})).rejects.toMatchObject({
        code: ErrorCode.DatabaseOperationFailed,
        message: expect.stringContaining('operation failed')
      });
    });
  });

  describe('internal access', () => {
    // Records whether each service call ran without the policies
    const recorded = (result: any) =>
      jest.fn().mockImplementation(async () => {
        skipped.push(arePoliciesSkipped());
        return result;
      });

    let skipped: boolean[];

    beforeEach(() => {
      skipped = [];
    });

    test('finds the user without the policies', async () => {
      authUserService.find = recorded(user());
      authUserService.single = recorded(user());

      await service.findById(1);
      await service.findByUsername('user@test.com');

      expect(skipped).toEqual([true, true]);
    });

    test('updates the user without the policies', async () => {
      authUserService.update = recorded(user());

      await service.updateAuthUser(1, { logoutAt: new Date() });

      expect(skipped).toEqual([true]);
    });

    test('registers the user and their files without the policies', async () => {
      authUserService[CONFIG] = {
        registrationData: (_source: AuthSource, email: string) => ({ email }),
        registrationFiles: () => ({ avatar: { name: 'avatar.png' } })
      };
      authUserService.create = recorded(user({ id: 2 }));
      fileService.saveBuffer = recorded({ id: 1 });

      await service.registerAuthUser(AuthSource.OAuth2Google, 'new@test.com');

      expect(skipped).toEqual([true, true]);
    });

    test('links the connected account without the policies', async () => {
      connectedAccountService.single = recorded(null);
      connectedAccountService.create = recorded({ id: 1 });

      await inject(OAuth2Service).linkConnectedAccount(
        user(),
        AuthSource.OAuth2Google,
        'provider-1'
      );

      expect(skipped).toEqual([true, true]);
    });

    test('applies the policies again after the call', async () => {
      authUserService.find = recorded(user());

      await service.findById(1);

      expect(arePoliciesSkipped()).toBe(false);
    });
  });
});
