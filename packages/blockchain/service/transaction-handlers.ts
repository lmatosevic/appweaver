import { BlockchainTransactionEvent } from '../types';

/** Handles what became of a stored transaction, retried when it throws, so it may run more than once for it. */
export type BlockchainTransactionHandler = (
  event: BlockchainTransactionEvent
) => unknown | Promise<unknown>;

const HANDLERS = Symbol.for('appweaver.BlockchainTransactionHandlers');
const globals = globalThis as {
  [HANDLERS]?: Set<BlockchainTransactionHandler>;
};
const handlers = (globals[HANDLERS] ??=
  new Set<BlockchainTransactionHandler>());

/**
 * Handles the transactions the application sent once they are final: `confirmed` with the confirmations of their
 * network, `failed` when they reverted, `dropped` when another transaction took their nonce. Delivered at least once, with the
 * transactions stored (`blockchain.transactions.enabled` and the `@appweaver/data` module).
 *
 * @example
 * onBlockchainTransaction(async ({ type, transaction }) => {
 *   if (type === 'confirmed' && transaction.reference === 'payout') {
 *     await markPaid(transaction.metadata?.payoutId as string);
 *   }
 * });
 *
 * @param {BlockchainTransactionHandler} handler - Handles an event.
 * @return {Function} Removes the handler.
 */
export function onBlockchainTransaction(
  handler: BlockchainTransactionHandler
): () => void {
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
  };
}

/**
 * Returns the handlers of the transaction events.
 *
 * @return {ReadonlySet<BlockchainTransactionHandler>} The handlers.
 */
export function blockchainTransactionHandlers(): ReadonlySet<BlockchainTransactionHandler> {
  return handlers;
}
