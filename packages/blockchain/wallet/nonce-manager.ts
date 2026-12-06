import { Memory } from '@appweaver/common';
import { inject } from '@appweaver/core';
import { BlockchainDriver } from '../driver/blockchain-driver';

/** How long the last nonce of an address is remembered, a node not knowing its transaction after it forgetting it. */
const NONCE_TTL = 120_000;

type StoredNonce = { nonce: number };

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
    const lock = await memory?.lock(key, {
      expireMs: 60_000,
      retryCount: 300,
      retryDelay: 100
    });
    try {
      let nonce = fixed;
      if (nonce === undefined) {
        const counted = await driver.getNonce(address);
        const stored = await memory?.get<StoredNonce>(key);
        nonce = stored && stored.nonce >= counted ? stored.nonce + 1 : counted;
      }
      const result = await send(nonce);
      if (fixed === undefined) {
        await memory?.set(key, { nonce } satisfies StoredNonce, NONCE_TTL);
      }
      return result;
    } finally {
      await lock?.release().catch(() => false);
    }
  }
}
