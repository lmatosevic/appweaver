import { ChainTransaction } from '../types';

/**
 * Tells whether a transaction of a chain is final: in a block with its confirmations on top, so a reorganization of
 * the chain replaces it no more. A `failed` one is final only then too, since its block may be replaced by one it
 * succeeds in.
 *
 * @param {ChainTransaction} transaction - The transaction, as `getTransaction` reads it.
 * @param {number} confirmations - The blocks on top of its block, i.e. the `confirmations` of its network.
 * @return {boolean} `true` for a final transaction.
 */
export function isFinal(
  transaction: ChainTransaction,
  confirmations: number
): boolean {
  return (
    transaction.status !== 'pending' &&
    transaction.confirmations > confirmations
  );
}
