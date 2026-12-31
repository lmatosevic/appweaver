import { randomBytes, randomUUID } from 'node:crypto';
import {
  AuthError,
  OneTimeTokenPurpose,
  AuthScope,
  AuthSource,
  AuthUser,
  CONFIG,
  ConfigurationError,
  ContextError,
  createLogger,
  ErrorCode,
  Events,
  isAppweaverError,
  ResourceId,
  RouteConfig,
  SecurityStore,
  SessionStore,
  uncapitalize
} from '@appweaver/common';
import {
  authCookiesConfig,
  jwtConfig,
  securityConfig
} from './security-config';
import {
  passwordConfig,
  checkPassword,
  hashPassword,
  hasPermissions,
  hasRoles,
  needsRehash,
  isSameEmail,
  onAuthIdentifierChange,
  resourceAuthService,
  validatePassword,
  FileService,
  toDatabaseError,
  withoutPolicies,
  RegistrationDataFn,
  RegistrationFiles,
  RegistrationFilesFn,
  UserAdditionalData,
  TwoFactorMethod,
  TwoFactorMethodResourceService
} from '@appweaver/data';
import {
  cacheConfig,
  currentAuthSource,
  inject,
  injectCreated,
  injectService,
  setRequestScope,
  CacheService
} from '@appweaver/core';
import {
  checkAudience,
  checkScopeAccess,
  verifyCodeChallenge
} from './access-util';
import {
  effectiveTwoFactorMethods,
  twoFactorStatus
} from './two-factor/utils/method-util';
import { OAuth2Service } from './oauth2/oauth2-service';
import type { HttpServer } from '../server/http-server';
import { OneTimeTokenData, AuthTokens, JwtPayload } from '../types/http-auth';
import { TrustedDeviceService } from './two-factor/trusted-device-service';

/** The device a sign-in is made on: the token of a trusted device, skipping 2FA on it, and its label. */
export type SignInDevice = {
  deviceToken?: string;
  label?: string;
};

const logger = createLogger('security');

const AUTH_KEY = 'auth';

/** A chain of the refresh tokens of a session, held by one client: two concurrent refreshes fork the chain. */
type RefreshBranch = {
  /** The ID of the current refresh token of the chain */
  jti: string;
  /** When the current token was issued, in milliseconds */
  issuedAt: number;
  /** The ID of the token the current one replaced */
  previous?: string;
};

/** The refresh tokens of a session, kept in the `SessionStore` under its `sid`. */
type RefreshSession = {
  branches: RefreshBranch[];
};

/** The most chains a session keeps, the one rotated least recently dropped beyond them. */
const REFRESH_MAX_BRANCHES = 10;

/** Checked when the user has no password hash, so the response time does not reveal which users exist. Created on
 * first use, with the same cost as every other password hash. */
let timingGuardHash: Promise<string> | undefined;

export class AuthService {
  /** @internal */
  private readonly _securityStore = inject(SecurityStore);
  /** @internal */
  private readonly _cacheService = inject(CacheService, false);
  /** @internal */
  private readonly _authUserService = requireAuthService();
  /** Optional, since an application with no OAuth2 provider never registers it.
   * @internal */
  private readonly _oauth2Service = inject(OAuth2Service, false);
  /** @internal */
  private readonly _events = inject(Events);
  /** Optional, since an application with 2FA disabled has no methods.
   * @internal */
  private readonly _twoFactorMethodService = injectService(
    'TwoFactorMethod',
    false
  ) as TwoFactorMethodResourceService | undefined;
  /** @internal */
  private readonly _trustedDevices = inject(TrustedDeviceService);

  constructor() {
    // Evicts the users changed outside of this service as well, e.g. through
    // the resource routes, regardless of the cache invalidation strategy
    const modelName = this._authUserService.modelName;
    this._events.onResourceEvent<AuthUser>(
      modelName,
      'update',
      ({ previous, current }) => this.evictCachedUsers(previous, current)
    );
    this._events.onResourceEvent<AuthUser>(modelName, 'delete', ({ current }) =>
      this.evictCachedUsers(current)
    );
    // Once more after the 2FA methods of a changed email address or phone number are removed, so the cache never
    // keeps a user read in between with them
    onAuthIdentifierChange(({ authUser, previous }) =>
      this.evictCachedUsers(previous, authUser)
    );
  }

  /**
   * Finds an authenticated user by their unique identifier.
   *
   * @param {ResourceId} id - The unique identifier of the authenticated user to find.
   * @return {Promise<AuthUser | null>} A promise that resolves to the authenticated user object if found, otherwise
   * null.
   */
  public async findById(id: ResourceId): Promise<AuthUser | null> {
    try {
      const cache = this.userCache();
      if (!cache) {
        return await this.withTwoFactorMethods(await this.findUser(id));
      }

      const cacheKey = this.authCacheKey(cache, id);

      const value = await cache.getCachedValue<AuthUser>(cacheKey);
      if (value) {
        return value;
      }

      const authUser = await this.withTwoFactorMethods(await this.findUser(id));

      await cache.addToCache(cacheKey, authUser, securityConfig.CACHE_TTL);

      return authUser;
    } catch (e) {
      throw toDatabaseError(e);
    }
  }

