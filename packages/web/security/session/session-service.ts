import {
  AuthError,
  AuthUser,
  createLogger,
  ErrorCode,
  SessionStore
} from '@appweaver/common';
import { inject } from '@appweaver/core';
import { jwtConfig } from '../security-config';

const logger = createLogger('security');

/** A session of a user, as its list shows it. */
export type UserSession = {
  id: string;
  /** From the user agent of the sign-in that started it */
  label: string | null;
  createdAt: Date;
  /** When the session was started or its tokens were last refreshed */
  usedAt: Date;
  expiresAt: Date;
  /** Whether it is the session of the request listing them */
  current: boolean;
};

/**
 * The sessions of a user, one for each sign-in, kept in the `SessionStore` until their refresh token expires, is used
 * again, or the session is ended. Ending a session refuses its refresh token at once, while its access token is
 * accepted until it expires (`security.jwt.expiresIn`), except here, where an ended session neither sees nor ends the
 * others: a logout of the user (`AuthService.logout`) refuses every token at once.
 */
export class SessionService {
  /**
   * Whether the sessions are kept, which they are not with `security.sessionStore.provider: none`, nor without
   * refresh tokens (`security.jwt.refreshEnabled`).
   *
   * @return {boolean} Whether a session store is provided, and the refresh tokens it tracks are issued.
   */
  public enabled(): boolean {
    return (
      jwtConfig.REFRESH_ENABLED && inject(SessionStore, false) !== undefined
    );
  }

  /**
   * Lists the sessions of a user, the last used first.
   *
   * @param {AuthUser} authUser - The user.
   * @param {string} [currentId] - The ID of the session of the request, marked as the current one.
   * @return {Promise<UserSession[]>} The sessions.
   * @throws {AuthError} `AUTH_INVALID_TOKEN` when the session of the request ended.
   */
  public async list(
    authUser: AuthUser,
    currentId?: string
  ): Promise<UserSession[]> {
    const store = inject(SessionStore, false);
    if (!store) {
      return [];
    }
    const sessions = await store.list(String(authUser.id));
    // The tokens of a session started before the last logout are refused, whatever set it
    const logoutAt = authUser.logoutAt
      ? new Date(authUser.logoutAt).getTime()
      : 0;
    const live = sessions.filter(
      ({ createdAt }) => createdAt.getTime() >= logoutAt
    );
    if (currentId !== undefined && !live.some(({ id }) => id === currentId)) {
      throw new AuthError(
        ErrorCode.AuthInvalidToken,
        'The session of the token ended'
      );
    }
    return live.map(({ id, label, createdAt, usedAt, expiresAt }) => ({
      id,
      label,
      createdAt,
      usedAt,
      expiresAt,
      current: id === currentId
    }));
  }

  /**
   * Ends a session of a user, whose refresh token is refused from then on.
   *
   * @param {AuthUser} authUser - The user.
   * @param {string} id - The ID of the session.
   * @param {string} [currentId] - The ID of the session of the request.
   * @return {Promise<boolean>} Whether the user had the session.
   * @throws {AuthError} `AUTH_INVALID_TOKEN` when the session of the request ended.
   */
  public async end(
    authUser: AuthUser,
    id: string,
    currentId?: string
  ): Promise<boolean> {
    await this.list(authUser, currentId);
    const ended =
      (await inject(SessionStore, false)?.end(id, String(authUser.id))) ??
      false;
    if (ended) {
      logger.debug({ id: authUser.id }, 'Session ended');
    }
    return ended;
  }

  /**
   * Ends every session of a user but the one of the request.
   *
   * @param {AuthUser} authUser - The user.
   * @param {string} [currentId] - The ID of the session of the request, which is kept.
   * @return {Promise<number>} The number of sessions ended.
   * @throws {AuthError} `AUTH_INVALID_TOKEN` when the session of the request ended.
   */
  public async endOthers(
    authUser: AuthUser,
    currentId?: string
  ): Promise<number> {
    await this.list(authUser, currentId);
    const count =
      (await inject(SessionStore, false)?.endAll(
        String(authUser.id),
        currentId
      )) ?? 0;
    if (count > 0) {
      logger.debug({ id: authUser.id, count }, 'Sessions ended');
    }
    return count;
  }
}
