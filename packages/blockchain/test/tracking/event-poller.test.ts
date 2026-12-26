import {
  contractListeners,
  onContractEvent,
  removeContractListener
} from '../../contract/contract-listeners';
import { mockAddress } from '../../driver/mock-driver';
import { networkRegistry } from '../../driver/network-registry';
import { BlockchainStore } from '../../tracking/blockchain-store';
import { EventPoller } from '../../tracking/event-poller';
import { BlockchainEventRecord } from '../../types';
import {
  BlockchainApp,
  clearBlockchainOverrides,
  useBlockchain
} from '../fixtures/blockchain-app';

const token = mockAddress('token');
const other = mockAddress('other-token');
const contract = { abi: 'erc20', address: token };

const minutes = (count: number) => new Date(Date.now() + count * 60_000);

describe('EventPoller', () => {
  let app: BlockchainApp;
  let poller: EventPoller;
  let handled: BlockchainEventRecord[];

  const use = (
    overrides: Record<string, unknown> = {},
    options: { queue?: boolean } = {}
  ) => {
    app = useBlockchain(
      { BLOCKCHAIN_CONFIRMATIONS: 0, ...overrides },
      { database: true, ...options }
    );
    poller = app.tracking!.events;
    handled = [];
  };

  const listen = (
    options: Partial<Parameters<typeof onContractEvent>[0]> = {},
    handler: (event: BlockchainEventRecord) => Promise<void> = async (event) =>
      void handled.push(event)
  ) =>
    onContractEvent({ name: 'transfers', contract, ...options }, (event) =>
      handler(event)
    );

  const emit = (value: bigint = 1n, address: string = token) =>
    app.chain.emit(address, 'Transfer', { to: mockAddress('ana'), value });

  const cursor = (listener: string = 'transfers') =>
    app.tables.BlockchainCursor.one({ listener });

  const rows = () => app.tables.BlockchainEvent.rows;

  beforeEach(() => use());

  afterEach(() => {
    jest.useRealTimers();
  });

  afterAll(() => {
    removeContractListener();
    clearBlockchainOverrides();
  });

  describe('enabled', () => {
    test('tells the events are stored with their tables', () => {
      expect(poller.enabled()).toBe(true);
    });

    test('tells they are not with the feature off', () => {
      use({ BLOCKCHAIN_EVENTS_ENABLED: false });

      expect(poller.enabled()).toBe(false);
    });

    test('tells they are not without the tables', () => {
      useBlockchain();

      expect(
        new EventPoller(new BlockchainStore(), async () => {}).enabled()
      ).toBe(false);
    });
  });

  describe('poll', () => {
    test('does nothing with the feature off', async () => {
      use({ BLOCKCHAIN_EVENTS_ENABLED: false });
      listen({ fromBlock: 0n });
      emit();

      expect(await poller.poll()).toBe(0);
      expect(handled).toHaveLength(0);
    });

    test('reads nothing without a listener', async () => {
      emit();

      expect(await poller.poll()).toBe(0);
      expect(app.tables.BlockchainCursor.rows).toHaveLength(0);
    });

    test('reads the events of every listener', async () => {
      listen({ fromBlock: 0n });
      listen({
        name: 'others',
        contract: { abi: 'erc20', address: other },
        fromBlock: 0n
      });
      emit(1n);
      emit(2n, other);

      expect(await poller.poll()).toBe(2);
      expect(handled.map(({ listener }) => listener).sort()).toEqual([
        'others',
        'transfers'
      ]);
    });

    test('goes on after a listener that cannot be read', async () => {
      listen({ name: 'broken', network: 'gone', fromBlock: 0n });
      listen({ fromBlock: 0n });
      emit();

      expect(await poller.poll()).toBe(1);
      expect(handled).toHaveLength(1);
    });
  });

  describe('pollListener', () => {
    test('starts a listener at the latest block, reading only the new events', async () => {
      emit(1n);
      listen();

      expect(await poller.poll()).toBe(0);
      expect(cursor()!.blockNumber).toBe(app.chain.head().number);

      emit(2n);
      expect(await poller.poll()).toBe(1);
      expect(handled.map(({ args }) => args.value)).toEqual(['2']);
    });

    test('starts a listener at its first block', async () => {
      emit(1n);
      emit(2n);
      emit(3n);
      listen({ fromBlock: 3n });

      expect(await poller.poll()).toBe(1);
      expect(handled.map(({ args }) => args.value)).toEqual(['3']);
      expect(cursor()!.blockNumber).toBe(3n);
    });

    test('starts before the first block of a chain shorter than its confirmations', async () => {
      use({ BLOCKCHAIN_CONFIRMATIONS: 5 });
      listen();

      expect(await poller.poll()).toBe(0);
      expect(cursor()!.blockNumber).toBe(-1n);
    });

    test('stores an event with its arguments as JSON, and marks it as processed', async () => {
      listen({ fromBlock: 0n });
      const emitted = emit(2n ** 100n);

      await poller.poll();

      expect(rows()).toHaveLength(1);
      expect(rows()[0]).toMatchObject({
        network: 'mock',
        listener: 'transfers',
        address: token,
        event: 'Transfer',
        args: { to: mockAddress('ana'), value: (2n ** 100n).toString() },
        blockNumber: emitted.blockNumber,
        blockHash: emitted.blockHash,
        transactionHash: emitted.transactionHash,
        logIndex: 0,
        status: 'processed',
        attempts: 1,
        processedAt: expect.any(Date)
      });
      expect(handled[0].id).toBe(rows()[0].id);
    });

    test('waits for the confirmations of the network', async () => {
      use({ BLOCKCHAIN_CONFIRMATIONS: 2 });
      listen({ fromBlock: 0n });
      emit();

      expect(await poller.poll()).toBe(0);

      app.chain.mine(2);
      expect(await poller.poll()).toBe(1);
    });

    test('waits for the confirmations of the listener', async () => {
      listen({ fromBlock: 0n, confirmations: 1 });
      emit();

      expect(await poller.poll()).toBe(0);

      app.chain.mine();
      expect(await poller.poll()).toBe(1);
    });

    test('reads the event and the filter of the listener', async () => {
      listen({
        fromBlock: 0n,
        event: 'Transfer',
        filter: { to: mockAddress('ana') }
      });
      app.chain.emit(token, 'Approval', { to: mockAddress('ana') });
      app.chain.emit(token, 'Transfer', { to: mockAddress('ivo'), value: 1n });
      emit(7n);

      expect(await poller.poll()).toBe(1);
      expect(handled.map(({ args }) => args.value)).toEqual(['7']);
    });

    test('reads the blocks in ranges', async () => {
      use({ BLOCKCHAIN_EVENTS_BLOCK_RANGE: 2 });
      listen({ fromBlock: 0n });
      emit(1n);
      emit(2n);
      emit(3n);
      emit(4n);
      const driver = await networkRegistry().driver('mock');
      const getEvents = jest.spyOn(driver, 'getEvents');

      expect(await poller.poll()).toBe(4);

      expect(
        getEvents.mock.calls.map(([query]) => [query.fromBlock, query.toBlock])
      ).toEqual([
        [0n, 1n],
        [2n, 3n],
        [4n, 4n]
      ]);
      expect(handled.map(({ args }) => args.value)).toEqual([
        '1',
        '2',
        '3',
        '4'
      ]);
      expect(cursor()!.blockNumber).toBe(4n);
    });

    test('reads the half of a range a node refuses, down to one block', async () => {
      use({ BLOCKCHAIN_EVENTS_BLOCK_RANGE: 8 });
      listen({ fromBlock: 0n });
      app.chain.mine(6);
      emit(1n);
      emit(2n);
      const driver = await networkRegistry().driver('mock');
      const read = driver.getEvents.bind(driver);
      // The node answers four blocks at most, as the nodes limiting the events of a query do
      const getEvents = jest
        .spyOn(driver, 'getEvents')
        .mockImplementation(async (query) => {
          if (BigInt(query.toBlock!) - BigInt(query.fromBlock!) > 3n) {
            throw new Error('query returned more than 10000 results');
          }
          return read(query);
        });

      expect(await poller.poll()).toBe(2);

      expect(
        getEvents.mock.calls.map(([query]) => [query.fromBlock, query.toBlock])
      ).toEqual([
        [0n, 7n],
        [0n, 3n],
        [4n, 7n],
        [8n, 8n]
      ]);
      expect(cursor()!.blockNumber).toBe(8n);
    });

    test('fails on a block a node refuses alone', async () => {
      use({ BLOCKCHAIN_EVENTS_BLOCK_RANGE: 2 });
      listen({ fromBlock: 0n });
      app.chain.mine(2);
      const driver = await networkRegistry().driver('mock');
      const getEvents = jest
        .spyOn(driver, 'getEvents')
        .mockRejectedValue(new Error('down'));

      await expect(
        poller.pollListener(contractListeners().get('transfers')!)
      ).rejects.toThrow('down');
      expect(getEvents).toHaveBeenCalledTimes(2);
      expect(cursor()!.blockNumber).toBe(-1n);
    });

    test('leaves the blocks past the ranges of a run to the next one', async () => {
      use({ BLOCKCHAIN_EVENTS_BLOCK_RANGE: 1 });
      listen({ fromBlock: 0n });
      app.chain.mine(24);
      emit();

      expect(await poller.poll()).toBe(0);
      expect(cursor()!.blockNumber).toBe(19n);

      expect(await poller.poll()).toBe(1);
      expect(cursor()!.blockNumber).toBe(app.chain.head().number);
    });

    test('stores an event once', async () => {
      listen({ fromBlock: 0n });
      emit();
      await poller.poll();

      // The blocks are read again, i.e. after the cursor was restored
      await app.tables.BlockchainCursor.updateMany({
        data: { blockNumber: -1n }
      });

      expect(await poller.poll()).toBe(0);
      expect(rows()).toHaveLength(1);
      expect(handled).toHaveLength(1);
    });

    describe('after a restart of the mock chain', () => {
      /** The chain starts again at its first block, the cursor was stored by the process before. */
      const restart = () => {
        app.chain.reset();
        cursor()!.updatedAt = new Date(Date.now() - 60_000);
      };

      const values = () => handled.map(({ args }) => args.value);

      test('reads the new chain from its first block', async () => {
        listen();
        await poller.poll();
        emit(1n);
        emit(2n);
        await poller.poll();
        expect(cursor()!.blockNumber).toBe(2n);

        restart();
        emit(3n);

        expect(await poller.poll()).toBe(1);
        expect(values()).toEqual(['1', '2', '3']);
        expect(cursor()!.blockNumber).toBe(1n);
      });

      test('reads a new chain already longer than the one before', async () => {
        listen();
        await poller.poll();
        emit(1n);
        await poller.poll();

        restart();
        emit(2n);
        emit(3n);

        expect(await poller.poll()).toBe(2);
        expect(values()).toEqual(['1', '2', '3']);
      });

      test('starts again at the first block of the listener', async () => {
        listen({ fromBlock: 2n });
        emit(1n);
        emit(2n);
        await poller.poll();

        restart();
        emit(3n);
        emit(4n);

        expect(await poller.poll()).toBe(1);
        expect(values()).toEqual(['2', '4']);
      });

      test('starts again once', async () => {
        listen();
        await poller.poll();
        restart();
        emit(1n);
        await poller.poll();
        const driver = await networkRegistry().driver('mock');
        const getEvents = jest.spyOn(driver, 'getEvents');

        expect(await poller.poll()).toBe(0);
        expect(values()).toEqual(['1']);
        expect(getEvents).not.toHaveBeenCalled();
      });

      test('leaves a cursor another instance moved', async () => {
        listen();
        await poller.poll();
        restart();
        emit();
        app.tables.BlockchainCursor.updateMany = async () => ({ count: 0 });

        expect(await poller.poll()).toBe(0);
        expect(handled).toHaveLength(0);
      });

      test('keeps the cursor of a network of another driver', async () => {
        listen();
        await poller.poll();
        emit(1n);
        await poller.poll();
        const driver = await networkRegistry().driver('mock');
        driver.network.driver = 'ethereum';

        restart();
        emit(2n);

        expect(await poller.poll()).toBe(0);
        expect(cursor()!.blockNumber).toBe(1n);
      });
    });

    test('leaves the blocks another instance read', async () => {
      listen({ fromBlock: 0n });
      emit();
      const table = app.tables.BlockchainCursor;
      table.updateMany = async () => ({ count: 0 });

      expect(await poller.poll()).toBe(0);
      expect(rows()).toHaveLength(0);
      expect(handled).toHaveLength(0);
    });

    test('keeps the cursor when the events cannot be stored', async () => {
      listen({ fromBlock: 0n });
      emit();
      app.tables.BlockchainEvent.failures.create = new Error('database down');

      expect(await poller.poll()).toBe(0);
      expect(cursor()!.blockNumber).toBe(-1n);

      expect(await poller.poll()).toBe(1);
      expect(handled).toHaveLength(1);
    });

    test('hands the events to the jobs of the queue', async () => {
      use({}, { queue: true });
      listen({ fromBlock: 0n });
      emit();

      expect(await poller.poll()).toBe(1);

      expect(app.queue!.jobs).toEqual([
        { queue: 'blockchain', data: { kind: 'event', id: rows()[0].id } }
      ]);
      expect(handled).toHaveLength(0);

      expect(await app.queue!.run()).toEqual([]);
      expect(handled).toHaveLength(1);
      expect(rows()[0].status).toBe('processed');
    });

    test('keeps an event whose job could not be queued', async () => {
      use({}, { queue: true });
      listen({ fromBlock: 0n });
      emit();
      app.queue!.sendError = new Error('queue down');

      expect(await poller.poll()).toBe(1);

      expect(rows()[0].status).toBe('received');
      expect(app.queue!.jobs).toHaveLength(0);
    });
  });

  describe('process', () => {
    const store = async () => {
      use({ BLOCKCHAIN_EVENTS_MAX_ATTEMPTS: 2 }, { queue: true });
      const handler = jest.fn<Promise<void>, [BlockchainEventRecord]>();
      listen({ fromBlock: 0n }, handler);
      emit();
      await poller.poll();
      return { id: rows()[0].id as string, handler };
    };

    test('ignores an unknown event', async () => {
      await expect(poller.process('missing')).resolves.toBeUndefined();
    });

    test('hands an event once', async () => {
      const { id, handler } = await store();

      await poller.process(id);
      await poller.process(id);

      expect(handler).toHaveBeenCalledTimes(1);
      expect(rows()[0]).toMatchObject({ status: 'processed', attempts: 1 });
    });

    test('holds an event while its handler runs, so a second worker leaves it', async () => {
      const { id, handler } = await store();
      let finish: () => void = () => undefined;
      handler.mockImplementation(
        () => new Promise<void>((resolve) => (finish = resolve))
      );
      jest.useFakeTimers();
      const [event] = rows();

      const first = poller.process(id);
      await jest.advanceTimersByTimeAsync(0);
      const taken = event.leasedUntil.getTime();
      expect(taken).toBe(Date.now() + 60_000);
      await poller.process(id);
      expect(handler).toHaveBeenCalledTimes(1);
      event.updatedAt = new Date(Date.now() - 120_000);
      expect(await poller.requeue(new Date(), 100)).toBe(0);

      // Renewed while the handler runs
      await jest.advanceTimersByTimeAsync(20_000);
      expect(event.leasedUntil.getTime()).toBe(taken + 20_000);

      finish();
      await first;
      jest.useRealTimers();
      expect(event).toMatchObject({ status: 'processed', leasedUntil: null });
    });

    test('takes the event of a worker that stopped, once its lease ran out', async () => {
      const { id, handler } = await store();
      const [event] = rows();

      event.leasedUntil = new Date(Date.now() + 30_000);
      await poller.process(id);
      expect(handler).not.toHaveBeenCalled();

      event.leasedUntil = new Date(Date.now() - 1000);
      await poller.process(id);
      expect(handler).toHaveBeenCalledTimes(1);
    });

    test('keeps the event of a removed listener', async () => {
      const { id, handler } = await store();
      removeContractListener('transfers');

      await poller.process(id);

      expect(handler).not.toHaveBeenCalled();
      expect(rows()[0]).toMatchObject({ status: 'received', attempts: 0 });
    });

    test('counts a failing handler and throws its error while attempts are left', async () => {
      const { id, handler } = await store();
      handler.mockRejectedValue(new Error('handler down'));

      await expect(poller.process(id)).rejects.toThrow('handler down');

      expect(rows()[0]).toMatchObject({
        status: 'received',
        attempts: 1,
        lastError: 'handler down',
        leasedUntil: null
      });
    });

    test('marks the event as failed after the attempts of the config', async () => {
      const { id, handler } = await store();
      handler.mockRejectedValue(new Error('handler down'));
      await poller.process(id).catch(() => undefined);

      await expect(poller.process(id)).resolves.toBeUndefined();

      expect(rows()[0]).toMatchObject({ status: 'failed', attempts: 2 });

      await poller.process(id);
      expect(handler).toHaveBeenCalledTimes(2);
    });

    test('keeps the event of a failing handler without a queue', async () => {
      listen({ fromBlock: 0n }, async () => {
        throw new Error('handler down');
      });
      emit();

      expect(await poller.poll()).toBe(1);

      expect(rows()[0]).toMatchObject({
        status: 'received',
        attempts: 1,
        lastError: 'handler down'
      });
    });
  });

  describe('requeue', () => {
    test('does nothing without a listener', async () => {
      expect(await poller.requeue(minutes(5), 100)).toBe(0);
    });

    test('does nothing with the feature off', async () => {
      use({ BLOCKCHAIN_EVENTS_ENABLED: false });
      listen();

      expect(await poller.requeue(minutes(5), 100)).toBe(0);
    });

    test('hands the events no job finished to their handlers again', async () => {
      const handler = jest
        .fn<Promise<void>, [BlockchainEventRecord]>()
        .mockRejectedValueOnce(new Error('handler down'))
        .mockResolvedValue(undefined);
      listen({ fromBlock: 0n }, handler);
      emit();
      await poller.poll();

      // Left to its job for a minute
      expect(await poller.requeue(minutes(0.5), 100)).toBe(0);

      expect(await poller.requeue(minutes(2), 100)).toBe(1);
      expect(handler).toHaveBeenCalledTimes(2);
      expect(rows()[0]).toMatchObject({ status: 'processed', attempts: 2 });

      expect(await poller.requeue(minutes(5), 100)).toBe(0);
    });

    test('leaves the events of a removed listener', async () => {
      use({}, { queue: true });
      listen({ fromBlock: 0n });
      listen({
        name: 'others',
        contract: { abi: 'erc20', address: other },
        fromBlock: 0n
      });
      emit(1n);
      emit(2n, other);
      await poller.poll();
      app.queue!.jobs = [];
      removeContractListener('others');

      expect(await poller.requeue(minutes(2), 100)).toBe(1);
      expect(app.queue!.jobs).toEqual([
        {
          queue: 'blockchain',
          data: {
            kind: 'event',
            id: app.tables.BlockchainEvent.one({ listener: 'transfers' })!.id
          }
        }
      ]);
    });

    test('hands at most a batch of events', async () => {
      use({}, { queue: true });
      listen({ fromBlock: 0n });
      emit(1n);
      emit(2n);
      emit(3n);
      await poller.poll();

      expect(await poller.requeue(minutes(2), 2)).toBe(2);
    });
  });

  describe('prune', () => {
    const processed = async (overrides: Record<string, unknown>) => {
      use(overrides);
      let fail = false;
      listen({ fromBlock: 0n }, async () => {
        if (fail) {
          throw new Error('handler down');
        }
      });
      emit(1n);
      await poller.poll();
      fail = true;
      emit(2n);
      await poller.poll();
    };

    test('keeps every event without a retention', async () => {
      await processed({ BLOCKCHAIN_EVENTS_RETENTION: 0 });

      expect(await poller.prune(minutes(60 * 24 * 365))).toBe(0);
    });

    test('does nothing with the feature off', async () => {
      use({ BLOCKCHAIN_EVENTS_ENABLED: false });

      expect(await poller.prune(minutes(60 * 24 * 365))).toBe(0);
    });

    test('deletes the processed events older than the retention', async () => {
      await processed({
        BLOCKCHAIN_EVENTS_RETENTION: '1d',
        BLOCKCHAIN_EVENTS_MAX_ATTEMPTS: 1
      });

      expect(await poller.prune(minutes(60))).toBe(0);
      expect(await poller.prune(minutes(60 * 25))).toBe(1);

      expect(rows().map(({ status }) => status)).toEqual(['failed']);
    });
  });
});
