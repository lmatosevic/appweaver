import { createLogger, Memory } from '@appweaver/common';
import { inject } from '@appweaver/core';
import { BlockchainDriver } from '../driver/blockchain-driver';

const logger = createLogger('blockchain');

/**
 * How long the last nonce of an address is trusted over the count of the node: remembered that long after its
 * transaction, and no longer than that while the count of the node stands still, a node having lost the
 * transactions it does not count by then.
 */
const NONCE_TTL = 120_000;

/** The last nonce sent, with the count of the node at that time and since when that count stands still. */
type StoredNonce = { nonce: number; counted: number; since: number };

/**
 * Gives the transactions of an address their nonces one at a time: in the process by a chain of promises, across the
 * instances by a lock of the `Memory` provider. The nonce is the one the node counts, or the one after the last
 * nonce sent, when the node answering has not seen that transaction yet.
 */
export class NonceManager {
  /** @internal */
  private readonly _memory = inject(Memory, false);
  /** @internal */
  private readonly _queues = new Map<string, Promise<unknown>>();

  /**
   * Runs the sending of a transaction with the next nonce of its address, after the ones sent before it.
   *
   * @param {BlockchainDriver} driver - The driver of the network.
   * @param {string} address - The address sending.
   * @param {Function} send - Sends the transaction with the nonce, the nonce counted as used once it resolves.
   * @param {number} [nonce] - A nonce the call sets itself, i.e. to replace a pending transaction.
   * @return {Promise<Object>} The result of the sending.
   */
  public run<T>(
    driver: BlockchainDriver,
    address: string,
    send: (nonce: number) => Promise<T>,
    nonce?: number
  ): Promise<T> {
    const key = `blockchain:nonce:${driver.network.name}:${address.toLowerCase()}`;
    const previous = this._queues.get(key) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(() => this.locked(key, driver, address, send, nonce));
    this._queues.set(key, next);
    void next
      .catch(() => undefined)
      .then(() => {
        if (this._queues.get(key) === next) {
          this._queues.delete(key);
        }
      });
    return next;
  }

  /** @internal */
  private async locked<T>(
    key: string,
    driver: BlockchainDriver,
    address: string,
    send: (nonce: number) => Promise<T>,
    fixed?: number
  ): Promise<T> {
    const memory = this._memory;
    const { timeout, maxRetries } = driver.network;
    const lock = await memory?.lock(key, {
      // Held longer than a send retried on a slow node lasts
      expireMs: Math.max(60_000, 2 * timeout * (maxRetries + 1)),
      retryCount: 300,
      retryDelay: 100
    });
    try {
      if (fixed !== undefined) {
        return await send(fixed);
      }
      const counted = await driver.getNonce(address);
      const stored = await memory?.get<StoredNonce>(key);
      let nonce = counted;
      let since = Date.now();
      if (stored && stored.nonce >= counted) {
        const still = stored.counted === counted ? stored.since : since;
        if (since - still < NONCE_TTL) {
          nonce = stored.nonce + 1;
          since = still;
        }
      }
      const result = await send(nonce);
      // The transaction is sent: a failure to remember its nonce must not fail the call
      await memory
        ?.set(key, { nonce, counted, since } satisfies StoredNonce, NONCE_TTL)
        .catch((error) =>
          logger.warn(
            { err: error, network: driver.network.name, address, nonce },
            'Remembering the nonce of a sent blockchain transaction failed'
          )
        );
      return result;
    } finally {
      await lock?.release().catch(() => false);
    }
  }
}
