import {
  appConfig,
  AuthError,
  AuthSource,
  AuthUser,
  BlockchainError,
  ConfigurationError,
  createLogger,
  Environment,
  ErrorCode,
  isAppweaverError,
  OneTimeTokenPurpose,
  ResourceId,
  SecurityStore,
  uncapitalize
} from '@appweaver/common';
import { inject, injectService } from '@appweaver/core';
import {
  checkPassword,
  ConnectedAccount,
  ConnectedAccountResourceService,
  resourceAuthService,
  runTransaction,
  toDatabaseError,
  withoutPolicies
} from '@appweaver/data';
import { AuthService, AuthTokens, SignInDevice } from '@appweaver/web';
import { blockchainAuthConfig } from '../config';
import { BlockchainDriver } from '../driver/blockchain-driver';
import { MOCK_NETWORK, networkRegistry } from '../driver/network-registry';
import { SignerKind, SignInMessage } from '../types';

const logger = createLogger('blockchain');

/** The provider of the `ConnectedAccount` records of the wallets. */
export const WALLET_PROVIDER: string = AuthSource.Wallet;

/** The statement of the message linking a wallet to the user signed in. */
export const LINK_STATEMENT = 'Link this wallet to your account.';

/** How far the clock of a wallet may be ahead of the one of the server. */
const CLOCK_SKEW = 60_000;

/** The environments a wallet may sign in on the mock driver in, whose signatures anyone can make. */
const MOCK_ENVIRONMENTS: string[] = [
  Environment.Test,
  Environment.Local,
  Environment.Development
];

/** What a nonce was issued for. */
type WalletAction = 'login' | 'link';

/** What is stored with a nonce: the request it was issued for, the only one it is accepted in. */
type NonceData = {
  action: WalletAction;
  address?: string;
  userId?: ResourceId;
};

/** A nonce to sign, with the message carrying it when the address signing is known. */
export type WalletChallenge = {
  nonce: string;
  expiresAt: Date;
  /** The ID of the chain the message is signed for */
  chainId: number;
  /** The statement the message must carry, empty for none: the consent to the action the nonce was issued for */
  statement: string;
  /** The message to sign as it is (EIP-4361), for a request telling the address */
  message?: string;
};

/** A wallet linked to a user. */
export type LinkedWallet = {
  address: string;
  linkedAt: Date;
  lastLoginAt: Date;
  /** The chain of a smart contract wallet, which signs in on that chain only */
  chainId?: number;
};

/** The request a challenge is issued for. */
export type WalletChallengeInput = {
  /** The address signing, the answer carrying the message to sign with it */
  address?: string;
  /** The chain of the message. Default: the one of the first network of `blockchain.auth.networks` */
  chainId?: number;
  /** The `Origin` header of the request */
  origin?: string;
};

/** A wallet whose signature of a sign-in message was verified. */
type VerifiedWallet = {
  address: string;
  chainId: number;
  kind: SignerKind;
  /** The `providerAccountId` of its `ConnectedAccount` */
  accountId: string;
};

/**
 * The sign-in with a wallet (Sign-In with Ethereum, EIP-4361): the server issues a nonce, the wallet signs a message
 * naming the website, the chain and the nonce, and the signature proves the ownership of the address, linked to a
 * user by a `ConnectedAccount` of the `wallet` provider.
 *
 * A message is accepted once, within the time to live of its nonce, only for the website it was signed for
 * (`blockchain.auth.origins`) and sent from, on a chain of `blockchain.auth.networks`, and for the action its nonce
 * was issued for and its statement tells: a message signed to sign in never links the wallet to another user. A wallet
 * signing with its key is the same account on every chain, a smart contract wallet (ERC-1271) only on the chain its
 * signature was verified on, since the contract at its address may belong to someone else on another chain.
 */
export class WalletAuthService {
  /** @internal */
  private readonly _authService = inject(AuthService);
  /** @internal */
  private readonly _securityStore = inject(SecurityStore);
  /** @internal */
  private readonly _authUserService = resourceAuthService();
  /** @internal */
  private readonly _accounts = injectService('ConnectedAccount', false) as
    | ConnectedAccountResourceService
    | undefined;

  /**
   * Returns the networks a wallet may sign in on: `blockchain.auth.networks`, otherwise the default network.
   *
   * @return {string[]} The names of the networks.
   */
  public networks(): string[] {
    return blockchainAuthConfig.NETWORKS.length
      ? blockchainAuthConfig.NETWORKS
      : [networkRegistry().defaultName()];
  }