  /**
   * Retrieves a user by their username.
   *
   * @param {string} username - The username to search for.
   * @return {Promise<AuthUser | null>} A promise that resolves to the user object if found, or null if not found.
   */
  public async findByUsername(username: string): Promise<AuthUser | null> {
    try {
      const cache = this.userCache();
      if (!cache) {
        return await this.withTwoFactorMethods(
          await withoutPolicies(() =>
            this._authUserService.single({ email: username })
          )
        );
      }

      const cacheKey = this.authCacheKey(cache, username);

      const value = await cache.getCachedValue<AuthUser>(cacheKey);
      if (value) {
        return value;
      }

      const authUser = await this.withTwoFactorMethods(
        await withoutPolicies(() =>
          this._authUserService.single({ email: username })
        )
      );

      if (authUser) {
        await cache.addToCache(cacheKey, authUser, securityConfig.CACHE_TTL);
      }

      return authUser;
    } catch (e) {
      throw toDatabaseError(e);
    }
  }

  /**
   * Updates an authenticated user's information in the system.
   *
   * @param {ResourceId} id - The unique identifier of the authenticated user to be updated.
   * @param {Partial<AuthUser> & { password?: string }} data - The partial user data to update, optionally including a
   * password.
   * @return {Promise<AuthUser>} A promise that resolves to the updated authenticated user object.
   */
  public async updateAuthUser(
    id: ResourceId,
    data: Partial<AuthUser> & { password?: string }
  ): Promise<AuthUser> {
    let authUser: AuthUser;
    try {
      authUser = await withoutPolicies(() =>
        this._authUserService.update(id, data)
      );
    } catch (e) {
      throw toDatabaseError(e);
    }

    // Awaited unlike the update event eviction, so the next request, e.g. with
    // a token revoked by a logout, cannot read the previous state
    await this.evictCachedUsers(authUser);

    // The tokens issued before the logout are refused, so their sessions are no longer listed
    if (data.logoutAt) {
      await inject(SessionStore, false)?.endAll(String(id));
    }

    return authUser;
  }

  /**
   * Registers a new authenticated user based on the provided authentication source, email, and optional password and
   * additional data.
   *
   * @param {AuthSource} source - The authentication source to register the user, e.g., password, google, custom.
   * @param {string} email - The email address of the user to be registered.
   * @param {string} [password] - The optional password for the user, used when the authentication type requires it.
   * @param {Partial<UserAdditionalData>} [data] - Optional additional data related to the user to be stored during
   * registration.
   * @param {object} [options] - `verifiedEmail`: whether the email address is verified, by default for every source
   * but the password, i.e. `false` for an OAuth2 provider that did not verify it.
   * @return {Promise<AuthUser>} A promise resolving to the registered authentication user object.
   * @throws {DatabaseError} If the registration fails, i.e. `DATABASE_UNIQUE_VIOLATION` for a taken username.
   */
  public async registerAuthUser(
    source: AuthSource,
    email: string,
    password?: string,
    data?: Partial<UserAdditionalData>,
    options: { verifiedEmail?: boolean } = {}
  ): Promise<AuthUser> {
    let authUser: AuthUser;

    try {
      const serviceConfig = this._authUserService[CONFIG] as {
        registrationData: RegistrationDataFn;
      };

      const registrationData = await serviceConfig.registrationData(
        source,
        email,
        password,
        data
      );

      authUser = await withoutPolicies(() =>
        this._authUserService.create({
          ...registrationData,
          verifiedEmail: options.verifiedEmail ?? source !== AuthSource.Password
        })
      );
    } catch (e) {
      throw toDatabaseError(e);
    }

    await this.saveRegistrationFiles(authUser, source, data);

    return authUser;
  }

  /**
   * Changes the password for the authenticated user.
   *
   * @param {AuthUser} authUser - The authenticated user object containing user details.
   * @param {string} currentPassword - The current password of the authenticated user.
   * @param {string} newPassword - The new password to be set for the authenticated user.
   * @param {string} [label] - The label of the device, i.e. its user agent, of the session the new tokens start.
   * @return {Promise<AuthTokens>} A promise that resolves to the new authentication tokens after the password is
   * successfully changed, signing out the other sessions and forgetting the trusted devices, of the `auth` scope and the source of the current session, since the user passed 2FA to
   * call it.
   * @throws {AuthError} `AUTH_PASSWORD_INVALID` if the current password does not match the stored password hash.
   */
  public async changePassword(
    authUser: AuthUser,
    currentPassword: string,
    newPassword: string,
    label?: string
  ): Promise<AuthTokens> {
    if (!passwordConfig.ENABLED) {
      throw new AuthError(
        ErrorCode.AuthPasswordDisabled,
        'Password update is not supported'
      );
    }

    if (
      !authUser.passwordHash ||
      !(await checkPassword(currentPassword, authUser.passwordHash))
    ) {
      throw new AuthError(
        ErrorCode.AuthPasswordInvalid,
        'Auth user current password invalid'
      );
    }

    const result = await validatePassword(newPassword);
    if (!result.valid) {
      throw new AuthError(ErrorCode.AuthPasswordWeak, result.message, {
        reason: result.message
      });
    }

    await this.updateAuthUser(authUser.id, {
      logoutAt: new Date(),
      passwordHash: await hashPassword(newPassword)
    });
    await this._trustedDevices.forgetAll(authUser.id);

    logger.debug({ id: authUser.id }, 'Password changed successfully');

    return this.generateAuthTokens(
      authUser,
      AuthScope.Auth,
      currentAuthSource() ?? AuthSource.Password,
      undefined,
      label
    );
  }

