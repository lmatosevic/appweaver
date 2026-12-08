import {
  contractListeners,
  onContractEvent,
  removeContractListener
} from '../../contract/contract-listeners';

describe('contract listeners', () => {
  beforeEach(() => {
    removeContractListener();
  });

  afterAll(() => {
    removeContractListener();
  });

  describe('onContractEvent', () => {
    test('registers a listener with its handler under its name', () => {
      const handler = jest.fn();

      onContractEvent(
        {
          name: 'deposits',
          contract: 'vault',
          event: 'Deposit',
          network: 'sepolia',
          filter: { to: '0x1' },
          fromBlock: 10n,
          confirmations: 1
        },
        handler
      );

      expect(contractListeners().get('deposits')).toEqual({
        name: 'deposits',
        contract: 'vault',
        event: 'Deposit',
        network: 'sepolia',
        filter: { to: '0x1' },
        fromBlock: 10n,
        confirmations: 1,
        handler
      });
    });

    test('throws for a name that is already registered', () => {
      onContractEvent({ name: 'deposits', contract: 'vault' }, jest.fn());

      expect(() =>
        onContractEvent({ name: 'deposits', contract: 'token' }, jest.fn())
      ).toThrow(
        expect.objectContaining({
          code: 'CONFIGURATION_INVALID',
          message: expect.stringContaining(
            "The contract event listener 'deposits' is already registered"
          )
        })
      );
      expect(contractListeners().get('deposits')?.contract).toBe('vault');
    });

    test('returns a function removing the listener', () => {
      const remove = onContractEvent(
        { name: 'deposits', contract: 'vault' },
        jest.fn()
      );
      onContractEvent({ name: 'transfers', contract: 'token' }, jest.fn());

      remove();
      remove();

      expect([...contractListeners().keys()]).toEqual(['transfers']);
    });
  });

  describe('removeContractListener', () => {
    beforeEach(() => {
      onContractEvent({ name: 'deposits', contract: 'vault' }, jest.fn());
      onContractEvent({ name: 'transfers', contract: 'token' }, jest.fn());
    });

    test('removes a listener by its name', () => {
      removeContractListener('deposits');
      removeContractListener('unknown');

      expect([...contractListeners().keys()]).toEqual(['transfers']);
    });

    test('removes every listener without a name', () => {
      removeContractListener();

      expect(contractListeners().size).toBe(0);
    });
  });

  describe('contractListeners', () => {
    test('returns the listeners in the order they were registered', () => {
      onContractEvent({ name: 'b', contract: 'vault' }, jest.fn());
      onContractEvent({ name: 'a', contract: 'vault' }, jest.fn());

      expect([...contractListeners().keys()]).toEqual(['b', 'a']);
    });
  });
});
