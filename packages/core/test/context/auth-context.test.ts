import { AuthSource, AuthType, AuthUser } from '@appweaver/common';
import {
  allTenantsAccess,
  arePoliciesSkipped,
  currentApiKey,
  currentAuthSource,
  currentAuthType,
  currentAuthUser,
  currentTenantId,
  isSystemCall,
  runAs,
  runAsSystem,
  runInAuthContext,
  runInTenant,
  setAuthContext,
  withoutPolicies
} from '../../context/auth-context';

const user: AuthUser = { id: 1, email: 'user@test.com', roles: [] };

describe('auth-context', () => {
  describe('currentAuthUser', () => {
    test('is undefined outside of an auth context', () => {
      expect(currentAuthUser()).toBeUndefined();
      expect(currentAuthType()).toBeUndefined();
      expect(currentAuthSource()).toBeUndefined();
      expect(currentApiKey()).toBeUndefined();
    });
  });

  describe('currentTenantId', () => {
    test('returns the tenant of the user of the call', () => {
      runAs({ ...user, tenantId: 3 }, () => {
        expect(currentTenantId()).toBe(3);
      });
    });

    test('returns null without a user or for a user without a tenant', () => {
      expect(currentTenantId()).toBeNull();
      runAs(null, () => expect(currentTenantId()).toBeNull());
      runAs(user, () => expect(currentTenantId()).toBeNull());
    });

    test('returns the tenant the call acts in before the tenant of its user', () => {
      runAs({ ...user, tenantId: 3 }, () => {
        setAuthContext({ tenantId: 5 });
        expect(currentTenantId()).toBe(5);
      });
      runAs(user, () => expect(currentTenantId()).toBe(7), { tenantId: 7 });
    });
  });

  describe('allTenantsAccess', () => {
    test('asks once per call and keeps the answer', () => {
      const check = jest.fn(() => true);

      runAs(user, () => {
        expect(allTenantsAccess()).toBe(false);
        expect(allTenantsAccess(check)).toBe(true);
        expect(allTenantsAccess(check)).toBe(true);
        expect(allTenantsAccess()).toBe(true);
      });

      expect(check).toHaveBeenCalledTimes(1);
      expect(check).toHaveBeenCalledWith(user);
    });

    test('grants the access for true only', () => {
      for (const answer of [
        false,
        undefined,
        1,
        'yes',
        Promise.resolve(true)
      ]) {
        runAs(user, () => {
          expect(allTenantsAccess(() => answer)).toBe(false);
        });
      }
    });

    test('is false without a user and outside of an auth context', () => {
      const check = jest.fn(() => true);

      expect(allTenantsAccess(check)).toBe(false);
      runAs(null, () => expect(allTenantsAccess(check)).toBe(false));
      expect(check).not.toHaveBeenCalled();
    });

    test('is false while the call acts in a tenant', () => {
      runAs(user, () => {
        expect(allTenantsAccess(() => true)).toBe(true);
        setAuthContext({ tenantId: 5 });
        expect(allTenantsAccess(() => true)).toBe(false);
      });
    });

    test('asks again for another user of the call', () => {
      runInAuthContext(() => {
        setAuthContext({ authUser: user });
        expect(allTenantsAccess(() => false)).toBe(false);
        setAuthContext({ authUser: { ...user, id: 2 } });
        expect(allTenantsAccess(() => true)).toBe(true);
      });
    });
  });

  describe('runInTenant', () => {
    test('runs the function as a user of the tenant', () => {
      runAs({ ...user, tenantId: 3 }, () => {
        expect(allTenantsAccess(() => true)).toBe(true);

        runInTenant(5, () => {
          expect(currentTenantId()).toBe(5);
          expect(currentAuthUser()?.id).toBe(1);
          expect(allTenantsAccess(() => true)).toBe(false);
        });

        expect(currentTenantId()).toBe(3);
        expect(allTenantsAccess()).toBe(true);
      });
    });

    test('runs the function as it is outside of an auth context', () => {
      expect(runInTenant(5, () => currentTenantId())).toBeNull();
    });
  });

  describe('isSystemCall', () => {
    test("is true for the application's own calls, outside of an auth context", () => {
      expect(isSystemCall()).toBe(true);
    });

    test('is false in a request and in a call run as a user or anonymously', () => {
      expect(runInAuthContext(() => isSystemCall())).toBe(false);
      expect(runAs(user, () => isSystemCall())).toBe(false);
      expect(runAs(null, () => isSystemCall())).toBe(false);
    });
  });

  describe('runInAuthContext', () => {
    test('starts without an authenticated user', () => {
      runInAuthContext(() => {
        expect(currentAuthUser()).toBeNull();
        expect(currentAuthType()).toBeNull();
      });
    });

    test('keeps the user set later in the same context, across awaits', async () => {
      await runInAuthContext(async () => {
        setAuthContext({
          authUser: user,
          authType: AuthType.ApiKey,
          authSource: AuthSource.ApiKey,
          apiKey: { id: 7 }
        });
        await new Promise((resolve) => setImmediate(resolve));

        expect(currentAuthUser()).toBe(user);
        expect(currentAuthType()).toBe(AuthType.ApiKey);
        expect(currentAuthSource()).toBe(AuthSource.ApiKey);
        expect(currentApiKey()).toEqual({ id: 7 });
      });
    });

    test('isolates the users of concurrent contexts', async () => {
      const other: AuthUser = { ...user, id: 2 };
      const read = (authUser: AuthUser) =>
        runInAuthContext(async () => {
          setAuthContext({ authUser });
          await new Promise((resolve) => setTimeout(resolve, 5));
          return currentAuthUser();
        });

      await expect(Promise.all([read(user), read(other)])).resolves.toEqual([
        user,
        other
      ]);
    });
  });

  describe('setAuthContext', () => {
    test('sets nothing outside of an auth context', () => {
      setAuthContext({ authUser: user });

      expect(currentAuthUser()).toBeUndefined();
    });
  });

  describe('runAs', () => {
    test('runs a function as the given user', async () => {
      const result = await runAs(
        user,
        async () => {
          await new Promise((resolve) => setImmediate(resolve));
          return [currentAuthUser(), currentAuthType()];
        },
        { authType: AuthType.Jwt }
      );

      expect(result).toEqual([user, AuthType.Jwt]);
    });

    test('restores the previous context after the function', () => {
      runInAuthContext(() => {
        setAuthContext({ authUser: user });

        runAs(null, () => expect(currentAuthUser()).toBeNull());

        expect(currentAuthUser()).toBe(user);
      });
    });
  });

  describe('withoutPolicies', () => {
    test('is ended by a call run as a user or in a request inside it', async () => {
      const skipped = await runAs(user, () =>
        withoutPolicies(async () => [
          arePoliciesSkipped(),
          await runAs(user, async () => arePoliciesSkipped()),
          runAs(null, () => arePoliciesSkipped()),
          runInAuthContext(() => arePoliciesSkipped())
        ])
      );

      expect(skipped).toEqual([true, false, false, false]);
    });
  });

  describe('runAsSystem', () => {
    test('runs a function as the application, outside of the auth context', async () => {
      const seen = await runAs(user, () =>
        runAsSystem(async () => {
          await Promise.resolve();
          return [isSystemCall(), currentAuthUser(), arePoliciesSkipped()];
        })
      );

      expect(seen).toEqual([true, undefined, true]);
      expect(runAs(user, () => runAsSystem(() => 42))).toBe(42);
    });
  });
});
