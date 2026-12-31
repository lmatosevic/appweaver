import {
  AuthUser,
  configOverrides,
  ErrorCode,
  SessionStore
} from '@appweaver/common';
import { define } from '@appweaver/core';
import { resetContext } from '@appweaver/testing';
import { SessionService } from '../../../security/session/session-service';

describe('session-service', () => {
  const user = (data: Partial<AuthUser> = {}) =>
    ({ id: 7, email: 'user@test.com', ...data }) as AuthUser;

  const session = (id: string, createdAt: string) => ({
    id,
    userId: '7',
    label: 'Firefox',
    createdAt: new Date(createdAt),
    usedAt: new Date(createdAt),
    expiresAt: new Date('2026-12-31T00:00:00.000Z')
  });

  let store: Record<string, jest.Mock>;
  let service: SessionService;

  beforeEach(() => {
    resetContext();
    store = {
      list: jest
        .fn()
        .mockResolvedValue([
          session('sid-2', '2026-12-02T00:00:00.000Z'),
          session('sid-1', '2026-12-01T00:00:00.000Z')
        ]),
      end: jest.fn().mockResolvedValue(true),
      endAll: jest.fn().mockResolvedValue(2)
    };
    define(store, SessionStore);
    service = new SessionService();
  });

  afterAll(() => {
    resetContext();
  });

  describe('enabled', () => {
    test('is enabled with a session store only', () => {
      expect(service.enabled()).toBe(true);

      resetContext();

      expect(service.enabled()).toBe(false);
    });

    test('is disabled without refresh tokens, which the sessions track', () => {
      configOverrides.SECURITY_JWT_REFRESH_ENABLED = false;

      expect(service.enabled()).toBe(false);

      delete configOverrides.SECURITY_JWT_REFRESH_ENABLED;
    });
  });

  describe('list', () => {
    test('lists the sessions of the user, marking the one of the request', async () => {
      const sessions = await service.list(user(), 'sid-1');

      expect(store.list).toHaveBeenCalledWith('7');
      expect(sessions).toEqual([
        {
          id: 'sid-2',
          label: 'Firefox',
          createdAt: new Date('2026-12-02T00:00:00.000Z'),
          usedAt: new Date('2026-12-02T00:00:00.000Z'),
          expiresAt: new Date('2026-12-31T00:00:00.000Z'),
          current: false
        },
        expect.objectContaining({ id: 'sid-1', current: true })
      ]);
    });

    test('leaves out the sessions started before the last logout of the user', async () => {
      const sessions = await service.list(
        user({ logoutAt: new Date('2026-12-02T00:00:00.000Z') })
      );

      // The session started in the millisecond of the logout is the one started after it
      expect(sessions.map(({ id }) => id)).toEqual(['sid-2']);
    });

    test('lists nothing without a session store', async () => {
      resetContext();

      await expect(service.list(user(), 'sid-1')).resolves.toEqual([]);
    });

    test('refuses the tokens of a session that ended, or started before the last logout', async () => {
      const ended = { code: ErrorCode.AuthInvalidToken };

      await expect(service.list(user(), 'sid-9')).rejects.toMatchObject(ended);
      await expect(
        service.list(
          user({ logoutAt: new Date('2026-12-02T00:00:00.000Z') }),
          'sid-1'
        )
      ).rejects.toMatchObject(ended);
    });
  });

  describe('end', () => {
    test('ends a session of the user', async () => {
      await expect(service.end(user(), 'sid-1')).resolves.toBe(true);

      expect(store.end).toHaveBeenCalledWith('sid-1', '7');
    });

    test('ends no session the user does not have, or without a session store', async () => {
      store.end.mockResolvedValue(false);
      await expect(service.end(user(), 'sid-9')).resolves.toBe(false);

      resetContext();
      await expect(service.end(user(), 'sid-1')).resolves.toBe(false);
    });

    test('ends no session for the tokens of a session that ended', async () => {
      await expect(service.end(user(), 'sid-1', 'sid-9')).rejects.toMatchObject(
        { code: ErrorCode.AuthInvalidToken }
      );

      expect(store.end).not.toHaveBeenCalled();
    });
  });

  describe('endOthers', () => {
    test('ends every session of the user but the one of the request', async () => {
      await expect(service.endOthers(user(), 'sid-1')).resolves.toBe(2);

      expect(store.endAll).toHaveBeenCalledWith('7', 'sid-1');
    });

    test('ends nothing without another session, or without a session store', async () => {
      store.endAll.mockResolvedValue(0);
      await expect(service.endOthers(user())).resolves.toBe(0);

      resetContext();
      await expect(service.endOthers(user(), 'sid-1')).resolves.toBe(0);
    });

    test('ends no session for the tokens of a session that ended, which would keep none', async () => {
      await expect(service.endOthers(user(), 'sid-9')).rejects.toMatchObject({
        code: ErrorCode.AuthInvalidToken
      });

      expect(store.endAll).not.toHaveBeenCalled();
    });
  });
});