  /**
   * Authenticates a user by verifying their username and password.
   *
   * @param {string} username - The username of the user attempting to authenticate.
   * @param {string} password - The password of the user attempting to authenticate.
   * @return {Promise<AuthUser>} A promise that resolves to an authenticated user object if the credentials are valid.
   * @throws {AuthError} `AUTH_INVALID_CREDENTIALS` if the user does not exist, is disabled, or if the provided credentials are invalid. All three
   * cases throw the same error, so the response does not reveal which users exist.
   */
  public async authenticate(
    username: string,
    password: string
  ): Promise<AuthUser> {
    const authUser = await this.findByUsername(username);

    const passwordValid = await checkPassword(
      password,
      authUser?.passwordHash ??
        (await (timingGuardHash ??= hashPassword(
          randomBytes(32).toString('hex')
        )))
    );

    if (
      !authUser ||
      !authUser.enabled ||
      !authUser.passwordHash ||
      !passwordValid
    ) {
      logger.debug(
        { id: authUser?.id, reason: rejectionReason(authUser, passwordValid) },
        'User authentication rejected'
      );
      throw new AuthError(
        ErrorCode.AuthInvalidCredentials,
        'Invalid user credentials: wrong username or password, or the user is disabled'
      );
    }

    if (needsRehash(authUser.passwordHash)) {
      await this.rehashPassword(authUser, password);
    }

    logger.debug({ id: authUser.id }, 'User authenticated');

    return authUser;
  }

  /**
   * Authorizes a user based on provided authentication details, route configuration, and JWT payload
   * (if JWT auth type is used).
   *
   * @param {AuthUser | null} authUser - The authenticated user object. Can be null if no user is authenticated.
   * @param {string} url - The URL of the resource being accessed.
   * @param {RouteConfig} [routeConfig={}] - The route configuration object specifying required roles and permissions.
   * @param {JwtPayload} [jwtPayload] - The JWT payload containing additional authentication information.
   * @throws {AuthError} `AUTH_UNAUTHORIZED`, `AUTH_SCOPE_FORBIDDEN` or `AUTH_FORBIDDEN` if the user is not authorized to access url based on route config and JWT payload.
   */
  public authorize(
    authUser: AuthUser | null,
    url: string,
    routeConfig: RouteConfig = {},
    jwtPayload?: JwtPayload
  ): void {
    if (
      !authUser ||
      !authUser.enabled ||
      (authUser.logoutAt &&
        jwtPayload &&
        new Date(authUser.logoutAt).getTime() > issuedAt(jwtPayload))
    ) {
      throw new AuthError(ErrorCode.AuthUnauthorized, 'Unauthorized access');
    }

    if (
      jwtPayload &&
      (!checkScopeAccess(url, jwtPayload.scope) ||
        !checkAudience(url, jwtPayload.aud))
    ) {
      throw new AuthError(
        ErrorCode.AuthScopeForbidden,
        'JWT token is not authorized to access requested URL'
      );
    }

    const { roles, permissions } = routeConfig;
    if (!hasRoles(authUser, roles) || !hasPermissions(authUser, permissions)) {
      throw new AuthError(ErrorCode.AuthForbidden, 'Forbidden access');
    }
  }

  /**
   * Authenticates a user based on the provided username and password and generate access tokens.
   * If 2FA is forced at configuration level or auth user has enabled a 2FA method, then generate JWT with 2FA scope,
   * listing the methods of the user, otherwise return regular JWT with authentication scope.
   *
   * @param {string} username - The username of the user attempting to log in.
   * @param {string} password - The password of the user attempting to log in.
   * @param {SignInDevice} [device] - The token of a trusted device, skipping 2FA on it, and its label.
   * @return {Promise<AuthTokens>} A promise that resolves to an object containing authentication tokens if login is
   * successful.
   * @throws {AuthError} If the user does not exist, is disabled, or provides invalid credentials.
   */
  public async login(
    username: string,
    password: string,
    device: SignInDevice = {}
  ): Promise<AuthTokens> {
    const authUser = await this.authenticate(username, password);

    return this.signInTokens(authUser, AuthSource.Password, device);
  }

