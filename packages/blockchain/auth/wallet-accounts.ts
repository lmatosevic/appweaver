import { AuthSource, ResourceId, uncapitalize } from '@appweaver/common';
import { injectService } from '@appweaver/core';
import {
  ConnectedAccount,
  ConnectedAccountResourceService,
  resourceAuthService,
  toDatabaseError,
  withoutPolicies
} from '@appweaver/data';
import { LinkedWallet, SignerKind } from '../types';

/** The provider of the `ConnectedAccount` records of the wallets. */
export const WALLET_PROVIDER: string = AuthSource.Wallet;

/**
 * The wallets linked to the users, defined with a database: the `ConnectedAccount` records of the `wallet` provider
 * the wallet sign-in writes, read by `BlockchainService.findWalletUser` and `getLinkedWallets`. The ID of an account
 * is the one of CAIP-10, of every chain for a wallet signing with its key (`eip155:<address>`), of its chain for a
 * smart contract wallet (`eip155:<chainId>:<address>`).
 */
export class WalletAccounts {
  /** Tells whether a wallet can be linked: the application has an auth model and the `ConnectedAccount` table. */
  public available(): boolean {
    return !!this.service() && !!resourceAuthService();
  }

  /** Returns the ID of the account of a wallet. */
  public accountId(
    namespace: string,
    address: string,
    kind: SignerKind,
    chainId?: number
  ): string {
    return kind === 'contract'
      ? `${namespace}:${chainId}:${address.toLowerCase()}`
      : `${namespace}:${address.toLowerCase()}`;
  }

  /** Returns the account with an ID, `null` for a wallet linked to no user. */
  public async find(accountId: string): Promise<ConnectedAccount | null> {
    const service = this.service()!;
    try {
      return await withoutPolicies(() =>
        service.single({
          provider: WALLET_PROVIDER,
          providerAccountId: accountId
        })
      );
    } catch (e) {
      throw toDatabaseError(e);
    }
  }

  /** Links the wallet of an account ID to a user. */
  public async create(
    accountId: string,
    userId: ResourceId
  ): Promise<ConnectedAccount> {
    const service = this.service()!;
    try {
      return await withoutPolicies(() =>
        service.create({
          provider: WALLET_PROVIDER,
          providerAccountId: accountId,
          lastLoginAt: new Date(),
          [uncapitalize(resourceAuthService()!.modelName)]: { id: userId }
        })
      );
    } catch (e) {
      throw toDatabaseError(e);
    }
  }

  /** Records a sign-in of an account. */
  public async touch(id: ConnectedAccount['id']): Promise<void> {
    const service = this.service()!;
    try {
      await withoutPolicies(() =>
        service.update(id, { lastLoginAt: new Date() })
      );
    } catch (e) {
      throw toDatabaseError(e);
    }
  }

  /** Unlinks accounts. */
  public async remove(ids: ConnectedAccount['id'][]): Promise<void> {
    const service = this.service()!;
    try {
      for (const id of ids) {
        await withoutPolicies(() => service.delete(id));
      }
    } catch (e) {
      throw toDatabaseError(e);
    }
  }

  /** Returns the accounts of a user at every provider, the first linked first. */
  public async ofUser(userId: ResourceId): Promise<ConnectedAccount[]> {
    try {
      return await this.service()!.client.findMany({
        where: { [this.ownerKey()]: userId },
        orderBy: { createdAt: 'asc' }
      });
    } catch (e) {
      throw toDatabaseError(e);
    }
  }

  /** Returns the ID of the user of an account. */
  public ownerId(account: ConnectedAccount): ResourceId {
    return (account as Record<string, any>)[this.ownerKey()];
  }

  /** Returns the wallet of an account. */
  public wallet(account: ConnectedAccount): LinkedWallet {
    const parts = account.providerAccountId.split(':');
    return {
      address: parts[parts.length - 1],
      linkedAt: account.createdAt,
      lastLoginAt: account.lastLoginAt,
      ...(parts.length > 2 ? { chainId: Number(parts[1]) } : {})
    };
  }

  /**
   * Returns the ID of the user an address is linked to: as a wallet signing with its key, otherwise as a smart
   * contract wallet of the chain. `null` for an address linked to no user.
   */
  public async findUser(
    namespace: string,
    address: string,
    chainId?: number
  ): Promise<ResourceId | null> {
    if (!this.available()) {
      return null;
    }
    const account =
      (await this.find(this.accountId(namespace, address, 'key'))) ??
      (chainId === undefined
        ? null
        : await this.find(
            this.accountId(namespace, address, 'contract', chainId)
          ));
    return account ? this.ownerId(account) : null;
  }

  /** Returns the wallets linked to a user, the first linked first. */
  public async wallets(userId: ResourceId): Promise<LinkedWallet[]> {
    if (!this.available()) {
      return [];
    }
    return (await this.ofUser(userId))
      .filter((account) => account.provider === WALLET_PROVIDER)
      .map((account) => this.wallet(account));
  }

  /** @internal */
  private service(): ConnectedAccountResourceService | undefined {
    return injectService('ConnectedAccount', false) as
      | ConnectedAccountResourceService
      | undefined;
  }

  /** @internal */
  private ownerKey(): string {
    return `${uncapitalize(resourceAuthService()!.modelName)}Id`;
  }
}
