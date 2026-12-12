import {
  blockchainTransactionHandlers,
  onBlockchainTransaction
} from '../../service/transaction-handlers';

describe('transaction handlers', () => {
  beforeEach(() => {
    (blockchainTransactionHandlers() as Set<unknown>).clear();
  });

  describe('onBlockchainTransaction', () => {
    test('registers a handler of the transaction events', () => {
      const handler = jest.fn();
      const other = jest.fn();

      onBlockchainTransaction(handler);
      onBlockchainTransaction(other);
      onBlockchainTransaction(handler);

      expect([...blockchainTransactionHandlers()]).toEqual([handler, other]);
    });

    test('returns a function removing the handler', () => {
      const handler = jest.fn();
      const other = jest.fn();
      const remove = onBlockchainTransaction(handler);
      onBlockchainTransaction(other);

      remove();
      remove();

      expect([...blockchainTransactionHandlers()]).toEqual([other]);
    });
  });

  describe('blockchainTransactionHandlers', () => {
    test('returns the handlers every copy of the module shares', () => {
      expect(blockchainTransactionHandlers().size).toBe(0);
      expect(blockchainTransactionHandlers()).toBe(
        (globalThis as Record<symbol, unknown>)[
          Symbol.for('appweaver.BlockchainTransactionHandlers')
        ]
      );
    });
  });
});
