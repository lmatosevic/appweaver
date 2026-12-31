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
   */
  abstract start<T = any>(id: string, state: T, ttl: number): Promise<void>;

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
}
