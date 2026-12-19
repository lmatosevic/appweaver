import {
  AuthSource,
  AuthUser,
  CONFIG,
  RESOURCE_NAME,
  RESOURCE_SERVICE_TYPE,
  RESOURCE_TYPE
} from '@appweaver/common';
import { context } from '@appweaver/core/internal';
import {
  dismissChangedIdentifiers,
  isSameEmail,
  onAuthIdentifierChange,
  resetChangedIdentifiers
} from '@appweaver/data';
import { prismaError, resetContext } from '@appweaver/testing';

type Client = Record<string, jest.Mock>;

describe('identifier-change', () => {
  let clients: Record<string, Client>;

  /** Defines the service of a model of the auth data, with a client recording its calls. */
  const addService = (name: string, client: Client = {}): Client => {
    clients[name] = {
      findUnique: jest.fn().mockResolvedValue(null),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      count: jest.fn().mockResolvedValue(0),
      ...client
    };
    context.resource.services.set(name, {
      modelName: name,
      client: clients[name],
      [RESOURCE_TYPE]: RESOURCE_SERVICE_TYPE,
      [RESOURCE_NAME]: name,
      [CONFIG]: {}
    } as any);
    return clients[name];
  };

  const user = (overrides: Partial<AuthUser> = {}) =>
    ({
      id: 1,
      email: 'alice@example.com',
      phone: '+385911234567',
      ...overrides
    }) as AuthUser;

  beforeEach(() => {
    resetContext();
    clients = {};
    addService('User', {
      findUnique: jest.fn().mockResolvedValue({
        email: 'Alice@example.com',
        phone: '+385911234567'
      })
    });
    addService('TwoFactorMethod');
    addService('TwoFactorRecoveryCode');
    addService('TrustedDevice');
    addService('ConnectedAccount');
  });

  afterAll(() => {
    resetContext();
  });

  describe('isSameEmail', () => {
    test('compares the addresses without their letter case', () => {
      expect(isSameEmail('Alice@Example.com', 'alice@example.COM')).toBe(true);
      expect(isSameEmail('alice@example.com', 'bob@example.com')).toBe(false);
    });

    test('matches no missing address', () => {
      expect(isSameEmail(undefined, undefined)).toBe(false);
      expect(isSameEmail(null, 'alice@example.com')).toBe(false);
    });
  });

  describe('resetChangedIdentifiers', () => {
    test('marks a changed email as not verified and signs the user out', async () => {
      const data: Partial<AuthUser> = { email: 'mallory@example.com' };

      await resetChangedIdentifiers('User', 1, data);

      expect(data).toEqual({
        email: 'mallory@example.com',
        verifiedEmail: false,
        logoutAt: expect.any(Date)
      });
      expect(clients.User.findUnique).toHaveBeenCalledWith({
        where: { id: 1 },
        select: { email: true, phone: true }
      });
    });

    test('keeps the verification and the sessions of the same email, in any letter case', async () => {
      const data: Partial<AuthUser> = { email: 'ALICE@example.com' };

      await resetChangedIdentifiers('User', 1, data);

      expect(data).toEqual({ email: 'ALICE@example.com' });
    });

    test('keeps the verification and the logout a write sets itself', async () => {
      const logoutAt = new Date(0);
      const data: Partial<AuthUser> = {
        email: 'new@example.com',
        verifiedEmail: true,
        logoutAt
      };

      await resetChangedIdentifiers('User', 1, data);

      expect(data).toEqual({
        email: 'new@example.com',
        verifiedEmail: true,
        logoutAt
      });
    });

    test('marks a changed phone as not verified, keeping the sessions', async () => {
      const data: Partial<AuthUser> = { phone: '+385910000000' };

      await resetChangedIdentifiers('User', 1, data);

      expect(data).toEqual({ phone: '+385910000000', verifiedPhone: false });
    });

    test('marks a removed phone as not verified', async () => {
      const data: Partial<AuthUser> = { phone: null };

      await resetChangedIdentifiers('User', 1, data);

      expect(data.verifiedPhone).toBe(false);
    });

    test('keeps the verification of the same phone, and the one a write sets itself', async () => {
      const same: Partial<AuthUser> = { phone: '+385911234567' };
      const verified: Partial<AuthUser> = {
        phone: '+385910000000',
        verifiedPhone: true
      };

      await resetChangedIdentifiers('User', 1, same);
      await resetChangedIdentifiers('User', 1, verified);

      expect(same.verifiedPhone).toBeUndefined();
      expect(verified.verifiedPhone).toBe(true);
    });

    test('takes no phone for the one of a user who has none', async () => {
      clients.User.findUnique.mockResolvedValue({
        email: 'alice@example.com',
        phone: null
      });
      const data: Partial<AuthUser> = { phone: null };

      await resetChangedIdentifiers('User', 1, data);

      expect(data.verifiedPhone).toBeUndefined();
    });

    test('reads nothing for a write of neither, and changes nothing for a missing user', async () => {
      const other = { name: 'Alice' } as Partial<AuthUser>;
      await resetChangedIdentifiers('User', 1, other);
      expect(clients.User.findUnique).not.toHaveBeenCalled();

      clients.User.findUnique.mockResolvedValue(null);
      const data: Partial<AuthUser> = { email: 'new@example.com' };
      await resetChangedIdentifiers('User', 1, data);

      expect(data).toEqual({ email: 'new@example.com' });
    });
  });

  describe('dismissChangedIdentifiers', () => {
    test('removes the email method, the devices and the OAuth2 accounts of a changed email', async () => {
      clients.TwoFactorMethod.deleteMany.mockResolvedValue({ count: 1 });
      clients.TwoFactorMethod.count.mockResolvedValue(1);

      await dismissChangedIdentifiers(
        'User',
        user({ email: 'mallory@example.com' }),
        user()
      );

      expect(clients.TwoFactorMethod.deleteMany).toHaveBeenCalledWith({
        where: { userId: 1, type: { in: ['Email'] } }
      });
      expect(clients.TwoFactorMethod.count).toHaveBeenCalledWith({
        where: { userId: 1, confirmedAt: { not: null } }
      });
      expect(clients.TwoFactorRecoveryCode.deleteMany).not.toHaveBeenCalled();
      expect(clients.TrustedDevice.deleteMany).toHaveBeenCalledWith({
        where: { userId: 1 }
      });
      const { where } = clients.ConnectedAccount.deleteMany.mock.calls[0][0];
      expect(where.userId).toBe(1);
      expect(where.provider.in).toContain(AuthSource.OAuth2Google);
      expect(where.provider.in).not.toContain(AuthSource.Wallet);
      expect(where.provider.in).not.toContain(AuthSource.Password);
    });

    test('removes the SMS method and the devices of a changed phone, keeping the accounts', async () => {
      await dismissChangedIdentifiers(
        'User',
        user({ phone: '+385910000000' }),
        user()
      );

      expect(clients.TwoFactorMethod.deleteMany).toHaveBeenCalledWith({
        where: { userId: 1, type: { in: ['Sms'] } }
      });
      expect(clients.TwoFactorMethod.count).not.toHaveBeenCalled();
      expect(clients.TrustedDevice.deleteMany).toHaveBeenCalled();
      expect(clients.ConnectedAccount.deleteMany).not.toHaveBeenCalled();
    });

    test('removes both methods when both changed, and the recovery codes with the last method', async () => {
      clients.TwoFactorMethod.deleteMany.mockResolvedValue({ count: 2 });

      await dismissChangedIdentifiers(
        'User',
        user({ email: 'mallory@example.com', phone: null }),
        user()
      );

      expect(clients.TwoFactorMethod.deleteMany).toHaveBeenCalledWith({
        where: { userId: 1, type: { in: ['Email', 'Sms'] } }
      });
      expect(clients.TwoFactorRecoveryCode.deleteMany).toHaveBeenCalledWith({
        where: { userId: 1 }
      });
    });

    test('dismisses nothing when neither changed, letter case aside', async () => {
      const listener = jest.fn();
      onAuthIdentifierChange(listener);

      await dismissChangedIdentifiers(
        'User',
        user({ email: 'ALICE@example.com', phone: undefined }),
        user({ phone: null })
      );

      expect(clients.TwoFactorMethod.deleteMany).not.toHaveBeenCalled();
      expect(clients.TrustedDevice.deleteMany).not.toHaveBeenCalled();
      expect(listener).not.toHaveBeenCalled();
    });

    test('skips the models the application does not have', async () => {
      for (const name of [
        'TwoFactorMethod',
        'TwoFactorRecoveryCode',
        'TrustedDevice',
        'ConnectedAccount'
      ]) {
        context.resource.services.delete(name);
      }

      await expect(
        dismissChangedIdentifiers(
          'User',
          user({ email: 'mallory@example.com' }),
          user()
        )
      ).resolves.toBeUndefined();
    });

    test('calls the listeners after the removals and waits for them', async () => {
      const order: string[] = [];
      clients.TrustedDevice.deleteMany.mockImplementation(async () => {
        order.push('devices');
        return { count: 0 };
      });
      onAuthIdentifierChange(async (change) => {
        await Promise.resolve();
        order.push(`listener:${change.email}:${change.phone}`);
      });
      const previous = user();
      const authUser = user({ email: 'mallory@example.com' });

      await dismissChangedIdentifiers('User', authUser, previous);

      expect(order).toEqual(['devices', 'listener:true:false']);
    });

    test('wraps a database error of a removal', async () => {
      clients.TrustedDevice.deleteMany.mockRejectedValue(prismaError('P2028'));

      await expect(
        dismissChangedIdentifiers(
          'User',
          user({ email: 'mallory@example.com' }),
          user()
        )
      ).rejects.toMatchObject({ code: expect.stringMatching(/^DATABASE_/) });
    });
  });
});
