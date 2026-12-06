import { ErrorCode } from '@appweaver/common';
import { prismaError } from '@appweaver/testing';
import {
  BlockchainStore,
  BlockchainTable,
  errorText,
  isUniqueViolation
} from '../../tracking/blockchain-store';
import { BlockchainCursorRecord } from '../../types';
import {
  BlockchainApp,
  clearBlockchainOverrides,
  useBlockchain
} from '../fixtures/blockchain-app';

describe('blockchain-store', () => {
  let app: BlockchainApp;

  beforeEach(() => {
    app = useBlockchain({}, { database: true });
  });

  afterAll(() => {
    clearBlockchainOverrides();
  });

  describe('BlockchainTable', () => {
    let table: BlockchainTable<BlockchainCursorRecord>;

    const cursor = (listener: string, blockNumber: bigint) =>
      table.create({ network: 'mock', listener, blockNumber });

    beforeEach(() => {
      table = new BlockchainTable('BlockchainCursor');
    });

    test('tells whether its model has a table', () => {
      expect(table.exists()).toBe(true);
      expect(new BlockchainTable('Missing').exists()).toBe(false);
    });

    test('creates and finds a record', async () => {
      const created = await cursor('transfers', 4n);

      expect(await table.findById(created.id)).toMatchObject({
        listener: 'transfers',
        blockNumber: 4n
      });
      expect(await table.find({ listener: 'transfers' })).toMatchObject({
        id: created.id
      });
      expect(await table.find({ listener: 'missing' })).toBeNull();
    });

    test('lists the records in an order, up to a number', async () => {
      await cursor('a', 3n);
      await cursor('b', 1n);
      await cursor('c', 2n);

      const listed = await table.list(
        { network: 'mock' },
        { orderBy: { blockNumber: 'asc' }, take: 2 }
      );

      expect(listed.map(({ listener }) => listener)).toEqual(['b', 'c']);
      expect(await table.list({ network: 'mock' })).toHaveLength(3);
    });

    test('updates the records matching a condition', async () => {
      const created = await cursor('transfers', 4n);

      expect(
        await table.updateWhere(
          { id: created.id, blockNumber: 4n },
          { blockNumber: 9n }
        )
      ).toBe(1);
      // The compare-and-set of a state another call changed
      expect(
        await table.updateWhere(
          { id: created.id, blockNumber: 4n },
          { blockNumber: 12n }
        )
      ).toBe(0);
      expect((await table.findById(created.id))!.blockNumber).toBe(9n);
    });

    test('deletes the records matching a condition', async () => {
      await cursor('a', 1n);
      await cursor('b', 2n);

      expect(await table.deleteWhere({ listener: 'a' })).toBe(1);
      expect(await table.list({})).toHaveLength(1);
    });

    test('throws the errors of the database as database errors', async () => {
      await cursor('transfers', 1n);

      await expect(cursor('transfers', 2n)).rejects.toMatchObject({
        code: ErrorCode.DatabaseUniqueViolation
      });
    });
  });

  describe('BlockchainStore', () => {
    test('holds the tables of the blockchain models', async () => {
      const store = new BlockchainStore();

      expect(store.transactions.exists()).toBe(true);
      expect(store.events.exists()).toBe(true);
      expect(store.cursors.exists()).toBe(true);
      await store.cursors.create({
        network: 'mock',
        listener: 'transfers',
        blockNumber: 1n
      });
      expect(app.tables.BlockchainCursor.rows).toHaveLength(1);
    });
  });

  describe('isUniqueViolation', () => {
    test('tells a violated unique constraint from the other errors', async () => {
      const table = new BlockchainTable<BlockchainCursorRecord>(
        'BlockchainCursor'
      );
      await table.create({ network: 'mock', listener: 'a', blockNumber: 1n });
      const violation = await table
        .create({ network: 'mock', listener: 'a', blockNumber: 1n })
        .catch((error) => error);
      app.tables.BlockchainCursor.failures.findFirst = prismaError(
        'P2025',
        'Record not found'
      );
      const other = await table.find({}).catch((error) => error);

      expect(isUniqueViolation(violation)).toBe(true);
      expect(isUniqueViolation(other)).toBe(false);
      expect(isUniqueViolation(new Error('plain'))).toBe(false);
    });
  });

  describe('errorText', () => {
    test('returns the message of an error', () => {
      expect(errorText(new Error('reverted'))).toBe('reverted');
    });

    test('returns the text of another value', () => {
      expect(errorText('refused')).toBe('refused');
      expect(errorText(42)).toBe('42');
    });

    test('cuts a long message', () => {
      expect(errorText(new Error('x'.repeat(5000)))).toHaveLength(2000);
    });
  });
});