  /**
   * Returns the origins of the websites the users sign in on: `blockchain.auth.origins`, otherwise the origin of
   * `app.hostname`.
   *
   * @return {string[]} The origins, i.e. `https://app.example.com`.
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` for an origin that is not a URL.
   */
  public origins(): string[] {
    const origins = blockchainAuthConfig.ORIGINS.length
      ? blockchainAuthConfig.ORIGINS
      : [appConfig.HOSTNAME];
    return origins.map((origin) => {
      try {
        return new URL(origin).origin;
      } catch {
        throw new ConfigurationError(
          ErrorCode.ConfigurationInvalid,
          `The origin '${origin}' of blockchain.auth.origins (BLOCKCHAIN_AUTH_ORIGINS) is not a URL, i.e. https://app.example.com`
        );
      }
    });
  }

  /**
   * Checks the config of the sign-in when the application starts: the statement, the origins, the networks and their
   * drivers.
   *
   * @return {Promise<void>} Resolves when the config is valid.
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` without the users in the database, for the statement of a
   * link, an invalid origin, a driver without sign-in messages, or the mock driver outside of the test, local and
   * development environments.
   */
  public async validate(): Promise<void> {
    if (!this._authUserService || !this._accounts) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        'The wallet sign-in (blockchain.auth.enabled) needs the auth model of the application and its ConnectedAccount table: define the auth resources, then run the generate and migrate commands'
      );
    }
    if (statementOf('login') === LINK_STATEMENT) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `The statement of blockchain.auth.statement (BLOCKCHAIN_AUTH_STATEMENT) is the one of the message linking a wallet, '${LINK_STATEMENT}': a sign-in needs another one`
      );
    }
    this.origins();
    for (const name of this.networks()) {
      const driver = await networkRegistry().driver(name);
      if (!driver.supports('sign-in')) {
        throw new ConfigurationError(
          ErrorCode.ConfigurationInvalid,
          `The driver '${driver.network.driver}' of the blockchain network '${name}' of blockchain.auth.networks has no sign-in messages`
        );
      }
      // Anyone computes the signature of the mock driver, so of any wallet
      if (
        driver.network.driver === MOCK_NETWORK &&
        !MOCK_ENVIRONMENTS.includes(appConfig.ENV)
      ) {
        throw new ConfigurationError(
          ErrorCode.ConfigurationInvalid,
          `The blockchain network '${name}' of blockchain.auth.networks uses the mock driver, whose signatures prove nothing: the wallet sign-in accepts it in the test, local and dev environments only (app.env is '${appConfig.ENV}')`
        );
      }
    }
  }

  /**
   * Issues the nonce of a sign-in, used once, and writes the message to sign for a request telling its address.
   *
   * @param {WalletChallengeInput} [input] - The address and the chain of the wallet, and the origin of the request.
   * @return {Promise<WalletChallenge>} The nonce and its message.
   * @throws {BlockchainError} `BLOCKCHAIN_ADDRESS_INVALID` for a value that is not an address,
   * `BLOCKCHAIN_SIGNATURE_INVALID` for a chain that is not allowed or a request of another website.
   */
  public createLoginChallenge(
    input: WalletChallengeInput = {}
  ): Promise<WalletChallenge> {
    return this.createChallenge('login', input);
  }

  /**
   * Issues the nonce linking a wallet to a user, accepted only from that user.
   *
   * @param {AuthUser} authUser - The user signed in.
   * @param {WalletChallengeInput} [input] - The address and the chain of the wallet, and the origin of the request.
   * @return {Promise<WalletChallenge>} The nonce and its message.
   * @throws {BlockchainError} `BLOCKCHAIN_ADDRESS_INVALID` for a value that is not an address,
   * `BLOCKCHAIN_SIGNATURE_INVALID` for a chain that is not allowed or a request of another website.
   */
  public createLinkChallenge(
    authUser: AuthUser,
    input: WalletChallengeInput = {}
  ): Promise<WalletChallenge> {
    return this.createChallenge('link', input, authUser.id);
  }

  /**
   * Signs in the user of a wallet with a signed sign-in message. A wallet linked to no user registers one with
   * `blockchain.auth.registrationEnabled`, under a placeholder email address. The tokens are the ones of any sign-in,
   * so a user with a 2FA method still passes it.
   *
   * @param {string} message - The message the wallet signed.
   * @param {string} signature - Its signature, as a `0x` hex string.
   * @param {object} [options] - `origin`: the `Origin` header of the request, `device`: the trusted device of the
   * user, skipping 2FA.
   * @return {Promise<AuthTokens>} The tokens of the user.
   * @throws {BlockchainError} `BLOCKCHAIN_SIGNATURE_INVALID` for a message or a signature that is not accepted,
   * `BLOCKCHAIN_WALLET_NOT_LINKED` for a wallet of no user.
   * @throws {AuthError} `AUTH_INVALID_CREDENTIALS` for a user who is disabled or does not exist anymore.
   */
  public async login(
    message: string,
    signature: string,
    options: { origin?: string; device?: SignInDevice } = {}
  ): Promise<AuthTokens> {
    const wallet = await this.verify(message, signature, 'login', options);
    let account = await this.findAccount(wallet.accountId);
    if (!account && blockchainAuthConfig.REGISTRATION_ENABLED) {
      account = await this.register(wallet);
    }
    if (!account) {
      throw new BlockchainError(
        ErrorCode.BlockchainWalletNotLinked,
        'This wallet is not linked to a user',
        { address: wallet.address }
      );
    }
    // The user is loaded by the sign-in, with the 2FA methods deciding the scope of the tokens
    const userId = this.ownerId(account);
    const tokens = await this._authService.signIn(
      userId,
      AuthSource.Wallet,
      options.device
    );
    await this.update(account.id, { lastLoginAt: new Date() });
    logger.debug({ id: userId }, 'User signed in with a wallet');
    return tokens;
  }

  /**
   * Links a wallet to a user with a sign-in message signed for the nonce of `createLinkChallenge`. A user with a
   * password confirms it, as for the account of an OAuth2 provider: a wallet signs the user in whatever their password
   * becomes, so a session alone, which may be a stolen one, never adds one.
   *
   * @param {AuthUser} authUser - The user signed in.
   * @param {string} message - The message the wallet signed.
   * @param {string} signature - Its signature, as a `0x` hex string.
   * @param {object} [options] - `origin`: the `Origin` header of the request, `password`: the password of a user who
   * has one.
   * @return {Promise<LinkedWallet>} The linked wallet.
   * @throws {AuthError} `AUTH_PASSWORD_REQUIRED` without the password of a user who has one,
   * `AUTH_INVALID_CREDENTIALS` for a wrong one.
   * @throws {BlockchainError} `BLOCKCHAIN_SIGNATURE_INVALID` for a message or a signature that is not accepted,
   * `BLOCKCHAIN_WALLET_LINKED` for a wallet of another user.
   */
  public async link(
    authUser: AuthUser,
    message: string,
    signature: string,
    options: { origin?: string; password?: string } = {}
  ): Promise<LinkedWallet> {
    // Before the message, so a request without the password keeps its nonce
    await confirmPassword(authUser, options.password);
    const wallet = await this.verify(message, signature, 'link', {
      origin: options.origin,
      userId: authUser.id
    });
    let account = await this.findAccount(wallet.accountId);
    if (!account) {
      try {
        account = await this.createAccount(wallet, authUser.id);
      } catch (e) {
        // Linked by a concurrent request
        account = await this.findAccount(wallet.accountId).catch(() => null);
        if (!account) {
          throw e;
        }
      }
      logger.debug({ id: authUser.id }, 'Wallet linked to a user');
    }
    if (String(this.ownerId(account)) !== String(authUser.id)) {
      throw new BlockchainError(
        ErrorCode.BlockchainWalletLinked,
        'This wallet is linked to another user',
        { address: wallet.address }
      );
    }
    return linkedWallet(account);
  }

  /**
   * Returns the wallets linked to a user.
   *
   * @param {AuthUser} authUser - The user.
   * @return {Promise<LinkedWallet[]>} The wallets, the first linked first.
   */
  public async wallets(authUser: AuthUser): Promise<LinkedWallet[]> {
    return (await this.userAccounts(authUser))
      .filter((account) => account.provider === WALLET_PROVIDER)
      .map(linkedWallet);
  }

  /**
   * Unlinks a wallet of a user, on every chain it is linked on. The last wallet of a user without a password and
   * without an account of another provider is kept, since the user could not sign in anymore.
   *
   * @param {AuthUser} authUser - The user.
   * @param {string} address - The address of the wallet.
   * @return {Promise<void>} Resolves once the wallet is unlinked.
   * @throws {BlockchainError} `BLOCKCHAIN_WALLET_NOT_LINKED` for a wallet that is not linked to the user,
   * `BLOCKCHAIN_WALLET_REQUIRED` for the only way the user signs in.
   */
  public async unlink(authUser: AuthUser, address: string): Promise<void> {
    const accounts = await this.userAccounts(authUser);
    const removed = accounts.filter(
      (account) =>
        account.provider === WALLET_PROVIDER &&
        linkedWallet(account).address.toLowerCase() === address.toLowerCase()
    );
    if (!removed.length) {
      throw new BlockchainError(
        ErrorCode.BlockchainWalletNotLinked,
        'This wallet is not linked to the user',
        { address }
      );
    }
    if (!authUser.passwordHash && removed.length === accounts.length) {
      throw new BlockchainError(
        ErrorCode.BlockchainWalletRequired,
        'The wallet is the only way the user signs in: set a password or link another wallet first',
        { address }
      );
    }
    const service = this._accounts!;
    try {
      for (const account of removed) {
        await withoutPolicies(() => service.delete(account.id));
      }
    } catch (e) {
      throw toDatabaseError(e);
    }
    logger.debug({ id: authUser.id }, 'Wallet unlinked from a user');
  }

  /** @internal */
  private async createChallenge(
    action: WalletAction,
    input: WalletChallengeInput,
    userId?: ResourceId
  ): Promise<WalletChallenge> {
    const origin = this.requestOrigin(input.origin) ?? this.origins()[0];
    const driver = await this.driverOf(input.chainId);
    const chainId = await chainIdOf(driver);
    const address = input.address
      ? driver.normalizeAddress(input.address)
      : undefined;
    const ttl = blockchainAuthConfig.NONCE_TTL;
    const nonce = await this._securityStore.generateOneTimeToken<NonceData>(
      OneTimeTokenPurpose.WalletSignIn,
      { action, address, userId },
      ttl
    );
    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + ttl);
    const statement = statementOf(action);
    return {
      nonce,
      expiresAt,
      chainId,
      statement,
      ...(address
        ? {
            message: driver.createSignInMessage({
              address,
              chainId,
              domain: new URL(origin).host,
              nonce,
              uri: origin,
              version: '1',
              statement,
              issuedAt,
              expirationTime: expiresAt
            })
          }
        : {})
    };
  }

  /**
   * Verifies a signed sign-in message: the website of the request, the format and the chain of the message, its
   * version, website, statement, times and nonce, then its signature.
   *
   * @internal
   */
  private async verify(
    message: string,
    signature: string,
    action: WalletAction,
    context: { origin?: string; userId?: ResourceId }
  ): Promise<VerifiedWallet> {
    const origin = this.requestOrigin(context.origin);
    const { driver, fields } = await this.parse(message);
    if (fields.version !== '1') {
      throw invalid('message', 'The version of the message is not 1');
    }
    this.checkWebsite(fields, origin);
    // What the wallet showed to the user: a signature given to sign in never links the wallet, whatever its nonce
    if ((fields.statement ?? '') !== statementOf(action)) {
      throw invalid(
        'statement',
        'The statement of the message is not the one of this request'
      );
    }
    checkTimes(fields);

    const nonce = await this.useNonce(fields.nonce);
    const address = driver.normalizeAddress(fields.address);
    if (
      nonce.action !== action ||
      String(nonce.userId ?? '') !== String(context.userId ?? '') ||
      (nonce.address !== undefined && nonce.address !== address)
    ) {
      throw invalid('nonce', 'The nonce was issued for another request');
    }

    const kind = await driver.verifyMessage(
      { address, message, signature },
      { contracts: blockchainAuthConfig.CONTRACT_WALLETS }
    );
    if (!kind) {
      throw invalid('signature', 'The signature is not the one of the address');
    }
    return {
      address,
      chainId: fields.chainId,
      kind,
      accountId: accountId(driver.namespace, address, kind, fields.chainId)
    };
  }

  /**
   * Parses a message with the driver of the allowed network of its chain.
   *
   * @internal
   */
  private async parse(
    message: string
  ): Promise<{ driver: BlockchainDriver; fields: SignInMessage }> {
    let parsed = false;
    for (const name of this.networks()) {
      const driver = await networkRegistry().driver(name);
      let fields: SignInMessage;
      try {
        fields = driver.parseSignInMessage(message);
      } catch (e) {
        if (isSignatureError(e)) {
          continue;
        }
        throw e;
      }
      parsed = true;
      if (fields.chainId === (await chainIdOf(driver))) {
        return { driver, fields };
      }
    }
    throw parsed
      ? invalid('chain', 'The chain of the message is not accepted')
      : invalid('message', 'The message is not a sign-in message (EIP-4361)');
  }

  /**
   * Returns the origin of a request when it is one of the websites of the sign-in, `undefined` for a request
   * telling none, which no browser sends.
   *
   * @internal
   */
  private requestOrigin(origin?: string): string | undefined {
    if (!origin) {
      return undefined;
    }
    if (!this.origins().includes(origin)) {
      throw invalid('domain', 'The request comes from another website');
    }
    return origin;
  }

  /**
   * Checks that a message was signed for one of the websites of the sign-in: the wallet shows its domain to the
   * user and compares it with the page asking for the signature, so a message of another website is a phishing one.
   * A request telling its origin is accepted with a message signed for that website only, never for another of the
   * allowed ones.
   *
   * @internal
   */
  private checkWebsite(fields: SignInMessage, origin?: string): void {
    let uri: URL | undefined;
    try {
      uri = new URL(fields.uri);
    } catch {
      uri = undefined;
    }
    const accepted = (origin ? [origin] : this.origins()).some((value) => {
      const origin = new URL(value);
      return (
        origin.host === fields.domain &&
        uri?.origin === origin.origin &&
        (fields.scheme === undefined || `${fields.scheme}:` === origin.protocol)
      );
    });
    if (!accepted) {
      throw invalid('domain', 'The message was signed for another website');
    }
  }

  /** @internal */
  private async useNonce(nonce: string): Promise<NonceData> {
    try {
      return await this._securityStore.useOneTimeToken<NonceData>(
        nonce,
        OneTimeTokenPurpose.WalletSignIn
      );
    } catch (e) {
      if (isAppweaverError(e) && e.is(ErrorCode.AuthInvalidToken)) {
        throw invalid('nonce', 'The nonce is unknown, used or expired');
      }
      throw e;
    }
  }

  /**
   * The driver of the allowed network of a chain, the first network without one.
   *
   * @internal
   */
  private async driverOf(chainId?: number): Promise<BlockchainDriver> {
    const networks = this.networks();
    const name =
      chainId === undefined
        ? networks[0]
        : await networkRegistry().findByChainId(chainId, networks);
    if (!name) {
      throw invalid('chain', `The chain ${chainId} is not accepted`);
    }
    return networkRegistry().driver(name);
  }

  /**
   * Registers the user of a wallet with its link, both or none. The placeholder address of the user proves
   * nothing: a user who already has it was not created by this wallet, so it is never signed in.
   *
   * @internal
   */
  private async register(wallet: VerifiedWallet): Promise<ConnectedAccount> {
    const local =
      wallet.kind === 'contract'
        ? `${wallet.address.toLowerCase()}.${wallet.chainId}`
        : wallet.address.toLowerCase();
    const domain = blockchainAuthConfig.EMAIL_DOMAIN;
    const taken = await this._authService.findByUsername(`${local}@${domain}`);
    const email = taken
      ? `${local}.${Date.now().toString(36)}@${domain}`
      : `${local}@${domain}`;
    try {
      return await runTransaction(async () => {
        const authUser = await this._authService.registerAuthUser(
          AuthSource.Wallet,
          email,
          undefined,
          undefined,
          { verifiedEmail: false }
        );
        logger.debug({ id: authUser.id }, 'User registered by a wallet');
        return this.createAccount(wallet, authUser.id);
      });
    } catch (e) {
      // Registered by a concurrent request of the same wallet
      const account = await this.findAccount(wallet.accountId).catch(
        () => null
      );
      if (!account) {
        throw e;
      }
      return account;
    }
  }

  /** @internal */
  private async findAccount(
    providerAccountId: string
  ): Promise<ConnectedAccount | null> {
    const service = this._accounts!;
    try {
      return await withoutPolicies(() =>
        service.single({ provider: WALLET_PROVIDER, providerAccountId })
      );
    } catch (e) {
      throw toDatabaseError(e);
    }
  }

  /** @internal */
  private async createAccount(
    wallet: VerifiedWallet,
    userId: ResourceId
  ): Promise<ConnectedAccount> {
    const service = this._accounts!;
    try {
      return await withoutPolicies(() =>
        service.create({
          provider: WALLET_PROVIDER,
          providerAccountId: wallet.accountId,
          lastLoginAt: new Date(),
          [uncapitalize(this._authUserService!.modelName)]: { id: userId }
        })
      );
    } catch (e) {
      throw toDatabaseError(e);
    }
  }

  /** @internal */
  private async update(
    id: ConnectedAccount['id'],
    data: { lastLoginAt: Date }
  ): Promise<void> {
    const service = this._accounts!;
    try {
      await withoutPolicies(() => service.update(id, data));
    } catch (e) {
      throw toDatabaseError(e);
    }
  }

  /**
   * The accounts of a user at every provider, the first linked first.
   *
   * @internal
   */
  private async userAccounts(authUser: AuthUser): Promise<ConnectedAccount[]> {
    try {
      return await this._accounts!.client.findMany({
        where: { [this.ownerKey()]: authUser.id },
        orderBy: { createdAt: 'asc' }
      });
    } catch (e) {
      throw toDatabaseError(e);
    }
  }

  /** @internal */
  private ownerId(account: ConnectedAccount): ResourceId {
    return (account as Record<string, any>)[this.ownerKey()];
  }

  /** @internal */
  private ownerKey(): string {
    return `${uncapitalize(this._authUserService!.modelName)}Id`;
  }
}

