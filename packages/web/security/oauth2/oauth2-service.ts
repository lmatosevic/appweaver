import {
  AuthSource,
  AuthUser,
  CONFIG,
  ErrorCode,
  isAppweaverError,
  createLogger,
  ResourceId,
  uncapitalize,
  OAuth2Error
} from '@appweaver/common';
import { injectService } from '@appweaver/core';
import {
  toDatabaseError,
  resourceAuthService,
  withoutPolicies,
  CheckOAuth2UserFn,
  UserInfo,
  ConnectedAccount,
  ConnectedAccountResourceService
} from '@appweaver/data';

const logger = createLogger('security');

/**
 * Handles the parts of authentication that only apply to OAuth2 sign-ins: the application's own admission check, the
 * links between provider accounts and local users, and the rule deciding when a sign-in has to be confirmed with the
 * account password.
 */
export class OAuth2Service {
  /** @internal */
  private readonly _authUserService = resourceAuthService()!;
  /** Optional, since an application with no OAuth2 provider never registers it.
   * @internal */
  private readonly _connectedAccountService = injectService(
    'ConnectedAccount',
    false
  ) as ConnectedAccountResourceService | undefined;

  /**
   * Checks whether a user is allowed to be registered and/or authenticated via OAuth2 by invoking the optional
   * `checkOAuth2User` callback configured on the auth service. When the callback returns nothing, the OAuth2 flow
   * proceeds normally (registration of a new user or login of an existing one). When it returns a string or an error,
   * the flow is aborted by throwing an {@link OAuth2Error}.
   *
   * @param {AuthSource} source - The OAuth2 authentication source, e.g., oauth2Google, oauth2Facebook, oauth2Custom.
   * @param {UserInfo} userInfo - The user info extracted from the OAuth2 provider.
   * @param {AuthUser | null} authUser - The existing authenticated user matched by email, or null when the user does
   * not exist yet (i.e., a new user would be registered).
   * @return {Promise<void>} A promise that resolves when the user is allowed to proceed.
   * @throws {OAuth2Error} `OAUTH2_USER_REJECTED` if the configured callback returns a string or an error, unless it
   * returns an `AppweaverError`, i.e. an `ApplicationError`, which is thrown as-is.
   */
  public async checkUser(
    source: AuthSource,
    userInfo: UserInfo,
    authUser: AuthUser | null
  ): Promise<void> {
    const serviceConfig = this._authUserService[CONFIG] as {
      checkOAuth2User?: CheckOAuth2UserFn;
    };

    if (!serviceConfig.checkOAuth2User) {
      return;
    }

    const result = await serviceConfig.checkOAuth2User(
      source,
      userInfo,
      authUser
    );
    if (!result) {
      return;
    }

    if (isAppweaverError(result)) {
      throw result;
    }

    throw new OAuth2Error(
      ErrorCode.OAuth2UserRejected,
      result instanceof Error ? result.message : result,
      {},
      { cause: result instanceof Error ? result : undefined }
    );
  }

  /**
   * Decides whether an OAuth2 sign-in has to be confirmed with the account password before it is honored. This is the
   * case the first time a provider account is linked to an existing user that already has a password, since anyone
   * able to create a provider account carrying that email address could otherwise take the account over. The rule is
   * not configurable: turning it off would hand over every password-protected account to whoever can present a
   * matching address.
   *
   * @param {AuthUser} authUser - The local user matched by email address.
   * @param {AuthSource} source - The OAuth2 authentication source.
   * @param {string} providerAccountId - The user identifier reported by the provider.
   * @return {Promise<boolean>} A promise resolving to true when the password has to be confirmed.
   */
  public async requiresPasswordConfirmation(
    authUser: AuthUser,
    source: AuthSource,
    providerAccountId: string
  ): Promise<boolean> {
    if (!authUser.passwordHash) {
      return false;
    }

    // Without the link table there is nothing to remember a previous confirmation, so asking every time is the only
    // way to keep the guarantee.
    if (!this._connectedAccountService) {
      return true;
    }

    const account = await this.findConnectedAccount(source, providerAccountId);

    return !account || this.connectedAccountOwnerId(account) !== authUser.id;
  }

  /**
   * Asserts that an OAuth2 sign-in may link a provider account to an existing user without a password, which has no
   * password to confirm the link with: only when the provider verified the email address, or the provider account is
   * already linked to that user. Otherwise anyone able to create a provider account carrying the address, at a
   * provider that does not verify it, could sign in as the user.
   *
   * @param {AuthUser} authUser - The local user matched by email address.
   * @param {AuthSource} source - The OAuth2 authentication source.
   * @param {UserInfo} userInfo - The user info reported by the provider.
   * @return {Promise<void>} A promise that resolves when the link is allowed.
   * @throws {OAuth2Error} `OAUTH2_EMAIL_UNVERIFIED` if the provider did not verify the address of a user without a
   * password, who is not linked to this provider account yet.
   */
  public async checkEmailVerified(
    authUser: AuthUser,
    source: AuthSource,
    userInfo: UserInfo
  ): Promise<void> {
    if (userInfo.emailVerified || authUser.passwordHash) {
      return;
    }

    const account = await this.findConnectedAccount(source, userInfo.id);
    if (account && this.connectedAccountOwnerId(account) === authUser.id) {
      return;
    }

    throw new OAuth2Error(
      ErrorCode.OAuth2EmailUnverified,
      'The provider has not verified the email address of this account',
      { provider: source }
    );
  }