  /**
   * Exchanges an existing token for new authentication tokens. When the one-time token was issued for an OAuth2
   * sign-in that needs confirming, the account password must be supplied alongside it. The tokens of a user who has
   * to pass 2FA have the `twoFactor` scope, unless the one-time token was issued by a passed 2FA challenge. A token
   * issued before the user changed their email address is rejected.
   *
   * @param {string} token - The token to be exchanged for new authentication tokens.
   * @param {string} [password] - The account password, required when the token was flagged for confirmation.
   * @param {SignInDevice} [device] - The token of a trusted device, skipping 2FA on it, and its label.
   * @param {string} [codeVerifier] - The PKCE code verifier, required when the token was issued by a sign-in of the
   * pages started with a `codeChallenge`.
   * @return {Promise<AuthTokens>} A promise that resolves to a set of new authentication tokens.
   * @throws {AuthError} If the token is invalid, expired, associated with a non-existent or disabled user, the
   * required password confirmation is missing or wrong, or the code verifier does not match its challenge.
   */
  public async exchangeToken(
    token: string,
    password?: string,
    device: SignInDevice = {},
    codeVerifier?: string
  ): Promise<AuthTokens> {
    const {
      authUserId,
      authSource,
      providerAccountId,
      scope,
      passwordRequired,
      emailVerified,
      twoFactorVerified,
      rememberDevice,
      email,
      codeChallenge
    } = await this._securityStore.useOneTimeToken<OneTimeTokenData>(
      token,
      OneTimeTokenPurpose.Authentication
    );

    // Only the client that started the sign-in knows the verifier, so a token read from its redirect is of no use
    if (codeChallenge && !verifyCodeChallenge(codeVerifier, codeChallenge)) {
      throw new AuthError(
        ErrorCode.AuthInvalidToken,
        'The code verifier does not match the code challenge of the sign-in'
      );
    }

    let authUser = await this.findById(authUserId);
    if (!authUser || !authUser.enabled) {
      throw new AuthError(
        ErrorCode.AuthUserNotFound,
        'Auth user does not exist or is disabled'
      );
    }

    // Issued for the address the user had, i.e. the one an OAuth2 provider account was matched by
    if (email !== undefined && !isSameEmail(email, authUser.email)) {
      throw new AuthError(
        ErrorCode.AuthInvalidToken,
        'The email address changed since the token was issued'
      );
    }

    if (passwordRequired) {
      await this.confirmPassword(authUser, password);
    }

    if (providerAccountId) {
      await this._oauth2Service?.linkConnectedAccount(
        authUser,
        authSource,
        providerAccountId,
        scope
      );

      // The provider verified the address, and ownership of the local account was proven by the password whenever it
      // had one, so an address that was never verified locally is settled by this sign-in
      if (emailVerified && !authUser.verifiedEmail) {
        // Without the password, the owner of the address claims an account someone else may have created with it: the
        // provider accounts linked without a proof of the address and the sessions are ended
        if (passwordRequired) {
          await this.updateAuthUser(authUser.id, { verifiedEmail: true });
        } else {
          await this.claimAccount(authUser, {
            keep: { source: authSource, providerAccountId }
          });
          // The removed 2FA methods are no part of the sign-in
          authUser = (await this.findById(authUserId)) ?? authUser;
        }
      }
    }

    logger.debug({ id: authUser.id }, 'User token exchanged');

    if (!twoFactorVerified) {
      return this.signInTokens(authUser, authSource, device);
    }
    const tokens = await this.generateAuthTokens(
      authUser,
      AuthScope.Auth,
      authSource,
      undefined,
      device.label
    );
    return rememberDevice && this._trustedDevices.enabled()
      ? {
          ...tokens,
          ...(await this._trustedDevices.trust(authUser, device.label))
        }
      : tokens;
  }

  /**
   * Hands an account whose email address was never verified over to the owner of the address, who proved it by a
   * password reset or a provider sign-in: someone else may have created the account with it. Marks the address as
   * verified, ends the sessions, and removes every other way into the account set up before: the API keys, the linked
   * provider accounts and wallets, the 2FA methods, recovery codes and trusted devices, and a verified phone number.
   *
   * @param {AuthUser} authUser - The user, with the unverified address.
   * @param {object} [options] - `keep`: the provider account of the sign-in proving the address, kept linked. `data`:
   * more data to update the user with, i.e. their new password hash.
   * @return {Promise<AuthUser>} The updated user.
   */
  public async claimAccount(
    authUser: AuthUser,
    options: {
      keep?: { source: AuthSource; providerAccountId: string };
      data?: Partial<AuthUser>;
    } = {}
  ): Promise<AuthUser> {
    // Created here without an OAuth2 provider, since the wallets are linked accounts too
    await inject(OAuth2Service).unlinkConnectedAccounts(authUser, options.keep);

    const where = {
      [`${uncapitalize(this._authUserService.modelName)}Id`]: authUser.id
    };
    try {
      for (const name of ['TwoFactorMethod', 'TwoFactorRecoveryCode']) {
        await injectService(name, false)?.client.deleteMany({ where });
      }
      // Deleted one by one, evicting each from the cache
      const apiKeyService = injectService('ApiKey', false);
      const apiKeys: { id: ResourceId }[] =
        (await apiKeyService?.client.findMany({
          where,
          select: { id: true }
        })) ?? [];
      for (const { id } of apiKeys) {
        await withoutPolicies(() => apiKeyService!.delete(id));
      }
    } catch (e) {
      throw toDatabaseError(e);
    }
    await this._trustedDevices.forgetAll(authUser.id);

    return this.updateAuthUser(authUser.id, {
      ...options.data,
      verifiedEmail: true,
      logoutAt: new Date(),
      ...(authUser.verifiedPhone ? { phone: null, verifiedPhone: false } : {})
    });
  }

