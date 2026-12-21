import {
  ConfigurationError,
  createLogger,
  DatabaseType,
  ErrorCode,
  HEALTH_CHECK,
  parseDurationSeconds,
  resolveDatabaseType,
  SeriesModel
} from '@appweaver/common';
import { raw, sqltag } from '@prisma/client/runtime/client';
import { databaseConfig, isDatabaseManaged } from '../database/database-config';
import {
  isPrivilegeError,
  unmanagedSetupError
} from '../database/database-error';
import { DatabaseTimeSeries } from './database-time-series';
import { timescaleConfig } from './timescale-config';

const logger = createLogger('timeseries');

/** A policy of a hypertable, by the name of its job and the key of its interval. */
type Policy = {
  proc: string;
  key: string;
  add: (table: string, interval: string) => string;
  remove: (table: string) => string;
};

const COMPRESSION: Policy = {
  proc: 'policy_compression',
  key: 'compress_after',
  add: (table, interval) =>
    `SELECT add_compression_policy('${table}', INTERVAL '${interval}')`,
  remove: (table) =>
    `SELECT remove_compression_policy('${table}', if_exists => TRUE)`
};

const RETENTION: Policy = {
  proc: 'policy_retention',
  key: 'drop_after',
  add: (table, interval) =>
    `SELECT add_retention_policy('${table}', INTERVAL '${interval}')`,
  remove: (table) =>
    `SELECT remove_retention_policy('${table}', if_exists => TRUE)`
};

/**
 * The `timescale` driver of `TimeSeries`: the `database` driver on a PostgreSQL database with the TimescaleDB
 * extension, which turns the series tables into hypertables at startup, partitioned by time, aggregates with
 * `time_bucket`, and keeps the compression and retention policies of each model in line with its config.
 */
export class TimescaleTimeSeries extends DatabaseTimeSeries {
  static [HEALTH_CHECK] = false;

