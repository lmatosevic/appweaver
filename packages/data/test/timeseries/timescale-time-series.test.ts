import fs from 'node:fs';
import {
  configOverrides,
  Database,
  DatabaseType,
  ErrorCode
} from '@appweaver/common';
import { define } from '@appweaver/core';
import { contractSeriesModel, resetContext } from '@appweaver/testing';
import { TimescaleTimeSeries } from '../../timeseries/timescale-time-series';
import { dir, testDatabaseContract } from './support/database-contract';

const timescaleUrl = process.env.TIMESERIES_TEST_TIMESCALE_URL;
// The tables of the store are in the schema of the URL
const schema = timescaleUrl
  ? (new URL(timescaleUrl).searchParams.get('schema') ?? 'public')
  : 'public';

// Runs on a TimescaleDB database when its URL is set
testDatabaseContract(
  'TimescaleTimeSeries',
  DatabaseType.PostgreSQL,
  timescaleUrl,
  () => new TimescaleTimeSeries(),
  (db, contractModel) => {
    const jobs = async () =>
      (
        await db()
          .client<any>()
          .$queryRawUnsafe(
            `SELECT proc_name, config FROM timescaledb_information.jobs
             WHERE hypertable_schema = '${schema}' AND hypertable_name = '${contractModel.table}'
             ORDER BY proc_name`
          )
      ).map((job: any) => [
        job.proc_name,
        job.config.compress_after ?? job.config.drop_after
      ]);

    test('turns the series table into a hypertable', async () => {
      const store = new TimescaleTimeSeries();
      await store.register([contractModel]);

      const tables = await db()
        .client<any>()
        .$queryRawUnsafe(
          `SELECT hypertable_name FROM timescaledb_information.hypertables
           WHERE hypertable_schema = '${schema}' AND hypertable_name = '${contractModel.table}'`
        );
      expect(tables).toHaveLength(1);
    });

    test('keeps the compression and retention policies in line with the model', async () => {
      const store = new TimescaleTimeSeries();
      const model = (options: object) => ({ ...contractModel, options });

      await store.register([model({ compressAfter: '7d', retention: '30d' })]);
      await expect(jobs()).resolves.toEqual([
        ['policy_compression', '7 days'],
        ['policy_retention', '30 days']
      ]);

      await store.register([model({ compressAfter: '7d', retention: '60d' })]);
      await expect(jobs()).resolves.toEqual([
        ['policy_compression', '7 days'],
        ['policy_retention', '60 days']
      ]);

      await store.register([model({})]);
      await expect(jobs()).resolves.toEqual([]);
    });

    test('rejects a chunk interval that is not a duration', async () => {
      const store = new TimescaleTimeSeries();

      await expect(
        store.register([
          { ...contractModel, options: { chunkInterval: 'weekly' } }
        ])
      ).rejects.toMatchObject({ code: ErrorCode.ConfigurationInvalid });
    });
  }
);

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('TimescaleTimeSeries', () => {
  beforeEach(() => {
    resetContext();
  });

  afterEach(() => {
    delete configOverrides.DATABASE_TYPE;
    delete configOverrides.DATABASE_URL;
  });

  test('needs a PostgreSQL database', async () => {
    configOverrides.DATABASE_TYPE = DatabaseType.Sqlite;
    define({}, Database);

    await expect(
      new TimescaleTimeSeries().register([contractSeriesModel])
    ).rejects.toMatchObject({ code: ErrorCode.ConfigurationInvalid });
  });

  test('sets up nothing without series models', async () => {
    configOverrides.DATABASE_TYPE = DatabaseType.PostgreSQL;
    const client = { $queryRaw: jest.fn() };
    define({ client: () => client }, Database);

    await new TimescaleTimeSeries().register([]);

    expect(client.$queryRaw).not.toHaveBeenCalled();
  });

  test('creates the extension when missing under a lock, failing when it cannot', async () => {
    configOverrides.DATABASE_TYPE = DatabaseType.PostgreSQL;
    const client = {
      $queryRaw: jest.fn(async () => []),
      $executeRawUnsafe: jest.fn(async (sql: string) => {
        if (sql.startsWith('CREATE')) {
          throw new Error('permission denied');
        }
      })
    };
    define(
      {
        client: () => client,
        transaction: async (fn: (tx: unknown) => unknown) => fn(client)
      },
      Database
    );

    await expect(
      new TimescaleTimeSeries().register([contractSeriesModel])
    ).rejects.toMatchObject({ code: ErrorCode.ConfigurationInvalid });
    expect(client.$executeRawUnsafe.mock.calls.map(([sql]) => sql)).toEqual([
      `SELECT pg_advisory_xact_lock(hashtext('appweaver:timeseries'))`,
      'CREATE EXTENSION IF NOT EXISTS timescaledb'
    ]);
  });

  test('creates no extension another instance created while it waited for the lock', async () => {
    configOverrides.DATABASE_TYPE = DatabaseType.PostgreSQL;
    const client = { $queryRaw: jest.fn(async () => []) };
    const tx = {
      $queryRaw: jest.fn(async () => [{ extversion: '2.31.0' }]),
      $executeRawUnsafe: jest.fn(async () => 0)
    };
    define(
      {
        client: () => client,
        transaction: async (fn: (tx: unknown) => unknown) => fn(tx)
      },
      Database
    );

    await new TimescaleTimeSeries().register([contractSeriesModel]);

    expect(tx.$executeRawUnsafe).not.toHaveBeenCalledWith(
      'CREATE EXTENSION IF NOT EXISTS timescaledb'
    );
  });

  describe('on a database another application manages', () => {
    let extension: unknown[];
    let dimensions: unknown[];
    const client = {
      $queryRaw: jest.fn(async (sql: any) =>
        sql.sql.includes('pg_extension') ? extension : dimensions
      ),
      $executeRawUnsafe: jest.fn()
    };
    const transaction = jest.fn();

    beforeEach(() => {
      configOverrides.DATABASE_TYPE = DatabaseType.PostgreSQL;
      configOverrides.DATABASE_MANAGED = false;
      extension = [{ extversion: '2.31.0' }];
      dimensions = [{}];
      client.$queryRaw.mockClear();
      define({ client: () => client, transaction }, Database);
    });

    afterEach(() => {
      delete configOverrides.DATABASE_MANAGED;
    });

    test('checks the extension and the hypertables, without setting them up', async () => {
      await new TimescaleTimeSeries().register([
        { ...contractSeriesModel, options: { retention: '30d' } }
      ]);

      expect(client.$queryRaw).toHaveBeenCalledTimes(2);
      expect(transaction).not.toHaveBeenCalled();
      expect(client.$executeRawUnsafe).not.toHaveBeenCalled();
    });

    test('fails without the extension', async () => {
      extension = [];

      await expect(
        new TimescaleTimeSeries().register([contractSeriesModel])
      ).rejects.toMatchObject({
        code: ErrorCode.ConfigurationInvalid,
        message: expect.stringContaining(
          'The timescaledb extension is not installed, and the application does not manage its database'
        )
      });
    });

    test('fails on a series table that is no hypertable', async () => {
      dimensions = [];

      await expect(
        new TimescaleTimeSeries().register([contractSeriesModel])
      ).rejects.toThrow(
        `The time series hypertable of ${contractSeriesModel.name} is not set up`
      );
    });
  });

  describe('with a stubbed database', () => {
    const queries: string[] = [];
    let compressionEnabled: boolean;
    let job: { same: boolean } | undefined;
    let dimension: { same: boolean } | undefined;
    let failure: Error | undefined;
    const transaction = jest.fn();

    beforeEach(() => {
      configOverrides.DATABASE_TYPE = DatabaseType.PostgreSQL;
      queries.length = 0;
      compressionEnabled = false;
      job = undefined;
      dimension = undefined;
      failure = undefined;
      const tx = {
        $executeRawUnsafe: jest.fn(async (sql: string) => {
          if (failure && !sql.includes('pg_advisory_xact_lock')) {
            throw failure;
          }
          return queries.push(sql);
        }),
        $queryRaw: jest.fn(async (sql: any) => {
          if (sql.sql.includes('compression_enabled')) {
            return [{ compression_enabled: compressionEnabled }];
          }
          if (sql.sql.includes('timescaledb_information.dimensions')) {
            return dimension ? [dimension] : [];
          }
          return job ? [job] : [];
        })
      };
      define(
        {
          client: () => ({
            $queryRaw: jest.fn(async () => [{ extversion: '2.31.0' }])
          }),
          transaction: transaction.mockImplementation(
            async (fn: (tx: unknown) => unknown) => fn(tx)
          )
        },
        Database
      );
    });

    const register = (options: object) =>
      new TimescaleTimeSeries().register([{ ...contractSeriesModel, options }]);

    test('creates the hypertable under a lock, without the default indexes', async () => {
      await register({ chunkInterval: '1d' });

      expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
        timeout: 60000
      });
      expect(queries[0]).toContain('pg_advisory_xact_lock');
      expect(queries[1]).toBe(
        `SELECT create_hypertable('"ContractSensorSeries"', by_range('time', INTERVAL '1 days'), ` +
          'if_not_exists => TRUE, create_default_indexes => FALSE, migrate_data => TRUE)'
      );
      expect(queries).toHaveLength(2);
    });

    test('changes only the chunk interval of an existing hypertable', async () => {
      dimension = { same: false };
      await register({ chunkInterval: '1d' });

      expect(queries.slice(1)).toEqual([
        `SELECT set_chunk_time_interval('"ContractSensorSeries"', INTERVAL '1 days')`
      ]);
    });

    test('runs no DDL on a hypertable already set up', async () => {
      dimension = { same: true };
      job = { same: true };
      compressionEnabled = true;
      await register({ compressAfter: '7d', retention: '30d' });

      expect(queries).toEqual([
        `SELECT pg_advisory_xact_lock(hashtext('appweaver:timeseries'))`
      ]);
    });

    test('asks for weaver migrate when the user lacks the privileges', async () => {
      failure = Object.assign(new Error('must be owner of table'), {
        code: 'P2010',
        meta: {
          driverAdapterError: { cause: { kind: 'postgres', code: '42501' } }
        }
      });

      await expect(register({})).rejects.toMatchObject({
        code: ErrorCode.ConfigurationInvalid,
        message: expect.stringContaining('weaver migrate'),
        cause: failure
      });
    });

    test('rethrows any other error of the setup', async () => {
      failure = new Error('Connection lost');

      await expect(register({})).rejects.toBe(failure);
    });

    test('enables the compression once, and adds its policy', async () => {
      await register({ compressAfter: '90m' });
      compressionEnabled = true;
      await register({ compressAfter: '2h' });

      expect(
        queries.filter((sql) => sql.startsWith('ALTER TABLE'))
      ).toHaveLength(1);
      expect(queries).toContain(
        `SELECT add_compression_policy('"ContractSensorSeries"', INTERVAL '90 minutes')`
      );
      expect(queries).toContain(
        `SELECT add_compression_policy('"ContractSensorSeries"', INTERVAL '2 hours')`
      );
    });

    test('keeps a policy in line, replacing a changed one', async () => {
      job = { same: true };
      await register({ retention: '30d' });
      expect(queries.some((sql) => sql.includes('retention_policy'))).toBe(
        false
      );

      job = { same: false };
      await register({ retention: '45s' });
      expect(queries).toContain(
        `SELECT remove_retention_policy('"ContractSensorSeries"', if_exists => TRUE)`
      );
      expect(queries).toContain(
        `SELECT add_retention_policy('"ContractSensorSeries"', INTERVAL '45 seconds')`
      );
    });

    test('sets up the tables of the schema of the connection', async () => {
      configOverrides.DATABASE_URL = 'postgresql://localhost/shop?schema=sales';
      await register({ compressAfter: '1d' });

      expect(queries[1]).toContain(
        `create_hypertable('"sales"."ContractSensorSeries"'`
      );
      expect(queries).toContain(
        `SELECT add_compression_policy('"sales"."ContractSensorSeries"', INTERVAL '1 days')`
      );
      expect(queries.find((sql) => sql.startsWith('ALTER TABLE'))).toContain(
        'ALTER TABLE "sales"."ContractSensorSeries" SET'
      );
    });

    test('aggregates with time_bucket', () => {
      const store = new TimescaleTimeSeries() as any;

      expect(store.bucket('"time"', 60)).toBe(
        `time_bucket(INTERVAL '60 seconds', "time", TIMESTAMP '1970-01-01 00:00:00')`
      );
    });
  });
});