/**
 * The ID of the account of a wallet (CAIP-10): of every chain for a key, of its chain for a smart contract wallet.
 */
function accountId(
  namespace: string,
  address: string,
  kind: SignerKind,
  chainId: number
): string {
  return kind === 'contract'
    ? `${namespace}:${chainId}:${address.toLowerCase()}`
    : `${namespace}:${address.toLowerCase()}`;
}

function linkedWallet(account: ConnectedAccount): LinkedWallet {
  const parts = account.providerAccountId.split(':');
  return {
    address: parts[parts.length - 1],
    linkedAt: account.createdAt,
    lastLoginAt: account.lastLoginAt,
    ...(parts.length > 2 ? { chainId: Number(parts[1]) } : {})
  };
}

/** The statement of the message of an action, of one line, so it cannot add a field to the message. */
function statementOf(action: WalletAction): string {
  return action === 'link'
    ? LINK_STATEMENT
    : blockchainAuthConfig.STATEMENT.replace(/\s+/g, ' ').trim();
}

/** Checks the password confirming the link of a wallet to a user who has one. */
async function confirmPassword(
  authUser: AuthUser,
  password?: string
): Promise<void> {
  if (!authUser.passwordHash) {
    return;
  }
  if (!password) {
    throw new AuthError(
      ErrorCode.AuthPasswordRequired,
      'The password is required to link a wallet to the user'
    );
  }
  if (!(await checkPassword(password, authUser.passwordHash))) {
    logger.debug({ id: authUser.id }, 'Wallet link password rejected');
    throw new AuthError(
      ErrorCode.AuthInvalidCredentials,
      'Invalid user credentials'
    );
  }
}

/** The times of a message: not expired, already valid, and not issued in the future. */
function checkTimes(fields: SignInMessage): void {
  const now = Date.now();
  if (fields.expirationTime && fields.expirationTime.getTime() <= now) {
    throw invalid('expired', 'The message expired');
  }
  if (fields.notBefore && fields.notBefore.getTime() > now + CLOCK_SKEW) {
    throw invalid('notBefore', 'The message is not valid yet');
  }
  if (fields.issuedAt && fields.issuedAt.getTime() > now + CLOCK_SKEW) {
    throw invalid('issuedAt', 'The message was issued in the future');
  }
}

async function chainIdOf(driver: BlockchainDriver): Promise<number> {
  return driver.network.chainId ?? (await driver.getChainId());
}

function isSignatureError(error: unknown): boolean {
  return (
    isAppweaverError(error) && error.is(ErrorCode.BlockchainSignatureInvalid)
  );
}

function invalid(reason: string, message: string): BlockchainError {
  return new BlockchainError(ErrorCode.BlockchainSignatureInvalid, message, {
    reason
  });
}
