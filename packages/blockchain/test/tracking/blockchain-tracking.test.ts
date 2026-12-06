import { onContractEvent } from '../../contract/contract-listeners';
import { mockAddress } from '../../driver/mock-driver';
import { onBlockchainTransaction } from '../../service/transaction-handlers';
import { BlockchainTracking } from '../../tracking/blockchain-tracking';
import { EventPoller } from '../../tracking/event-poller';
import { TransactionTracker } from '../../tracking/transaction-tracker';
import { MOCK_WALLET_KEY } from '../../wallet/wallet-registry';
import {
  clearBlockchainOverrides,
  useBlockchain
} from '../fixtures/blockchain-app';

const token = mockAddress('token');

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('BlockchainTracking', () => {
  afterAll(() => {
    clearBlockchainOverrides();
  });

  test('holds the tracker of the transactions and the poller of the events', () => {
    const { tracking } = useBlockchain({}, { database: true });

    expect(tracking!.transactions).toBeInstanceOf(TransactionTracker);
    expect(tracking!.events).toBeInstanceOf(EventPoller);
  });

  test('delivers the records itself without a queue', async () => {
    const app = useBlockchain(
      { BLOCKCHAIN_CONFIRMATIONS: 0 },
      { database: true }
    );
    const handled: string[] = [];
    onContractEvent(
      {
        name: 'transfers',
        contract: { abi: 'erc20', address: token },
        fromBlock: 0n
      },
      async (event) => void handled.push(event.event)
    );
    app.chain.emit(token, 'Transfer', { value: 1n });

    await app.tracking!.events.poll();

    expect(handled).toEqual(['Transfer']);
  });

  describe('processJob', () => {
    test('registers the worker of the blockchain queue with its concurrency', () => {
      const app = useBlockchain(
        { BLOCKCHAIN_QUEUE_CONCURRENCY: 2 },
        { database: true, queue: true }
      );
      const queue = { addWorker: jest.fn(), onFailed: jest.fn() };
      app.queue!.get = jest.fn().mockReturnValue(queue);

      // Created again on the spied queue
      new BlockchainTracking();

      expect(app.queue!.get).toHaveBeenCalledWith('blockchain');
      expect(queue.addWorker).toHaveBeenCalledWith(expect.any(Function), {
        concurrency: 2
      });
      expect(queue.onFailed).toHaveBeenCalledWith(expect.any(Function));
    });

    test('tells the handlers of a final transaction', async () => {
      const app = useBlockchain(
        { BLOCKCHAIN_CONFIRMATIONS: 1 },
        { database: true, queue: true }
      );
      const tracker = app.tracking!.transactions;
      const types: string[] = [];
      onBlockchainTransaction(({ type }) => void types.push(type));
      const from = mockAddress(MOCK_WALLET_KEY);
      const record = (await tracker.begin({
        network: 'mock',
        wallet: 'mock',
        fromAddress: from,
        toAddress: token,
        value: 1n,
        nonce: 0
      }))!;
      await tracker.submitted(
        record.id,
        app.chain.send(from, token, 1n, undefined)
      );
      await tracker.monitor(new Date(), 10);
      await flush();

      await app.tracking!.processJob({
        name: 'blockchain',
        data: { kind: 'transaction', id: record.id },
        returnvalue: undefined
      });

      expect(types).toEqual(['confirmed']);
    });

    test('hands a stored event to its listener', async () => {
      const app = useBlockchain(
        { BLOCKCHAIN_CONFIRMATIONS: 0 },
        { database: true, queue: true }
      );
      const handled: string[] = [];
      onContractEvent(
        {
          name: 'transfers',
          contract: { abi: 'erc20', address: token },
          fromBlock: 0n
        },
        async (event) => void handled.push(event.event)
      );
      app.chain.emit(token, 'Transfer', { value: 1n });
      await app.tracking!.events.poll();
      expect(handled).toHaveLength(0);

      expect(await app.queue!.run()).toEqual([]);

      expect(handled).toEqual(['Transfer']);
    });

    test('logs the failure of a job', async () => {
      const app = useBlockchain(
        { BLOCKCHAIN_CONFIRMATIONS: 0 },
        { database: true, queue: true }
      );
      onContractEvent(
        {
          name: 'transfers',
          contract: { abi: 'erc20', address: token },
          fromBlock: 0n
        },
        async () => {
          throw new Error('handler down');
        }
      );
      app.chain.emit(token, 'Transfer', { value: 1n });
      await app.tracking!.events.poll();

      const errors = await app.queue!.run();

      expect(errors.map((error) => error.message)).toEqual(['handler down']);
      // A failure without its job, as some queues report it
      expect(() =>
        app.queue!.failed.get('blockchain')!(
          undefined as never,
          new Error('lost')
        )
      ).not.toThrow();
    });
  });
});