  /**
   * Signs in a user authenticated by other means than a password or an OAuth2 provider, i.e. the signature of a
   * wallet. The user is loaded here, with their 2FA methods, never taken from the caller: the tokens are of the scope
   * of the user (`signInScope`), so a user with a 2FA method still passes it, unless a trusted device skips it.
   *
   * @param {ResourceId} authUserId - The ID of the user, whose identity the caller verified.
   * @param {AuthSource} authSource - What the user signed in with, i.e. `AuthSource.Wallet`.
   * @param {SignInDevice} [device] - The token of a trusted device, skipping 2FA on it, and its label.
   * @return {Promise<AuthTokens>} The tokens of the sign-in.
   * @throws {AuthError} `AUTH_INVALID_CREDENTIALS` for a user who does not exist or is disabled.
   */
  public async signIn(
    authUserId: ResourceId,
    authSource: AuthSource,
    device: SignInDevice = {}
  ): Promise<AuthTokens> {
    const authUser = await this.findById(authUserId);
    if (!authUser?.enabled) {
      logger.debug(
        { id: authUserId },
        'Sign-in of a missing or disabled user rejected'
      );
      throw new AuthError(
        ErrorCode.AuthInvalidCredentials,
        'Invalid user credentials: the user does not exist or is disabled'
      );
    }
    return this.signInTokens(authUser, authSource, device);
  }

  /**
   * The scope of the tokens a sign-in of a user issues: `twoFactor` for a user passing a 2FA challenge, `enroll` for a
   * user 2FA is forced for who has no method to pass one with, otherwise `auth`.
   *
   * @param {AuthUser} authUser - The user signing in, with their `twoFactorMethods`.
   * @return {AuthScope} The scope.
   */
  public signInScope(authUser: AuthUser): AuthScope {
    const status = twoFactorStatus(authUser);
    if (status.methods.length > 0) {
      return AuthScope.TwoFactor;
    }
    return status.enroll ? AuthScope.Enroll : AuthScope.Auth;
  }

  /**
   * Generates authentication tokens (access and refresh tokens) for a given authenticated user. The tokens of the
   * `auth` scope start a session, whose refresh token is used once (`refreshTokens`).
   *
   * @param {AuthUser} authUser - The authenticated user for whom the tokens are to be generated.
   *                              Contains user identification and authentication details.
   * @param {AuthScope} [scope=AuthScope.Auth] - The scope for which the tokens are generated.
   * @param {AuthSource} [source=AuthSource.Password] - The authentication source used to generate access tokens.
   * @param {string} [audience] - The URL of the only route the tokens are for, i.e. the MCP endpoint, kept by the
   * tokens they are refreshed into. Any route without one.
   * @param {string} [label] - The label of the device the session is started on, i.e. its user agent, shown in the
   * list of the sessions of the user.
   * @return {Promise<AuthTokens>} A promise that resolves to an object containing the generated authentication tokens:
   *                                - `accessToken` (string): The access token for API access.
   *                                - `refreshToken` (string): The refresh token for acquiring new access tokens.
   *                                - `expiresIn` (number): The expiration time (in seconds) of the access token.
   *                                - `refreshExpiresIn` (number): The expiration time (in seconds) of the refresh token.
   *                                - `twoFactorMethods` (string[]): The 2FA methods of the user, for the `twoFactor` scope.
   * @throws {ContextError} `CONTEXT_SERVER_UNAVAILABLE` if the server instance is not initialized.
   */
  public async generateAuthTokens(
    authUser: AuthUser,
    scope: AuthScope = AuthScope.Auth,
    source: AuthSource = AuthSource.Password,
    audience?: string,
    label?: string
  ): Promise<AuthTokens> {
    const { tokens, session } = this.signTokens(authUser, scope, source, {
      aud: audience
    });

    const store = inject(SessionStore, false);
    if (session && store) {
      await store.start<RefreshSession>(
        session.sid,
        { branches: [{ jti: session.jti, issuedAt: Date.now() }] },
        jwtConfig.REFRESH_EXPIRES_IN,
        { userId: String(authUser.id), label: label?.slice(0, 200) }
      );
    }

    return tokens;
  }

  /**
   * Refreshes the tokens of a session with its refresh token, which is used once: the `SessionStore` keeps the ID
   * of the current refresh token of every session. The token it replaced is accepted once more within 15 seconds, for
   * a concurrent refresh, and any other token of the session was copied, so the user is signed out of every session.
   * The tokens issued have the scope a sign-in of the user would have now: the `enroll` scope once a forced user has
   * to enrol, the `twoFactor` scope when the user has to pass 2FA and the session did not, ending the session.
   *
   * @param {AuthUser} authUser - The user of the refresh token, authorized.
   * @param {JwtPayload} payload - The payload of the refresh token.
   * @return {Promise<AuthTokens>} The new tokens.
   * @throws {AuthError} `AUTH_INVALID_TOKEN` for a token of another scope, without an ID or a session, or of a session
   * that ended, and for any token while the refresh tokens are disabled (`security.jwt.refreshEnabled`),
   * `AUTH_REFRESH_TOKEN_REUSED` for a token used already.
   */
  public async refreshTokens(
    authUser: AuthUser,
    payload: JwtPayload
  ): Promise<AuthTokens> {
    if (!jwtConfig.REFRESH_ENABLED) {
      throw new AuthError(
        ErrorCode.AuthInvalidToken,
        'Refresh tokens are disabled'
      );
    }
    if (payload.scope !== AuthScope.Refresh || !payload.jti || !payload.sid) {
      throw new AuthError(ErrorCode.AuthInvalidToken, 'Not a refresh token');
    }

    // The scope of a sign-in now, unless the session passed 2FA already
    const signInScope = this.signInScope(authUser);
    const scope =
      signInScope === AuthScope.TwoFactor && payload.tfa
        ? AuthScope.Auth
        : signInScope;

    // Signed before the token is used, so a failure never spends it without an answer
    const { tokens, session } = this.signTokens(
      authUser,
      scope,
      payload.source,
      {
        sid: payload.sid,
        tfa: payload.tfa,
        aud: payload.aud,
        csrf: payload.csrf
      }
    );
    await this.rotateRefreshSession(payload, session?.jti);

    logger.debug({ id: authUser.id, scope }, 'Tokens refreshed');

    return tokens;
  }