  /**
   * Finds the connected account linking an OAuth2 provider account to a local user.
   *
   * @param {AuthSource} source - The OAuth2 authentication source.
   * @param {string} providerAccountId - The user identifier reported by the provider.
   * @return {Promise<ConnectedAccount | null>} A promise resolving to the link, or null when the provider account is
   * unknown or connected accounts are not being tracked.
   */
  public async findConnectedAccount(
    source: AuthSource,
    providerAccountId: string
  ): Promise<ConnectedAccount | null> {
    const service = this._connectedAccountService;
    if (!service) {
      return null;
    }

    try {
      return await withoutPolicies(() =>
        service.single({ provider: source, providerAccountId })
      );
    } catch (e) {
      throw toDatabaseError(e);
    }
  }

  /**
   * Records a successful OAuth2 sign-in, creating the link on the first one and refreshing it afterward. Does nothing
   * when connected accounts are not being tracked.
   *
   * @param {AuthUser} authUser - The local user the provider account belongs to.
   * @param {AuthSource} source - The OAuth2 authentication source.
   * @param {string} providerAccountId - The user identifier reported by the provider.
   * @param {string} [scope] - The scopes granted by the provider.
   * @return {Promise<void>} A promise that resolves once the link is stored.
   * @throws {OAuth2Error} `OAUTH2_ACCOUNT_CONFLICT` if the provider account is already linked to a different user.
   */
  public async linkConnectedAccount(
    authUser: AuthUser,
    source: AuthSource,
    providerAccountId: string,
    scope?: string
  ): Promise<void> {
    const service = this._connectedAccountService;
    if (!service) {
      return;
    }

    const account = await this.findConnectedAccount(source, providerAccountId);

    if (account && this.connectedAccountOwnerId(account) !== authUser.id) {
      throw new OAuth2Error(
        ErrorCode.OAuth2AccountConflict,
        'This provider account is already linked to another user'
      );
    }

    if (account) {
      try {
        await withoutPolicies(() =>
          service.update(account.id, { scope, lastLoginAt: new Date() })
        );
      } catch (e) {
        throw toDatabaseError(e);
      }
      return;
    }

    try {
      await withoutPolicies(() =>
        service.create({
          provider: source,
          providerAccountId,
          scope,
          lastLoginAt: new Date(),
          [uncapitalize(this._authUserService.modelName)]: { id: authUser.id }
        })
      );
    } catch (e) {
      // A concurrent sign-in may have created the link first, which the unique
      // constraint on the provider account rejects this one for
      const linked = await this.findConnectedAccount(
        source,
        providerAccountId
      ).catch(() => null);
      if (!linked) {
        throw toDatabaseError(e);
      }
      if (this.connectedAccountOwnerId(linked) !== authUser.id) {
        throw new OAuth2Error(
          ErrorCode.OAuth2AccountConflict,
          'This provider account is already linked to another user'
        );
      }
      return;
    }

    logger.debug({ id: authUser.id, source }, 'OAuth2 provider account linked');
  }

  /**
   * Unlinks the provider accounts of a user, but the one given, once the owner of their email address proved it while
   * it was unverified: the accounts were linked by whoever created the account, without a proof of the address, so
   * they could belong to someone who registered the address of another person first (pre-account takeover).
   *
   * @param {AuthUser} authUser - The local user.
   * @param {Object} [keep] - The provider account of the sign-in proving the address, kept.
   * @return {Promise<number>} The number of provider accounts unlinked.
   */
  public async unlinkConnectedAccounts(
    authUser: AuthUser,
    keep?: { source: AuthSource; providerAccountId: string }
  ): Promise<number> {
    const service = this._connectedAccountService;
    if (!service) {
      return 0;
    }

    try {
      const accounts: ConnectedAccount[] = await service.client.findMany({
        where: {
          [`${uncapitalize(this._authUserService.modelName)}Id`]: authUser.id
        }
      });
      const unlinked = accounts.filter(
        (account) =>
          account.provider !== (keep?.source as string | undefined) ||
          account.providerAccountId !== keep?.providerAccountId
      );
      for (const account of unlinked) {
        await withoutPolicies(() => service.delete(account.id));
      }
      if (unlinked.length > 0) {
        logger.warn(
          { id: authUser.id, count: unlinked.length },
          'OAuth2 provider accounts linked before the email address was verified unlinked'
        );
      }
      return unlinked.length;
    } catch (e) {
      throw toDatabaseError(e);
    }
  }

  /**
   * Reads the owning user id off a link, which the generated model exposes as a `<authModel>Id` foreign key.
   *
   * @internal
   */
  private connectedAccountOwnerId(
    account: ConnectedAccount
  ): ResourceId | undefined {
    return (account as Record<string, any>)[
      `${uncapitalize(this._authUserService.modelName)}Id`
    ];
  }
}
