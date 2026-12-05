import {
  ApplicationError,
  AuthSource,
  AuthUser,
  CONFIG,
  ErrorCode,
  RESOURCE_AUTH,
  RESOURCE_MODEL_TYPE,
  RESOURCE_NAME,
  RESOURCE_SERVICE_TYPE,
  RESOURCE_TYPE,
  DatabaseError
} from '@appweaver/common';
import { context } from '@appweaver/core/internal';
import { define } from '@appweaver/core';
import { OAuth2Service } from '../../../security/oauth2/oauth2-service';
import { resetContext } from '@appweaver/testing';
import { prismaError } from '@appweaver/testing';

describe('oauth2-service', () => {
  let authUserService: any;
  let connectedAccountService: any;
  let service: OAuth2Service;

  const user = (overrides: Partial<AuthUser> = {}): AuthUser => ({
    id: 1,
    email: 'user@test.com',
    enabled: true,
    roles: [],
    ...overrides
  });

  beforeEach(() => {
    resetContext();

    authUserService = {
      modelName: 'User',
      find: jest.fn(),
      single: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
      update: jest.fn(),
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

    service = new OAuth2Service();
  });

  /**
   * The connected account resource service is resolved once when the service is constructed, so removing it from the
   * context only takes effect for an instance built afterwards.
   */
  const serviceWithoutConnectedAccounts = (): OAuth2Service => {
    context.resource.services.delete('ConnectedAccount');
    return new OAuth2Service();
  };

  afterAll(() => {
    resetContext();
  });

  describe('checkUser', () => {
    const userInfo = { email: 'new@test.com' } as any;

    test('passes when no callback is configured', async () => {
      await expect(
        service.checkUser(AuthSource.OAuth2Google, userInfo, null)
      ).resolves.toBeUndefined();
    });

    test('passes when the callback returns nothing', async () => {
      authUserService[CONFIG] = { checkOAuth2User: () => undefined };

      await expect(
        service.checkUser(AuthSource.OAuth2Google, userInfo, null)
      ).resolves.toBeUndefined();
    });

    test('rejects with a forbidden error for a returned message', async () => {
      authUserService[CONFIG] = {
        checkOAuth2User: () => 'Domain is not allowed'
      };

      await expect(
        service.checkUser(AuthSource.OAuth2Google, userInfo, null)
      ).rejects.toMatchObject({
        code: ErrorCode.OAuth2UserRejected,
        message: expect.stringContaining('Domain is not allowed')
      });
    });

    test('rethrows a returned AppweaverError as is', async () => {
      const error = new ApplicationError('BLOCKED', 'Blocked');
      authUserService[CONFIG] = { checkOAuth2User: () => error };

      await expect(
        service.checkUser(AuthSource.OAuth2Google, userInfo, null)
      ).rejects.toBe(error);
    });
  });

  describe('requiresPasswordConfirmation', () => {
    test('is skipped for a user without a password', async () => {
      await expect(
        service.requiresPasswordConfirmation(
          user(),
          AuthSource.OAuth2Google,
          '42'
        )
      ).resolves.toBe(false);
    });

    test('is required the first time a provider account is seen', async () => {
      await expect(
        service.requiresPasswordConfirmation(
          user({ passwordHash: 'hash' }),
          AuthSource.OAuth2Google,
          '42'
        )
      ).resolves.toBe(true);
    });

    test('is skipped once the provider account is already linked', async () => {
      connectedAccountService.single.mockResolvedValue({ id: 3, userId: 1 });

      await expect(
        service.requiresPasswordConfirmation(
          user({ passwordHash: 'hash' }),
          AuthSource.OAuth2Google,
          '42'
        )
      ).resolves.toBe(false);
    });

    test('is required when there is no link table to remember a confirmation', async () => {
      await expect(
        serviceWithoutConnectedAccounts().requiresPasswordConfirmation(
          user({ passwordHash: 'hash' }),
          AuthSource.OAuth2Google,
          '42'
        )
      ).resolves.toBe(true);
    });

    test('is required when the provider account belongs to a different user', async () => {
      connectedAccountService.single.mockResolvedValue({ id: 3, userId: 99 });

      await expect(
        service.requiresPasswordConfirmation(
          user({ passwordHash: 'hash' }),
          AuthSource.OAuth2Google,
          '42'
        )
      ).resolves.toBe(true);
    });
  });

  describe('checkEmailVerified', () => {
    const info = (emailVerified?: boolean) =>
      ({ id: '42', email: 'user@test.com', emailVerified }) as any;

    test('passes for an address the provider verified', async () => {
      await expect(
        service.checkEmailVerified(user(), AuthSource.OAuth2Google, info(true))
      ).resolves.toBeUndefined();
      expect(connectedAccountService.single).not.toHaveBeenCalled();
    });

    test('passes for a user with a password, who confirms the link with it', async () => {
      await expect(
        service.checkEmailVerified(
          user({ passwordHash: 'hash' }),
          AuthSource.OAuth2Microsoft,
          info(false)
        )
      ).resolves.toBeUndefined();
    });

    test('passes for a provider account already linked to the user', async () => {
      connectedAccountService.single.mockResolvedValue({ id: 3, userId: 1 });

      await expect(
        service.checkEmailVerified(user(), AuthSource.OAuth2Microsoft, info())
      ).resolves.toBeUndefined();
    });

    test('rejects an unverified address of a user without a password', async () => {
      await expect(
        service.checkEmailVerified(
          user(),
          AuthSource.OAuth2Microsoft,
          info(false)
        )
      ).rejects.toMatchObject({
        code: ErrorCode.OAuth2EmailUnverified,
        details: { provider: AuthSource.OAuth2Microsoft }
      });
    });

    test('rejects it when the provider account is linked to another user', async () => {
      connectedAccountService.single.mockResolvedValue({ id: 3, userId: 99 });

      await expect(
        service.checkEmailVerified(user(), AuthSource.OAuth2Gitlab, info())
      ).rejects.toMatchObject({ code: ErrorCode.OAuth2EmailUnverified });
    });

    test('rejects it when there is no link table to remember a link', async () => {
      await expect(
        serviceWithoutConnectedAccounts().checkEmailVerified(
          user(),
          AuthSource.OAuth2Gitlab,
          info(false)
        )
      ).rejects.toMatchObject({ code: ErrorCode.OAuth2EmailUnverified });
    });
  });

  describe('findConnectedAccount', () => {
    test('returns null when connected accounts are not tracked', async () => {
      await expect(
        serviceWithoutConnectedAccounts().findConnectedAccount(
          AuthSource.OAuth2Google,
          '42'
        )
      ).resolves.toBeNull();
    });

    test('queries the resource service by provider and account id', async () => {
      connectedAccountService.single.mockResolvedValue({ id: 3 });

      await expect(
        service.findConnectedAccount(AuthSource.OAuth2Google, '42')
      ).resolves.toEqual({ id: 3 });
      expect(connectedAccountService.single).toHaveBeenCalledWith({
        provider: AuthSource.OAuth2Google,
        providerAccountId: '42'
      });
    });

    test('wraps a lookup failure into a server error', async () => {
      connectedAccountService.single.mockRejectedValue(
        prismaError('P2010', 'db down')
      );

      await expect(
        service.findConnectedAccount(AuthSource.OAuth2Google, '42')
      ).rejects.toBeInstanceOf(DatabaseError);
    });
  });

  describe('linkConnectedAccount', () => {
    test('does nothing when connected accounts are not tracked', async () => {
      await expect(
        serviceWithoutConnectedAccounts().linkConnectedAccount(
          user(),
          AuthSource.OAuth2Google,
          '42'
        )
      ).resolves.toBeUndefined();
      expect(connectedAccountService.create).not.toHaveBeenCalled();
    });

    test('creates the link on the first sign-in', async () => {
      await service.linkConnectedAccount(
        user(),
        AuthSource.OAuth2Google,
        '42',
        'profile email'
      );

      expect(connectedAccountService.create).toHaveBeenCalledWith({
        provider: AuthSource.OAuth2Google,
        providerAccountId: '42',
        scope: 'profile email',
        lastLoginAt: expect.any(Date),
        user: { id: 1 }
      });
    });

    test('refreshes an existing link instead of duplicating it', async () => {
      connectedAccountService.single.mockResolvedValue({ id: 3, userId: 1 });

      await service.linkConnectedAccount(
        user(),
        AuthSource.OAuth2Google,
        '42',
        'profile'
      );

      expect(connectedAccountService.create).not.toHaveBeenCalled();
      expect(connectedAccountService.update).toHaveBeenCalledWith(3, {
        scope: 'profile',
        lastLoginAt: expect.any(Date)
      });
    });

    test('refuses to move a provider account to another user', async () => {
      connectedAccountService.single.mockResolvedValue({ id: 3, userId: 99 });

      await expect(
        service.linkConnectedAccount(user(), AuthSource.OAuth2Google, '42')
      ).rejects.toMatchObject({
        code: ErrorCode.OAuth2AccountConflict,
        message: expect.stringContaining('already linked to another user')
      });
      expect(connectedAccountService.create).not.toHaveBeenCalled();
      expect(connectedAccountService.update).not.toHaveBeenCalled();
    });

    test('accepts a link a concurrent sign-in of the same user created first', async () => {
      connectedAccountService.single
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 3, userId: 1 });
      connectedAccountService.create.mockRejectedValue(
        new DatabaseError(
          ErrorCode.DatabaseUniqueViolation,
          'ConnectedAccount create error',
          { fields: ['provider', 'providerAccountId'] }
        )
      );

      await expect(
        service.linkConnectedAccount(user(), AuthSource.OAuth2Google, '42')
      ).resolves.toBeUndefined();
    });

    test('refuses a link a concurrent sign-in of another user created first', async () => {
      connectedAccountService.single
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 3, userId: 99 });
      connectedAccountService.create.mockRejectedValue(
        new DatabaseError(
          ErrorCode.DatabaseUniqueViolation,
          'ConnectedAccount create error',
          { fields: ['provider', 'providerAccountId'] }
        )
      );

      await expect(
        service.linkConnectedAccount(user(), AuthSource.OAuth2Google, '42')
      ).rejects.toMatchObject({ code: ErrorCode.OAuth2AccountConflict });
    });

    test('fails when the link cannot be created and none exists', async () => {
      connectedAccountService.create.mockRejectedValue(
        prismaError('P2010', 'db down')
      );

      await expect(
        service.linkConnectedAccount(user(), AuthSource.OAuth2Google, '42')
      ).rejects.toMatchObject({ code: ErrorCode.DatabaseOperationFailed });
    });
  });

  describe('unlinkConnectedAccounts', () => {
    const accounts = [
      { id: 1, provider: AuthSource.OAuth2Google, providerAccountId: '42' },
      { id: 2, provider: AuthSource.OAuth2Microsoft, providerAccountId: '42' },
      { id: 3, provider: AuthSource.OAuth2Google, providerAccountId: '7' }
    ];

    beforeEach(() => {
      connectedAccountService.client = {
        findMany: jest.fn().mockResolvedValue(accounts)
      };
      connectedAccountService.delete = jest.fn().mockResolvedValue({});
      service = new OAuth2Service();
    });

    test('unlinks the provider accounts of a user but the one kept', async () => {
      await expect(
        service.unlinkConnectedAccounts(user(), {
          source: AuthSource.OAuth2Google,
          providerAccountId: '42'
        })
      ).resolves.toBe(2);

      expect(connectedAccountService.client.findMany).toHaveBeenCalledWith({
        where: { userId: 1 }
      });
      expect(connectedAccountService.delete.mock.calls).toEqual([[2], [3]]);
    });

    test('unlinks every provider account without one kept', async () => {
      await expect(service.unlinkConnectedAccounts(user())).resolves.toBe(3);
    });

    test('fails on an error of the database', async () => {
      connectedAccountService.client.findMany.mockRejectedValue(
        prismaError('P2010', 'db down')
      );

      await expect(
        service.unlinkConnectedAccounts(user())
      ).rejects.toMatchObject({ code: ErrorCode.DatabaseOperationFailed });
    });

    test('does nothing without the connected accounts', async () => {
      context.resource.services.delete('ConnectedAccount');
      service = new OAuth2Service();

      await expect(service.unlinkConnectedAccounts(user())).resolves.toBe(0);
    });
  });
});