  /**
   * Logs out a user by updating their authentication information with a logout timestamp.
   *
   * @param {ResourceId} id - The unique identifier of the user to be logged out.
   * @return {Promise<boolean>} A promise that resolves to a boolean indicating whether the logout operation was
   * successful.
   */
  public async logout(id: ResourceId): Promise<boolean> {
    logger.debug({ id }, 'User logout');

    return !!(await this.updateAuthUser(id, { logoutAt: new Date() }));
  }

  /**
   * Removes the cached state of users, so the next lookup reads them again, i.e. after their 2FA methods changed.
   *
   * @param {...(AuthUser | undefined)} authUsers - The users to evict, by their id and their email.
   * @return {Promise<void>} A promise that resolves once the users are evicted.
   */
  public async evictCachedUsers(
    ...authUsers: (Pick<AuthUser, 'id' | 'email'> | undefined)[]
  ): Promise<void> {
    const cache = this._cacheService;
    if (!cache) {
      return;
    }

    const keys = new Set<string>();
    for (const authUser of authUsers) {
      if (authUser) {
        keys.add(this.authCacheKey(cache, authUser.id));
        keys.add(this.authCacheKey(cache, authUser.email));
      }
    }

    for (const key of keys) {
      await cache.removeCachedValue(key);
    }
  }

  /**
   * The tokens of a sign-in, of the scope of the user (`signInScope`), unless a trusted device of the user skips 2FA.
   *
   * @internal
   */
  private async signInTokens(
    authUser: AuthUser,
    authSource: AuthSource,
    device: SignInDevice
  ): Promise<AuthTokens> {
    const scope = this.signInScope(authUser);
    if (scope === AuthScope.TwoFactor && device.deviceToken) {
      const used = await this._trustedDevices.use(
        authUser,
        device.deviceToken,
        device.label
      );
      if (used) {
        const tokens = await this.generateAuthTokens(
          authUser,
          AuthScope.Auth,
          authSource,
          undefined,
          device.label
        );
        return { ...tokens, ...used };
      }
    }
    return this.generateAuthTokens(
      authUser,
      scope,
      authSource,
      undefined,
      device.label
    );
  }

  /**
   * Signs the tokens of a user. The tokens of the `auth` scope carry their session, a new one unless given, and its
   * refresh token an ID and whether the user had to pass 2FA, which the tokens of the `twoFactor` and `enroll` scopes
   * do not need, since they are never refreshed into the `auth` scope.
   *
   * @internal
   */
  private signTokens(
    authUser: AuthUser,
    scope: AuthScope,
    source: AuthSource,
    refresh: { sid?: string; tfa?: boolean; aud?: string; csrf?: string } = {}
  ): { tokens: AuthTokens; session?: { sid: string; jti: string } } {
    const server = injectCreated<HttpServer>('HttpServer')?.instance;
    if (!server) {
      throw new ContextError(
        ErrorCode.ContextServerUnavailable,
        'Server instance not initialized'
      );
    }

    const jwtPayload: Omit<JwtPayload, 'iat'> = {
      scope,
      source,
      username: authUser.email,
      sub: authUser.id,
      iatMs: Date.now(),
      ...(refresh.aud ? { aud: refresh.aud } : {}),
      // Of both tokens, so the one of a cookie is only accepted with it (see `acceptCookieToken`), and of every
      // token of a session, so a refresh in one tab of a browser leaves the token the others hold valid
      ...(authCookiesConfig.ENABLED
        ? { csrf: refresh.csrf ?? randomBytes(18).toString('base64url') }
        : {})
    };

    // A token of the twoFactor or enroll scope is never refreshed into the auth scope, so its refresh token keeps its
    // scope and the expiration of the access token
    const twoFactor =
      scope === AuthScope.TwoFactor || scope === AuthScope.Enroll;
    // In seconds, as the signer takes them and the clients read them
    const expiresIn = Math.round(jwtConfig.EXPIRES_IN / 1000);
    // Without refresh tokens (`security.jwt.refreshEnabled`) the access token is answered alone, of no session
    const refreshEnabled = jwtConfig.REFRESH_ENABLED;
    const refreshLifetime = twoFactor
      ? expiresIn
      : Math.round(jwtConfig.REFRESH_EXPIRES_IN / 1000);
    const refreshExpiresIn = refreshEnabled ? refreshLifetime : 0;

    const session =
      twoFactor || !refreshEnabled
        ? undefined
        : { sid: refresh.sid ?? randomUUID(), jti: randomUUID() };
    // Tokens of the auth scope issued to a user who has to pass 2FA follow a passed challenge or a trusted device
    const tfa =
      refresh.tfa === true ||
      this.signInScope(authUser) === AuthScope.TwoFactor;

    // The signer sets the `iat` claim, in seconds like the expiration. The access token names its session, so a
    // request knows which one of the list it is
    const accessToken = server.jwt.sign(
      session ? { ...jwtPayload, sid: session.sid } : jwtPayload,
      { expiresIn }
    );
    const refreshToken = refreshEnabled
      ? server.jwt.sign(
          session
            ? {
                ...jwtPayload,
                scope: AuthScope.Refresh,
                ...session,
                ...(tfa ? { tfa } : {})
              }
            : jwtPayload,
          { expiresIn: refreshExpiresIn }
        )
      : '';

    logger.debug({ id: authUser.id }, 'Access tokens generated');

    // The request signing the user in is theirs in the audit log, though it was not authenticated
    setRequestScope({ userId: authUser.id, tenantId: authUser.tenantId });

    const tokens = { accessToken, refreshToken, expiresIn, refreshExpiresIn };

    if (scope === AuthScope.TwoFactor) {
      return {
        tokens: {
          ...tokens,
          twoFactorMethods: effectiveTwoFactorMethods(authUser)
        },
        session
      };
    }
    if (scope === AuthScope.Enroll) {
      return { tokens: { ...tokens, twoFactorEnroll: true }, session };
    }
    const { enrollBy } = twoFactorStatus(authUser);
    return {
      tokens: enrollBy
        ? { ...tokens, enrollBy: enrollBy.toISOString() }
        : tokens,
      session
    };
  }

