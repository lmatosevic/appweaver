import { ChainTransaction, ChainTransactionStatus } from '../../types';
import { isFinal } from '../../utils/transaction-util';

const transaction = (
  status: ChainTransactionStatus,
  confirmations: number
): ChainTransaction => ({
  hash: '0xhash',
  from: '0x1',
  to: '0x2',
  value: 0n,
  nonce: 0,
  status,
  confirmations
});

describe('isFinal', () => {
  test('is final with the confirmations on top of the block of the transaction', () => {
    // `confirmations` of a transaction counts its own block
    expect(isFinal(transaction('success', 3), 3)).toBe(false);
    expect(isFinal(transaction('success', 4), 3)).toBe(true);
    expect(isFinal(transaction('success', 9), 3)).toBe(true);
  });

  test('is final in its block with no confirmations asked', () => {
    expect(isFinal(transaction('success', 1), 0)).toBe(true);
    expect(isFinal(transaction('success', 0), 0)).toBe(false);
  });

  test('waits the confirmations of a failed transaction too', () => {
    expect(isFinal(transaction('failed', 1), 1)).toBe(false);
    expect(isFinal(transaction('failed', 2), 1)).toBe(true);
  });

  test('is never final while the transaction is pending', () => {
    expect(isFinal(transaction('pending', 0), 0)).toBe(false);
    expect(isFinal(transaction('pending', 5), 0)).toBe(false);
  });
});
