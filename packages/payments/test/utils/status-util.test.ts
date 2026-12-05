import {
  ACTIVE_SUBSCRIPTION_STATUSES,
  canTransition,
  FINAL_TRANSACTION_STATUSES,
  isFinalStatus,
  OPEN_STATUSES,
  statusesBefore
} from '../../utils/status-util';

describe('status-util', () => {
  describe('canTransition', () => {
    test('moves a payment forward only', () => {
      expect(canTransition('pending', 'succeeded')).toBe(true);
      expect(canTransition('requiresAction', 'failed')).toBe(true);
      expect(canTransition('authorized', 'succeeded')).toBe(true);
      expect(canTransition('failed', 'succeeded')).toBe(true);
      expect(canTransition('authorized', 'pending')).toBe(false);
      expect(canTransition('succeeded', 'failed')).toBe(false);
      expect(canTransition('succeeded', 'succeeded')).toBe(false);
      expect(canTransition('canceled', 'pending')).toBe(false);
    });
  });

  describe('statusesBefore', () => {
    test('returns the states a payment may come from', () => {
      expect(statusesBefore('succeeded')).toEqual([
        'pending',
        'requiresAction',
        'processing',
        'authorized',
        'failed'
      ]);
      expect(statusesBefore('pending')).toEqual(['requiresAction', 'failed']);
    });
  });

  describe('isFinalStatus', () => {
    test('tells a paid or canceled payment from the others', () => {
      expect(isFinalStatus('succeeded')).toBe(true);
      expect(isFinalStatus('canceled')).toBe(true);
      expect(isFinalStatus('failed')).toBe(false);
      expect(OPEN_STATUSES.some(isFinalStatus)).toBe(false);
    });
  });

  test('lists the active subscription and the final ledger states', () => {
    expect(ACTIVE_SUBSCRIPTION_STATUSES).toEqual(['trialing', 'active']);
    expect(FINAL_TRANSACTION_STATUSES).toContain('succeeded');
    expect(FINAL_TRANSACTION_STATUSES).not.toContain('pending');
  });
});
