import { BaseModule, RawModuleClient } from './base-module';
import { BaseClientInterface } from '../base-client-interface';
import { AUTH_OPERATIONS, AUTH_TYPES } from '../../constants';
import { RequestOptions } from '../../types/http';

export type AuthType = Record<(typeof AUTH_TYPES)[number], unknown>;

export type AuthInterface = {
  [K in keyof typeof AUTH_OPERATIONS]: (...args: any[]) => Promise<any>;
};

export class AuthClient<Auth extends AuthType>
  extends BaseModule
  implements AuthInterface
{
  constructor(
    client: BaseClientInterface,
    public readonly basePath: string
  ) {
    super(client);
  }

  /**
   * The same operations, each resolving to `{ data, error, response }` instead of its data, and not throwing for an
   * error response. Use it to read the status or the headers of a response, or to handle an error inline.
   *
   * @example
   * const { data, error, response } = await client.auth.raw.login({ email, password });
   */
  public get raw(): RawModuleClient<AuthClient<Auth>, AuthInterface> {
    return this.rawClient();
  }

  /**
   * Authenticates a user with the provided credentials.
   *
   * @param {Object} request - The login payload (e.g., email and password).
   * @param {RequestOptions} options - Additional request options.
   * @return An authentication response containing tokens and session info.
   */
  public async login(
    request: Auth['loginRequest'],
    options: RequestOptions = {}
  ): Promise<Auth['authenticationResponse']> {
    return this.sendRequest('post', `${this.basePath}/login`, {
      ...options,
      body: request
    });
  }

  /**
   * Logs out the currently authenticated user and invalidates the session.
   *
   * @param {RequestOptions} options - Additional request options.
   * @return The logout response from the server.
   */
  public async logout(
    options: RequestOptions = {}
  ): Promise<Auth['logoutResponse']> {
    return this.sendRequest('post', `${this.basePath}/logout`, options);
  }

  /**
   * Refreshes the current authentication session and issues new tokens.
   *
   * @param {RequestOptions} options - Additional request options.
   * @return A fresh authentication response with updated tokens.
   */
  public async refresh(
    options: RequestOptions = {}
  ): Promise<Auth['authenticationResponse']> {
    return this.sendRequest('post', `${this.basePath}/refresh`, options);
  }

  /**
   * Changes the authenticated user's password.
   *
   * @param {Object} request - The change-password payload (e.g., current and new password).
   * @param {RequestOptions} options - Additional request options.
   * @return An updated authentication response after the password change.
   */
  public async changePassword(
    request: Auth['changePasswordRequest'],
    options: RequestOptions = {}
  ): Promise<Auth['authenticationResponse']> {
    return this.sendRequest('post', `${this.basePath}/change-password`, {
      ...options,
      body: request
    });
  }

  /**
   * Exchanges a third-party or external token for an application authentication token.
   *
   * @param {Object} request - The token exchange payload (e.g., an OAuth code or external token).
   * @param {RequestOptions} options - Additional request options.
   * @return An authentication response containing the issued application tokens.
   */
  public async exchangeToken(
    request: Auth['exchangeTokenRequest'],
    options: RequestOptions = {}
  ): Promise<Auth['authenticationResponse']> {
    return this.sendRequest('post', `${this.basePath}/exchange-token`, {
      ...options,
      body: request
    });
  }

  /**
   * Retrieves the identity of the currently authenticated user.
   *
   * @param {RequestOptions} options - Additional request options.
   * @return The identity object for the authenticated user.
   */
  public async me(options: RequestOptions = {}): Promise<Auth['identity']> {
    return this.sendRequest('get', `${this.basePath}/me`, options);
  }

  /**
   * Lists the sessions of the signed-in user, one for each sign-in whose refresh token is still valid.
   *
   * @param {RequestOptions} options - Additional request options.
   * @return The sessions, the last used first, the one of the request marked as `current`.
   */
  public async listSessions(
    options: RequestOptions = {}
  ): Promise<Auth['authSessionsResponse']> {
    return this.sendRequest('get', `${this.basePath}/sessions`, options);
  }

  /**
   * Ends a session of the signed-in user, whose refresh token is refused from then on.
   *
   * @param {string} id - The id of the session, or `current` for the one of the request.
   * @param {RequestOptions} options - Additional request options.
   */
  public async endSession(
    id: string,
    options: RequestOptions = {}
  ): Promise<void> {
    return this.sendRequest('delete', `${this.basePath}/sessions/{id}`, {
      ...options,
      params: {
        ...(options.params ?? {}),
        path: {
          id
        }
      }
    });
  }

  /**
   * Ends every session of the signed-in user but the one of the request.
   *
   * @param {RequestOptions} options - Additional request options.
   */
  public async endOtherSessions(options: RequestOptions = {}): Promise<void> {
    return this.sendRequest('delete', `${this.basePath}/sessions`, options);
  }
}
