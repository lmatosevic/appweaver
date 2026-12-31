/** The user a session belongs to, and the device it was started on. */
export type SessionOwner = {
  /** The ID of the user, as a string */
  userId: string;
  /** What tells the device apart in the list of the sessions, i.e. the user agent of the sign-in */
  label?: string | null;
};

/** A session as the list of the sessions of its user shows it. */
export type SessionInfo = {
  id: string;
  userId: string;
  label: string | null;
  createdAt: Date;
  /** When the session was started or last updated, i.e. by a refresh of its tokens */
  usedAt: Date;
  expiresAt: Date;
};

/**
 * The sessions of the refresh tokens, each with the state its tokens are checked against, kept in the `Memory`
 * provider (`memory`) or in the database (`database`).
 */
export abstract class SessionStore {
  /**
   * Starts a session.
   *
   * @param {string} id - The ID of the session.
   * @param {Object} state - The state of the session.
   * @param {number} ttl - The time the session lives without an update, in milliseconds.
   * @param {SessionOwner} owner - The user the session belongs to, and the label of its device.
   */
  abstract start<T = any>(
    id: string,
    state: T,
    ttl: number,
    owner: SessionOwner
  ): Promise<void>;

  /**
   * Replaces the state of a session with the one `update` returns for it, or ends the session when it returns none.
   * Concurrent updates of a session never read the same state: each gets the one the update before it left, so
   * `update` may run more than once. An error it throws leaves the session as it is.
   *
   * @param {string} id - The ID of the session.
   * @param {number} ttl - The time the session lives from the update, in milliseconds.
   * @param {(state: Object | null) => Object | undefined} update - Returns the next state of the session for its
   * current one, which is `null` for a session that ended or expired: it stays ended, whatever is returned.
   */
  abstract update<T = any>(
    id: string,
    ttl: number,
    update: (state: T | null) => T | undefined
  ): Promise<void>;

  /**
   * Lists the sessions of a user that neither ended nor expired, the last used first.
   *
   * @param {string} userId - The ID of the user.
   * @return {Promise<SessionInfo[]>} The sessions, without their state.
   */
  abstract list(userId: string): Promise<SessionInfo[]>;

  /**
   * Ends a session of a user.
   *
   * @param {string} id - The ID of the session.
   * @param {string} userId - The ID of the user, whose session it must be.
   * @return {Promise<boolean>} Whether the user had the session.
   */
  abstract end(id: string, userId: string): Promise<boolean>;

  /**
   * Ends the sessions of a user.
   *
   * @param {string} userId - The ID of the user.
   * @param {string} [exceptId] - The ID of a session to keep, i.e. the one of the request.
   * @return {Promise<number>} The number of sessions ended.
   */
  abstract endAll(userId: string, exceptId?: string): Promise<number>;
}
