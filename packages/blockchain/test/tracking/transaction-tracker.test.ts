import { createLogger, ErrorCode } from '@appweaver/common';
import { mockAddress } from '../../driver/mock-driver';
import { onBlockchainTransaction } from '../../service/transaction-handlers';
import { BlockchainStore } from '../../tracking/blockchain-store';
import {
  TrackedTransaction,
  TransactionTracker
} from '../../tracking/transaction-tracker';
import { BlockchainTransactionEvent } from '../../types';
import { MOCK_WALLET_KEY } from '../../wallet/wallet-registry';
import {
  BlockchainApp,
  clearBlockchainOverrides,
  useBlockchain
} from '../fixtures/blockchain-app';

const from = mockAddress(MOCK_WALLET_KEY);
const to = mockAddress('receiver');

const tracked = (
  overrides: Partial<TrackedTransaction> = {}
): TrackedTransaction => ({
  network: 'mock',
  wallet: 'mock',
  fromAddress: from,
  toAddress: to,
  value: 5n,
  nonce: 0,
  hash: '0xhash',
  ...overrides
});

const minutes = (count: number) => new Date(Date.now() + count * 60_000);

describe('TransactionTracker', () => {
  let app: BlockchainApp;
  let tracker: TransactionTracker;
  let events: BlockchainTransactionEvent[];

  const use = (
    overrides: Record<string, unknown> = {},
    options: { queue?: boolean } = {}
  ) => {
    app = useBlockchain(
      { BLOCKCHAIN_CONFIRMATIONS: 0, ...overrides },
      { database: true, ...options }
    );
    tracker = app.tracking!.transactions;
    events = [];
    onBlockchainTransaction((event) => void events.push(event));
  };

  let sent = 0;

  /** Stores a signed transaction and sends it on the mock chain, a node accepting it unless told otherwise. */
  const send = async (accepted: boolean = true) => {
    const hash = `0xhash${sent++}`;
    const record = (await tracker.begin(
      tracked({ nonce: app.chain.nonce(from), hash })
    ))!;
    app.chain.send(from, to, 5n, undefined, undefined, hash);
    if (accepted) {
      await tracker.submitted(record.id);
    }
    return { id: record.id, hash };
  };

  const row = (id: string) => app.tables.BlockchainTransaction.one({ id })!;

  beforeEach(() => use());

  afterEach(() => {
    jest.useRealTimers();
  });

  afterAll(() => {
    clearBlockchainOverrides();
  });

  describe('enabled', () => {
    test('tells the transactions are stored with their table', () => {
      expect(tracker.enabled()).toBe(true);
    });

    test('tells they are not with the feature off', () => {
      use({ BLOCKCHAIN_TRANSACTIONS_ENABLED: false });

      expect(tracker.enabled()).toBe(false);
    });

    test('tells they are not without the table', () => {
      useBlockchain();

      expect(
        new TransactionTracker(new BlockchainStore(), async () => {}).enabled()
      ).toBe(false);
    });
  });

  describe('begin', () => {
    test('stores the signed transaction as pending with its hash, its value as a decimal string', async () => {
      const record = await tracker.begin(
        tracked({
          value: 2n ** 200n,
          token: '0xtoken',
          reference: 'payout',
          metadata: { orderId: 7 }
        })
      );

      expect(record).toMatchObject({
        network: 'mock',
        wallet: 'mock',
        fromAddress: from,
        toAddress: to,
        value: (2n ** 200n).toString(),
        status: 'pending',
        nonce: 0,
        hash: '0xhash',
        token: '0xtoken',
        reference: 'payout',
        metadata: { orderId: 7 }
      });
      expect(row(record!.id).notifyAttempts).toBe(0);
    });

    test('stores nothing with the feature off', async () => {
      use({ BLOCKCHAIN_TRANSACTIONS_ENABLED: false });

      expect(await tracker.begin(tracked())).toBeUndefined();
      expect(app.tables.BlockchainTransaction.rows).toHaveLength(0);
    });
  });

  describe('submitted', () => {
    test('marks the transaction as accepted by a node', async () => {
      const record = (await tracker.begin(tracked()))!;

      await tracker.submitted(record.id);

      expect(row(record.id)).toMatchObject({
        status: 'submitted',
        hash: '0xhash',
        submittedAt: expect.any(Date)
      });
    });

    test('leaves a transaction that is not pending anymore', async () => {
      const record = (await tracker.begin(tracked()))!;
      await tracker.rejected(record.id, new Error('refused'));

      await tracker.submitted(record.id);

      expect(row(record.id).status).toBe('failed');
      expect(row(record.id).submittedAt).toBeUndefined();
    });
  });

  describe('unanswered', () => {
    test('keeps the transaction pending, with why no node answered', async () => {
      const record = (await tracker.begin(tracked()))!;

      await tracker.unanswered(record.id, new Error('timeout'));

      expect(row(record.id)).toMatchObject({
        status: 'pending',
        hash: '0xhash',
        lastError: 'timeout'
      });
      expect(row(record.id).finalizedAt).toBeUndefined();
    });

    test('leaves a transaction that is not pending anymore', async () => {
      const record = (await tracker.begin(tracked()))!;
      await tracker.submitted(record.id);

      await tracker.unanswered(record.id, new Error('timeout'));

      expect(row(record.id).lastError).toBeUndefined();
    });
  });

  describe('rejected', () => {
    test('marks the transaction as failed, without an event', async () => {
      const record = (await tracker.begin(tracked()))!;

      await tracker.rejected(record.id, new Error('insufficient funds'));
      await tracker.monitor(minutes(10), 100);

      expect(row(record.id)).toMatchObject({
        status: 'failed',
        notifiedStatus: 'failed',
        lastError: 'insufficient funds',
        finalizedAt: expect.any(Date)
      });
      expect(events).toHaveLength(0);
    });

    test('stores the text of a value that is not an error', async () => {
      const record = (await tracker.begin(tracked()))!;

      await tracker.rejected(record.id, 'refused');

      expect(row(record.id).lastError).toBe('refused');
    });
  });

  describe('get', () => {
    test('returns the record', async () => {
      const { id, hash } = await send();

      expect(await tracker.get(id)).toMatchObject({ id, hash });
    });

    test('fails for an unknown ID', async () => {
      await expect(tracker.get('missing')).rejects.toMatchObject({
        code: ErrorCode.BlockchainTransactionNotFound,
        details: { id: 'missing' }
      });
    });
  });

  describe('monitor', () => {
    test('does nothing with the feature off', async () => {
      use({ BLOCKCHAIN_TRANSACTIONS_ENABLED: false });

      expect(await tracker.monitor(new Date(), 100)).toBe(0);
    });

    test('confirms a transaction with the confirmations of its network on top of its block', async () => {
      use({ BLOCKCHAIN_CONFIRMATIONS: 2 });
      const { id, hash } = await send();

      app.chain.mine();
      expect(await tracker.monitor(new Date(), 100)).toBe(0);
      expect(row(id).status).toBe('submitted');

      app.chain.mine();
      expect(await tracker.monitor(new Date(), 100)).toBe(1);

      expect(row(id)).toMatchObject({
        status: 'confirmed',
        notifiedStatus: 'confirmed',
        blockNumber: app.chain.transaction(hash)!.blockNumber,
        fee: expect.stringMatching(/^\d+$/),
        finalizedAt: expect.any(Date)
      });
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        type: 'confirmed',
        transaction: { id, hash, status: 'confirmed' }
      });
    });

    test('leaves a transaction that is not in a block', async () => {
      use({ BLOCKCHAIN_CONFIRMATIONS: 0 });
      app.chain.autoMine = false;
      const { id } = await send();

      expect(await tracker.monitor(new Date(), 100)).toBe(0);
      expect(row(id).status).toBe('submitted');

      // A network without confirmations still waits for the block
      app.chain.mine();
      expect(await tracker.monitor(new Date(), 100)).toBe(1);
      expect(row(id).status).toBe('confirmed');
    });

    test('fails a reverted transaction', async () => {
      app.chain.revertNext();
      const { id } = await send();

      expect(await tracker.monitor(new Date(), 100)).toBe(1);

      expect(row(id)).toMatchObject({
        status: 'failed',
        lastError: 'The transaction reverted',
        notifiedStatus: 'failed'
      });
      expect(events.map(({ type }) => type)).toEqual(['failed']);
    });

    test('fails a reverted transaction only with its confirmations, as its block may be replaced', async () => {
      use({ BLOCKCHAIN_CONFIRMATIONS: 1 });
      app.chain.revertNext();
      const { id } = await send();

      expect(await tracker.monitor(new Date(), 100)).toBe(0);
      expect(row(id).status).toBe('submitted');
      expect(events).toHaveLength(0);

      app.chain.mine();
      expect(await tracker.monitor(new Date(), 100)).toBe(1);
      expect(row(id).status).toBe('failed');
    });

    test('follows a transaction no node answered the broadcast of by its hash', async () => {
      const { id, hash } = await send(false);
      await tracker.unanswered(id, new Error('timeout'));

      expect(await tracker.monitor(new Date(), 100)).toBe(1);

      expect(row(id)).toMatchObject({ status: 'confirmed', hash });
      expect(events.map(({ type }) => type)).toEqual(['confirmed']);
    });

    test('drops a replaced transaction after the drop time', async () => {
      use({ BLOCKCHAIN_TRANSACTIONS_DROP_AFTER: '1h' });
      const { id, hash } = await send();
      app.chain.drop(hash);

      expect(await tracker.monitor(minutes(30), 100)).toBe(0);
      expect(row(id).status).toBe('submitted');

      expect(await tracker.monitor(minutes(61), 100)).toBe(1);

      expect(row(id).status).toBe('dropped');
      expect(events.map(({ type }) => type)).toEqual(['dropped']);
    });

    test('keeps a transaction no node knows open until another one uses its nonce', async () => {
      use({ BLOCKCHAIN_TRANSACTIONS_DROP_AFTER: '1h' });
      const warn = jest
        .spyOn(createLogger('blockchain'), 'warn')
        .mockImplementation();
      const record = (await tracker.begin(tracked({ hash: '0xunsent' })))!;

      expect(await tracker.monitor(minutes(61), 100)).toBe(0);
      expect(await tracker.monitor(minutes(120), 100)).toBe(0);
      expect(row(record.id).status).toBe('pending');
      expect(warn).toHaveBeenCalledTimes(1);

      const { id } = await send();
      expect(await tracker.monitor(minutes(121), 100)).toBe(2);
      expect(row(record.id).status).toBe('dropped');
      expect(row(id).status).toBe('confirmed');
      warn.mockRestore();
    });

    test('waits for the confirmations of the transaction using the nonce', async () => {
      use({
        BLOCKCHAIN_TRANSACTIONS_DROP_AFTER: '1h',
        BLOCKCHAIN_CONFIRMATIONS: 2
      });
      const record = (await tracker.begin(tracked({ hash: '0xunsent' })))!;
      await send();

      await tracker.monitor(minutes(61), 100);
      expect(row(record.id).status).toBe('pending');

      app.chain.mine();
      await tracker.monitor(minutes(61), 100);
      expect(row(record.id).status).toBe('dropped');
    });

    test('reads the nonce no deeper than the state a node keeps', async () => {
      use({
        BLOCKCHAIN_TRANSACTIONS_DROP_AFTER: '1h',
        BLOCKCHAIN_CONFIRMATIONS: 500
      });
      await tracker.begin(tracked({ hash: '0xunsent' }));
      const getNonce = jest.spyOn(await app.service.driver('mock'), 'getNonce');

      await tracker.monitor(minutes(61), 100);

      expect(getNonce).toHaveBeenCalledWith(from, { confirmations: 100 });
    });

    test('never drops a transaction that used its nonce itself, unknown to the first node asked', async () => {
      use({ BLOCKCHAIN_TRANSACTIONS_DROP_AFTER: '1h' });
      const { id } = await send();
      jest
        .spyOn(await app.service.driver('mock'), 'getTransaction')
        .mockResolvedValueOnce(null);

      expect(await tracker.monitor(minutes(61), 100)).toBe(0);
      expect(await tracker.monitor(minutes(61), 100)).toBe(1);

      expect(row(id).status).toBe('confirmed');
    });

    test('goes on after a transaction it cannot read', async () => {
      const unknown = (await tracker.begin(tracked({ network: 'gone' })))!;
      await tracker.submitted(unknown.id);
      const { id } = await send();

      expect(await tracker.monitor(new Date(), 100)).toBe(1);

      expect(row(unknown.id).status).toBe('submitted');
      expect(row(id).status).toBe('confirmed');
    });

    test('leaves the other transactions of a failing network to the next run', async () => {
      use({
        BLOCKCHAIN_DEFAULT_NETWORK: 'mock',
        BLOCKCHAIN_NETWORKS: { side: { driver: 'mock' } }
      });
      const first = (await tracker.begin(
        tracked({ network: 'side', hash: '0xside1' })
      ))!;
      const second = (await tracker.begin(
        tracked({ network: 'side', hash: '0xside2' })
      ))!;
      const { id } = await send();
      const getTransaction = jest
        .spyOn(await app.service.driver('side'), 'getTransaction')
        .mockRejectedValue(new Error('node down'));

      expect(await tracker.monitor(new Date(), 100)).toBe(1);

      expect(getTransaction).toHaveBeenCalledTimes(1);
      expect(row(first.id).status).toBe('pending');
      expect(row(second.id).status).toBe('pending');
      expect(row(id).status).toBe('confirmed');
      getTransaction.mockRestore();
    });

    test('leaves a transaction another instance finalized', async () => {
      const { id } = await send();
      const table = app.tables.BlockchainTransaction;
      const updateMany = table.updateMany;
      table.updateMany = async (args) =>
        args.data.status === 'confirmed' ? { count: 0 } : updateMany(args);

      expect(await tracker.monitor(new Date(), 100)).toBe(0);

      expect(row(id).status).toBe('submitted');
      expect(events).toHaveLength(0);
    });

    test('reads every open transaction, a batch at a time', async () => {
      const table = app.tables.BlockchainTransaction;
      const findMany = jest.spyOn(table, 'findMany');
      // The IDs of the records are ordered by their time, as the ones of the model
      const create = table.create;
      let created = 0;
      table.create = (args) =>
        create({ data: { id: `id-${created++}`, ...args.data } });
      await send();
      await send();
      await send();
      findMany.mockClear();

      expect(await tracker.monitor(new Date(), 2)).toBe(3);

      const open = findMany.mock.calls
        .map(([args]) => args.where)
        .filter((where) => where?.status?.in?.includes('pending'));
      // The first page has no bound, since an empty string is no value of a UUID column of PostgreSQL
      expect(open.map((where) => where!.id)).toEqual([
        undefined,
        { gt: 'id-1' }
      ]);
      expect(events).toHaveLength(3);
    });

    test('tells the handlers before it returns', async () => {
      const order: string[] = [];
      onBlockchainTransaction(async () => {
        await new Promise((resolve) => setImmediate(resolve));
        order.push('handled');
      });
      await send();

      await tracker.monitor(new Date(), 100);
      order.push('returned');

      expect(order).toEqual(['handled', 'returned']);
    });

    test('hands the event to a job of the queue', async () => {
      use({}, { queue: true });
      const { id } = await send();

      await tracker.monitor(new Date(), 100);

      expect(app.queue!.jobs).toEqual([
        { queue: 'blockchain', data: { kind: 'transaction', id } }
      ]);
      expect(app.queue!.sent).toEqual([
        {
          name: 'transaction',
          options: {
            attempts: 5,
            backoff: { type: 'exponential', delay: 2000 }
          }
        }
      ]);
      expect(events).toHaveLength(0);

      expect(await app.queue!.run()).toEqual([]);

      expect(events.map(({ type }) => type)).toEqual(['confirmed']);
      expect(row(id).notifiedStatus).toBe('confirmed');
    });

    test('queues the event again when its job never ran', async () => {
      use({}, { queue: true });
      app.queue!.sendError = new Error('queue down');
      const { id } = await send();

      await tracker.monitor(new Date(), 100);
      expect(app.queue!.jobs).toHaveLength(0);

      // Left to its job for a minute
      await tracker.monitor(minutes(0.5), 100);
      expect(app.queue!.jobs).toHaveLength(0);

      await tracker.monitor(minutes(2), 100);
      expect(app.queue!.jobs).toEqual([
        { queue: 'blockchain', data: { kind: 'transaction', id } }
      ]);
    });

    test('tells a failing handler again, up to the attempts of the config', async () => {
      use({ BLOCKCHAIN_TRANSACTIONS_EVENT_MAX_ATTEMPTS: 2 });
      const handler = jest.fn().mockRejectedValue(new Error('handler down'));
      onBlockchainTransaction(handler);
      const { id } = await send();

      await tracker.monitor(new Date(), 100);

      expect(handler).toHaveBeenCalledTimes(1);
      expect(row(id)).toMatchObject({
        status: 'confirmed',
        notifyAttempts: 1,
        lastError: 'handler down'
      });
      expect(row(id).notifiedStatus).toBeUndefined();

      const error = jest
        .spyOn(createLogger('blockchain'), 'error')
        .mockImplementation();
      await tracker.monitor(minutes(2), 100);
      expect(handler).toHaveBeenCalledTimes(2);
      expect(row(id).notifyAttempts).toBe(2);
      expect(error).toHaveBeenCalledTimes(1);
      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({ id, network: 'mock' }),
        expect.stringContaining('given up')
      );
      error.mockRestore();

      await tracker.monitor(minutes(4), 100);
      expect(handler).toHaveBeenCalledTimes(2);
    });

    test('tells a handler that recovered once', async () => {
      const handler = jest
        .fn()
        .mockRejectedValueOnce(new Error('handler down'))
        .mockResolvedValue(undefined);
      onBlockchainTransaction(handler);
      const { id } = await send();

      await tracker.monitor(new Date(), 100);
      await tracker.monitor(minutes(2), 100);
      await tracker.monitor(minutes(4), 100);

      expect(handler).toHaveBeenCalledTimes(2);
      expect(row(id).notifiedStatus).toBe('confirmed');
    });
  });

  describe('prune', () => {
    test('keeps every transaction without a retention', async () => {
      const { id } = await send();
      await tracker.monitor(new Date(), 100);

      expect(await tracker.prune(minutes(60 * 24 * 365))).toBe(0);
      expect(row(id)).toBeDefined();
    });

    test('does nothing with the feature off', async () => {
      use({
        BLOCKCHAIN_TRANSACTIONS_ENABLED: false,
        BLOCKCHAIN_TRANSACTIONS_RETENTION: '1d'
      });

      expect(await tracker.prune(new Date())).toBe(0);
    });

    test('deletes the final transactions older than the retention', async () => {
      use({ BLOCKCHAIN_TRANSACTIONS_RETENTION: '1d' });
      const final = await send();
      await tracker.monitor(new Date(), 100);
      app.chain.autoMine = false;
      const open = await send();

      expect(await tracker.prune(minutes(60))).toBe(0);
      expect(await tracker.prune(minutes(60 * 25))).toBe(1);

      expect(app.tables.BlockchainTransaction.one({ id: final.id })).toBe(
        undefined
      );
      expect(row(open.id).status).toBe('submitted');
    });

    test('keeps a final transaction whose event was not delivered', async () => {
      use({ BLOCKCHAIN_TRANSACTIONS_RETENTION: '1d' });
      onBlockchainTransaction(() => {
        throw new Error('handler down');
      });
      const { id } = await send();
      await tracker.monitor(new Date(), 100);

      expect(await tracker.prune(minutes(60 * 25))).toBe(0);
      expect(row(id)).toMatchObject({ status: 'confirmed' });

      // A refused transaction has no event to deliver
      const refused = (await tracker.begin(tracked({ hash: '0xrefused' })))!;
      await tracker.rejected(refused.id, new Error('refused'));

      expect(await tracker.prune(minutes(60 * 25))).toBe(1);
      expect(
        app.tables.BlockchainTransaction.one({ id: refused.id })
      ).toBeUndefined();
    });
  });

  describe('deliver', () => {
    test('ignores an unknown transaction', async () => {
      await expect(tracker.deliver('missing')).resolves.toBeUndefined();
      expect(events).toHaveLength(0);
    });

    test('ignores a transaction that is not final', async () => {
      const { id } = await send();

      await tracker.deliver(id);

      expect(events).toHaveLength(0);
    });

    test('tells every handler once', async () => {
      const second = jest.fn();
      onBlockchainTransaction(second);
      const { id } = await send();
      await tracker.monitor(new Date(), 100);

      await tracker.deliver(id);

      expect(events).toHaveLength(1);
      expect(second).toHaveBeenCalledTimes(1);
    });

    test('holds a transaction while its handlers run, so a second worker leaves it', async () => {
      use({}, { queue: true });
      let finish: () => void = () => undefined;
      const handler = jest.fn(
        () => new Promise<void>((resolve) => (finish = resolve))
      );
      onBlockchainTransaction(handler);
      const { id } = await send();
      await tracker.monitor(new Date(), 100);
      jest.useFakeTimers();

      const first = tracker.deliver(id);
      await jest.advanceTimersByTimeAsync(0);
      const taken = row(id).leasedUntil.getTime();
      expect(taken).toBe(Date.now() + 60_000);
      await tracker.deliver(id);
      expect(handler).toHaveBeenCalledTimes(1);
      // Not handed out again by the maintenance run either
      const jobs = app.queue!.jobs.length;
      row(id).finalizedAt = new Date(Date.now() - 120_000);
      await tracker.monitor(new Date(), 100);
      expect(app.queue!.jobs).toHaveLength(jobs);

      // Renewed while the handlers run
      await jest.advanceTimersByTimeAsync(20_000);
      expect(row(id).leasedUntil.getTime()).toBe(taken + 20_000);

      finish();
      await first;
      jest.useRealTimers();
      expect(row(id)).toMatchObject({
        notifiedStatus: row(id).status,
        leasedUntil: null
      });
    });

    test('takes the transaction of a worker that stopped, once its lease ran out', async () => {
      use({}, { queue: true });
      const { id } = await send();
      await tracker.monitor(new Date(), 100);

      row(id).leasedUntil = new Date(Date.now() + 30_000);
      await tracker.deliver(id);
      expect(events).toHaveLength(0);

      row(id).leasedUntil = new Date(Date.now() - 1000);
      await tracker.deliver(id);
      expect(events).toHaveLength(1);
    });

    test('throws the error of a handler for the queue to retry', async () => {
      use({}, { queue: true });
      onBlockchainTransaction(() => {
        throw new Error('handler down');
      });
      const { id } = await send();
      await tracker.monitor(new Date(), 100);

      const errors = await app.queue!.run();

      expect(errors.map((error) => error.message)).toEqual(['handler down']);
      expect(row(id)).toMatchObject({
        notifyAttempts: 1,
        lastError: 'handler down',
        leasedUntil: null
      });
      expect(row(id).notifiedStatus).toBeUndefined();
    });
  });
});