  /**
   * Creates the extension when missing, turns the series tables into hypertables and applies their chunk interval and
   * policies, under an advisory lock, so the instances starting together set them up once. Only what differs from the
   * models and the config is changed, so a database set up by `weaver migrate` runs no DDL, and the user of the
   * application needs no privilege beyond reading and writing the data. An application that does not manage its
   * database (`database.managed`) only checks the extension and the hypertables, their chunk interval and policies
   * being the ones of the application managing it.
   *
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` on a database other than PostgreSQL, one without the
   * TimescaleDB extension that cannot be created, one the user of the connection lacks the privileges to set up, or
   * one that is not set up while the application does not manage it.
   */
  public async register(models: SeriesModel[]): Promise<void> {
    const type = resolveDatabaseType(databaseConfig.TYPE, databaseConfig.URL);
    if (type !== DatabaseType.PostgreSQL) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `The timescale time series provider needs a PostgreSQL database, not ${type}`
      );
    }
    if (models.length === 0) {
      return;
    }
    if (!isDatabaseManaged()) {
      return this.verify(models);
    }

    await this.ensureExtension();
    try {
      await this._db.transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(
            `SELECT pg_advisory_xact_lock(hashtext('appweaver:timeseries'))`
          );
          for (const model of models) {
            await this.setupHypertable(tx, model);
          }
        },
        { timeout: timescaleConfig.SETUP_TIMEOUT }
      );
    } catch (error) {
      if (isPrivilegeError(error)) {
        throw new ConfigurationError(
          ErrorCode.ConfigurationInvalid,
          'The time series hypertables are not set up, and the database user lacks the privileges to set them up, ' +
            'run `weaver migrate`, which sets them up with the user of database.migrationUrl',
          undefined,
          { cause: error }
        );
      }
      throw error;
    }
  }

  protected bucket(column: string, width: number): string {
    return `time_bucket(INTERVAL '${width} seconds', ${column}, TIMESTAMP '1970-01-01 00:00:00')`;
  }

  /**
   * Checks what the application managing the database sets up: the extension and the hypertable of every model.
   *
   * @internal
   */
  private async verify(models: SeriesModel[]): Promise<void> {
    const client: any = this.client();
    const extensions: unknown[] = await client.$queryRaw(
      sqltag`SELECT extversion FROM pg_extension WHERE extname = 'timescaledb'`
    );
    if (extensions.length === 0) {
      throw unmanagedSetupError('The timescaledb extension is not installed');
    }
    for (const model of models) {
      const dimensions: unknown[] = await client.$queryRaw(
        sqltag`SELECT 1 FROM timescaledb_information.dimensions
          WHERE hypertable_schema = ${this._schema ?? raw('current_schema()')} AND hypertable_name = ${model.table}
          AND column_name = 'time'`
      );
      if (dimensions.length === 0) {
        throw unmanagedSetupError(
          `The time series hypertable of ${model.name} is not set up`
        );
      }
    }
  }

  /** @internal */
  private async ensureExtension(): Promise<void> {
    const installed = async (db: any) =>
      (
        (await db.$queryRaw(
          sqltag`SELECT extversion FROM pg_extension WHERE extname = 'timescaledb'`
        )) as unknown[]
      ).length > 0;
    if (await installed(this.client())) {
      return;
    }

    try {
      // Under the lock of the setup, since a CREATE EXTENSION IF NOT EXISTS
      // racing another instance starting fails with a unique violation
      await this._db.transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(
            `SELECT pg_advisory_xact_lock(hashtext('appweaver:timeseries'))`
          );
          if (!(await installed(tx))) {
            await tx.$executeRawUnsafe(
              'CREATE EXTENSION IF NOT EXISTS timescaledb'
            );
            logger.info('Created the timescaledb extension');
          }
        },
        { timeout: timescaleConfig.SETUP_TIMEOUT }
      );
    } catch (error) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        'The timescaledb extension is not installed in the database and cannot be created, ' +
          'create it with `CREATE EXTENSION timescaledb`, run `weaver migrate`, which creates it with the user of ' +
          'database.migrationUrl, or use a TimescaleDB image',
        undefined,
        { cause: error }
      );
    }
  }

  /** @internal */
  private async setupHypertable(tx: any, model: SeriesModel): Promise<void> {
    const table = this.regclass(model.table);
    const chunk = interval(
      model.options.chunkInterval ?? timescaleConfig.CHUNK_INTERVAL,
      'chunkInterval'
    );

    const [dimension]: { same: boolean }[] = await tx.$queryRaw(
      sqltag`SELECT time_interval = ${raw(`INTERVAL '${chunk}'`)} AS same FROM timescaledb_information.dimensions
        WHERE hypertable_schema = ${this._schema ?? raw('current_schema()')} AND hypertable_name = ${model.table}
        AND column_name = 'time'`
    );
    if (!dimension) {
      // The primary key holds the time, and no other index is created, so the
      // schema stays the one of the Prisma migrations
      await tx.$executeRawUnsafe(
        `SELECT create_hypertable('${table}', by_range('time', INTERVAL '${chunk}'), ` +
          'if_not_exists => TRUE, create_default_indexes => FALSE, migrate_data => TRUE)'
      );
    } else if (!dimension.same) {
      await tx.$executeRawUnsafe(
        `SELECT set_chunk_time_interval('${table}', INTERVAL '${chunk}')`
      );
    }

    const compressAfter =
      model.options.compressAfter ?? timescaleConfig.COMPRESS_AFTER;
    if (compressAfter) {
      const [settings]: { compression_enabled: boolean }[] = await tx.$queryRaw(
        sqltag`SELECT compression_enabled FROM timescaledb_information.hypertables
          WHERE hypertable_schema = ${this._schema ?? raw('current_schema()')} AND hypertable_name = ${model.table}`
      );
      if (!settings?.compression_enabled) {
        await tx.$executeRawUnsafe(
          `ALTER TABLE ${this._dialect.table(model.table)} SET (timescaledb.compress, ` +
            `timescaledb.compress_segmentby = '"resourceId"', timescaledb.compress_orderby = '"time" DESC')`
        );
      }
    }
    await this.syncPolicy(
      tx,
      model,
      COMPRESSION,
      compressAfter,
      'compressAfter'
    );
    await this.syncPolicy(
      tx,
      model,
      RETENTION,
      model.options.retention ?? timescaleConfig.RETENTION,
      'retention'
    );

    logger.debug(
      { model: model.name, table: model.table },
      'Time series hypertable set up'
    );
  }

  /** The table of a model as a regclass literal, qualified by the schema of the connection. @internal */
  private regclass(table: string): string {
    return this._dialect.table(table).replace(/'/g, "''");
  }

  /** Adds, replaces or removes a policy of a hypertable, so it follows its config. @internal */
  private async syncPolicy(
    tx: any,
    model: SeriesModel,
    policy: Policy,
    duration: string | number | undefined,
    option: string
  ): Promise<void> {
    const table = this.regclass(model.table);
    const wanted = duration ? interval(duration, option) : undefined;
    const [job]: { same: boolean }[] = await tx.$queryRaw(
      sqltag`SELECT (config->>${policy.key})::interval = ${raw(
        wanted ? `INTERVAL '${wanted}'` : 'NULL'
      )} AS same FROM timescaledb_information.jobs
        WHERE proc_name = ${policy.proc} AND hypertable_schema = ${this._schema ?? raw('current_schema()')} AND hypertable_name = ${model.table}`
    );

    if (job?.same) {
      return;
    }
    if (job) {
      await tx.$executeRawUnsafe(policy.remove(table));
    }
    if (wanted) {
      await tx.$executeRawUnsafe(policy.add(table, wanted));
    }
  }
}

/** The interval of a duration, a string or the milliseconds of the config, checked to be one of whole seconds. */
function interval(duration: string | number, option: string): string {
  const seconds = parseDurationSeconds(duration);
  if (!seconds || !Number.isInteger(seconds)) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `The time series ${option} '${duration}' is not a duration of whole seconds, i.e. 7d`
    );
  }
  for (const [unit, size] of INTERVAL_UNITS) {
    if (seconds % size === 0) {
      return `${seconds / size} ${unit}`;
    }
  }
  return `${seconds} seconds`;
}

const INTERVAL_UNITS: [string, number][] = [
  ['days', 86_400],
  ['hours', 3600],
  ['minutes', 60]
];