  /**
   * Uses the refresh token of a session, replacing it with the token of the given ID in its chain, or ending the
   * session without one. A token its chain replaced is still accepted within `security.jwt.refreshReuseGrace`, for the
   * refreshes concurrent with its own (the tabs of a browser sharing a cookie), each forking a chain of its own, so
   * the clients holding the tokens of those refreshes all go on.
   * Any other token of the session was copied, so the session ends, and the user is signed out of every session
   * unless `security.jwt.refreshReuseSignOut` is `session`. The
   * chains whose token expired are dropped, and the one rotated least recently beyond {@link REFRESH_MAX_BRANCHES}.
   * Without a `SessionStore` the tokens are not tracked.
   *
   * @internal
   */
  private async rotateRefreshSession(
    payload: JwtPayload,
    nextJti?: string
  ): Promise<void> {
    const store = inject(SessionStore, false);
    if (!store) {
      return;
    }

    let reused = false;
    await store.update<RefreshSession>(
      payload.sid!,
      jwtConfig.REFRESH_EXPIRES_IN,
      (state) => {
        if (!state) {
          throw new AuthError(
            ErrorCode.AuthInvalidToken,
            'The session of the refresh token ended'
          );
        }

        const now = Date.now();
        const branches = (state.branches ?? []).filter(
          (branch) => branch.issuedAt + jwtConfig.REFRESH_EXPIRES_IN > now
        );
        const rotated: RefreshBranch | undefined = nextJti
          ? { jti: nextJti, issuedAt: now, previous: payload.jti }
          : undefined;
        const current = branches.findIndex(({ jti }) => jti === payload.jti);
        // Whether a chain just replaced the token
        const replaced = branches.some(
          ({ previous, issuedAt }) =>
            previous === payload.jti &&
            now - issuedAt < jwtConfig.REFRESH_REUSE_GRACE
        );

        let next: RefreshSession | undefined;
        if (current !== -1) {
          next = rotated && {
            branches: branches.map((branch, index) =>
              index === current ? rotated : branch
            )
          };
        } else if (replaced) {
          next = rotated && {
            branches: [...branches, rotated]
              .sort((a, b) => b.issuedAt - a.issuedAt)
              .slice(0, REFRESH_MAX_BRANCHES)
          };
        }
        // Of the last run, since the store runs the update again after a concurrent one
        reused = current === -1 && !replaced;

        return next;
      }
    );

    if (reused) {
      // The update ended the session of the token already
      const all = jwtConfig.REFRESH_REUSE_SIGN_OUT === 'all';
      logger.warn(
        { id: payload.sub },
        all
          ? 'A refresh token was used again, the sessions of the user are signed out'
          : 'A refresh token was used again, its session is ended'
      );
      if (all) {
        await this.logout(payload.sub);
      }
      throw new AuthError(
        ErrorCode.AuthRefreshTokenReused,
        'The refresh token was used already'
      );
    }
  }

  /**
   * Saves the files the `registrationFiles` service configuration selects for a newly registered user, each one to the
   * file field of the auth model it is keyed by. The files are stored only after the user exists, since a file record
   * is linked to the resource that owns it. Storing a file is best-effort, so a rejected file, such as an avatar the
   * provider served in an unsupported format, is logged and never fails the registration.
   *
   * @internal
   */
  private async saveRegistrationFiles(
    authUser: AuthUser,
    source: AuthSource,
    data?: Partial<UserAdditionalData>
  ): Promise<void> {
    const serviceConfig = this._authUserService[CONFIG] as {
      registrationFiles?: RegistrationFilesFn;
    };

    if (!serviceConfig.registrationFiles) {
      return;
    }

    let files: RegistrationFiles;
    try {
      files = (await serviceConfig.registrationFiles(source, data)) ?? {};
    } catch (e) {
      logger.error(
        { id: authUser.id, err: e },
        'Registration files selection error'
      );
      return;
    }

    const fileService = inject(FileService);

    for (const [field, file] of Object.entries(files)) {
      if (!file) {
        continue;
      }

      try {
        await withoutPolicies(() =>
          fileService.saveBuffer(
            field,
            file,
            authUser,
            this._authUserService.client
          )
        );
      } catch (e) {
        logger.error(
          { id: authUser.id, field, err: e },
          'Registration file save error'
        );
      }
    }
  }

  /**
   * Verifies the account password supplied to confirm linking an OAuth2 provider.
   *
   * @internal
   */
  private async confirmPassword(
    authUser: AuthUser,
    password?: string
  ): Promise<void> {
    if (!password) {
      throw new AuthError(
        ErrorCode.AuthPasswordRequired,
        'Password confirmation is required to link this provider account'
      );
    }

    if (
      !authUser.passwordHash ||
      !(await checkPassword(password, authUser.passwordHash))
    ) {
      logger.debug(
        { id: authUser.id },
        'OAuth2 password confirmation rejected'
      );
      throw new AuthError(
        ErrorCode.AuthInvalidCredentials,
        'Invalid user credentials'
      );
    }
  }

  /**
   * Replaces a password hash made with outdated parameters. A failure only logs a warning, so it never fails the login.
   *
   * @internal
   */
  private async rehashPassword(
    authUser: AuthUser,
    password: string
  ): Promise<void> {
    try {
      await this.updateAuthUser(authUser.id, {
        passwordHash: await hashPassword(password)
      });
      logger.debug({ id: authUser.id }, 'Password rehashed');
    } catch (e) {
      logger.warn({ id: authUser.id, err: e }, 'Password rehash failed');
    }
  }

  /**
   * Adds the confirmed 2FA methods of a user, by their priority, as the `twoFactorMethods` of the auth user.
   *
   * @internal
   */
  private async withTwoFactorMethods(
    authUser: AuthUser | null
  ): Promise<AuthUser | null> {
    const service = this._twoFactorMethodService;
    if (!authUser || !service) {
      return authUser;
    }

    const authForeignKey = `${uncapitalize(this._authUserService.modelName)}Id`;
    const items: TwoFactorMethod[] = await service.client.findMany({
      where: { [authForeignKey]: authUser.id }
    });

    const twoFactorMethods = items
      .filter((method) => method.confirmedAt)
      .sort((a, b) => a.priority - b.priority)
      .map((method) => method.type);

    return { ...authUser, twoFactorMethods };
  }

  /**
   * The user of an id, `null` for one that does not exist (anymore), i.e. the subject of a token of a deleted user.
   *
   * @internal
   */
  private async findUser(id: ResourceId): Promise<AuthUser | null> {
    try {
      return await withoutPolicies(() => this._authUserService.find(id));
    } catch (e) {
      if (isAppweaverError(e) && e.is(ErrorCode.ResourceNotFound)) {
        return null;
      }
      throw e;
    }
  }

  /**
   * The cache of the users, undefined when it is off or has no provider.
   *
   * @internal
   */
  private userCache(): CacheService | undefined {
    return cacheConfig.ENABLED && securityConfig.CACHE_TTL >= 0
      ? this._cacheService
      : undefined;
  }

  /** @internal */
  private authCacheKey(cache: CacheService, idOrUsername: ResourceId): string {
    return cache.buildCacheKey({
      baseKey: `${AUTH_KEY}:${idOrUsername}`,
      modelName: this._authUserService.modelName
    });
  }
}

/**
 * The time a token was issued, in milliseconds: its `iatMs`, or the last millisecond of its `iat` second for a token
 * issued without it, so a token issued in the second of a logout is rejected only from the next one.
 */
function issuedAt(payload: JwtPayload): number {
  return payload.iatMs ?? payload.iat * 1000 + 999;
}

/** Why a user failed to authenticate, logged but never told to the client. */
function rejectionReason(
  authUser: AuthUser | null | undefined,
  passwordValid: boolean
): string {
  if (!authUser) {
    return 'unknown user';
  }
  if (!authUser.enabled) {
    return 'disabled';
  }
  return authUser.passwordHash && !passwordValid
    ? 'wrong password'
    : 'no password';
}

/**
 * The service of the auth model of the application, which the authentication of the users needs: an application with
 * a database and no auth model fails with a configuration error naming it, rather than a `TypeError`.
 */
function requireAuthService(): NonNullable<
  ReturnType<typeof resourceAuthService>
> {
  const service = resourceAuthService();
  if (!service) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      'The authentication of the users of the database needs the auth model of the application: define it with ' +
        'createAuthModel, and its service with createAuthService'
    );
  }
  return service;
}
