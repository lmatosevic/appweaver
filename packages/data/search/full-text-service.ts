import {
  ConfigurationError,
  CONFIG,
  createLogger,
  Database,
  DatabaseType,
  ErrorCode,
  FullTextSearchConfig,
  idFieldType,
  isAppweaverError,
  isPlainObject,
  LIFECYCLE,
  OnInit,
  ResourceId,
  resolveDatabaseType
} from '@appweaver/common';
import { inject } from '@appweaver/core';
import { context } from '@appweaver/core/internal';
import { databaseConfig, isDatabaseManaged } from '../database/database-config';
import {
  isPrivilegeError,
  unmanagedSetupError
} from '../database/database-error';
import { PrismaDatabase } from '../database/prisma-database';
import { resourceConfig } from '../resource/resource-config';
import { postgresSchema } from '../utils/schema-util';
import {
  FullTextDialect,
  fullTextDialect,
  FullTextModel,
  searchWords
} from './full-text-dialect';
import { plainResourceId } from '../utils/model-util';

const logger = createLogger('resource');

// An index created on a large table, under the lock the instances starting together wait on
const SETUP_TIMEOUT = 600_000;

/** The conditions of the searches cut at `resource.textSearchMaxMatches`, whose counts are not exact. */
const truncatedConditions = new WeakSet<object>();

/**
 * Whether a condition of a query is a full-text search cut at `resource.textSearchMaxMatches`, so more records may
 * match than the query finds, the filter, the policy and the soft delete being applied to the matches kept.
 *
 * @param {unknown} condition - A condition of the query.
 * @return {boolean} Whether it is one.
 */
export function isTruncatedTextSearch(condition: unknown): boolean {
  return (
    typeof condition === 'object' &&
    condition !== null &&
    truncatedConditions.has(condition)
  );
}

/**
 * Whether the `textSearch` of a service is a full-text index.
 *
 * @param {unknown} textSearch - The `textSearch` of the service config.
 * @return {boolean} Whether it has the `fts` mode.
 */
export function isFullTextSearch(
  textSearch: unknown
): textSearch is FullTextSearchConfig {
  return isPlainObject(textSearch) && textSearch.mode === 'fts';
}

/**
 * Matches the `searchText` of the queries of the models whose service sets `textSearch: { mode: 'fts' }` with the
 * full-text index of the database: an FTS5 table on SQLite, a GIN index of the `tsvector` on PostgreSQL, a `FULLTEXT`
 * index on MySQL and a full-text index on SQL Server. It sets up the indexes missing or out of date when the
 * application starts, and `weaver migrate` with the user of `database.migrationUrl`. An application that does not
 * manage its database (`database.managed`) only checks them.
 */
export class FullTextService implements OnInit {
  static [LIFECYCLE] = true;

  /** @internal */
  private readonly _db = inject<PrismaDatabase>(Database as any);
  /** @internal */
  private readonly _type = resolveDatabaseType(
    databaseConfig.TYPE,
    databaseConfig.URL
  );
  /** @internal */
  private readonly _dialect: FullTextDialect = fullTextDialect(
    this._type,
    postgresSchema(this._type)
  );
  /** @internal */
  private _setup?: Promise<void>;

  /**
   * Sets up the full-text indexes of the models.
   *
   * @throws {ConfigurationError} When an index is invalid, or out of date and the user lacks the privileges to
   * replace it.
   */
  public async onInit(): Promise<void> {
    if (this.models().length === 0) {
      return;
    }
    try {
      await this.ensureSetup();
    } catch (error) {
      // An invalid setup fails the start, while an unreachable database is set
      // up again by the next search
      if (isAppweaverError(error) && error.module === 'configuration') {
        throw error;
      }
      logger.error(
        error,
        'Cannot set up the full-text indexes, retrying on the next search'
      );
    }
  }

  /**
   * Returns the full-text index of every model whose service declares one.
   *
   * @return {FullTextModel[]} The models.
   */
  public models(): FullTextModel[] {
    const models: FullTextModel[] = [];
    for (const [name, service] of context.resource.services) {
      const textSearch = (service as any)[CONFIG]?.textSearch;
      if (typeof name === 'string' && isFullTextSearch(textSearch)) {
        const model = context.resource.models.get(name);
        models.push({
          name,
          table: model?.config.tableName ?? name,
          fields: [...textSearch.fields],
          language: textSearch.language,
          stringId: idFieldType(model?.config.id) === 'string'
        });
      }
    }
    return models;
  }

  /**
   * Creates the full-text index of every model whose index is missing or out of date, and drops its previous one.
   *
   * @param {FullTextModel[]} [models] - The models, all the ones declaring an index by default.
   * @return {Promise<string[]>} The models whose index was created.
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` for a field that is not a text field of the model, when the
   * user lacks the privileges to create an index, or when the application does not manage its database.
   */
  public async setup(
    models: FullTextModel[] = this.models()
  ): Promise<string[]> {
    const updated: string[] = [];
    for (const model of models) {
      this.validate(model);
      try {
        if (await this.setupModel(model)) {
          updated.push(model.name);
        }
      } catch (error) {
        if (isPrivilegeError(error)) {
          throw new ConfigurationError(
            ErrorCode.ConfigurationInvalid,
            `The full-text index of ${model.name} is not up to date, and the database user lacks the privileges ` +
              'to create it, run `weaver migrate`, which creates it with the user of database.migrationUrl',
            undefined,
            { cause: error }
          );
        }
        throw error;
      }
    }
    if (updated.length > 0) {
      logger.info({ models: updated }, 'Full-text indexes set up');
    }
    return updated;
  }

  /**
   * Finds the records of a model matching every word of a text, each word matched as a prefix, the most relevant
   * first, up to `resource.textSearchMaxMatches`.
   *
   * @param {string} modelName - The model name.
   * @param {string} text - The searched text.
   * @return {Promise<ResourceId[] | undefined>} The ids of the records, undefined when the text has no word.
   */
  public async match(
    modelName: string,
    text: string
  ): Promise<ResourceId[] | undefined> {
    const words = searchWords(text);
    const model = this.models().find(({ name }) => name === modelName);
    if (!model || words.length === 0) {
      return undefined;
    }
    await this.ensureSetup();
    const rows: { id: ResourceId }[] = await this._db
      .client<any>()
      .$queryRaw(
        this._dialect.match(
          model,
          words,
          resourceConfig.TEXT_SEARCH_MAX_MATCHES
        )
      );
    return rows.map(({ id }) => plainResourceId(id));
  }

  /**
   * Builds the database condition of the full-text search of a query: the ids of the records matching the text.
   *
   * @param {string} modelName - The model name.
   * @param {string} text - The searched text.
   * @return {Promise<Object>} The condition, empty when the text has no word.
   */
  public async filter(
    modelName: string,
    text: string
  ): Promise<Record<string, any>> {
    const ids = await this.match(modelName, text);
    if (!ids) {
      return {};
    }
    const condition = { id: { in: ids } };
    if (ids.length >= resourceConfig.TEXT_SEARCH_MAX_MATCHES) {
      truncatedConditions.add(condition);
    }
    return condition;
  }

  /**
   * Creates the index of a model unless it is up to date, under a lock on PostgreSQL, in a transaction where the
   * database allows its DDL in one.
   *
   * @internal
   */
  private async setupModel(model: FullTextModel): Promise<boolean> {
    const run = async (client: any): Promise<boolean> => {
      if (this._type === DatabaseType.PostgreSQL) {
        await client.$executeRawUnsafe(
          `SELECT pg_advisory_xact_lock(hashtext('appweaver:fts'))`
        );
      }
      const rows: { name: string }[] = await client.$queryRaw(
        this._dialect.listIndexes(model)
      );
      const existing = rows
        .map(({ name }) => name)
        .filter((name) => name && this._dialect.ownsIndex(model, name));
      const name = normalizeName(this._dialect.indexName(model));
      if (
        existing.length === 1 &&
        normalizeName(existing[0]) === name &&
        !(await this.missesParts(client, model))
      ) {
        return false;
      }
      // The application managing the database creates it
      if (!isDatabaseManaged()) {
        throw unmanagedSetupError(
          `The full-text index of ${model.name} is not up to date`
        );
      }
      for (const statement of [
        ...existing.flatMap((index) => this._dialect.drop(model, index)),
        ...this._dialect.create(model)
      ]) {
        await client.$executeRawUnsafe(statement);
      }
      return true;
    };

    // The DDL of MySQL commits, and SQL Server refuses a full-text index in a transaction
    if (
      this._type === DatabaseType.MySQL ||
      this._type === DatabaseType.SQLServer
    ) {
      return run(this._db.client<any>());
    }
    return this._db.transaction(run, { timeout: SETUP_TIMEOUT });
  }

  /**
   * Whether the index of a model lacks a part beside it, i.e. the triggers of SQLite a table redefinition of a Prisma
   * migration dropped with the table.
   *
   * @internal
   */
  private async missesParts(
    client: any,
    model: FullTextModel
  ): Promise<boolean> {
    if (!this._dialect.missingParts) {
      return false;
    }
    const missing: unknown[] = await client.$queryRaw(
      this._dialect.missingParts(model)
    );
    return missing.length > 0;
  }

  /**
   * Checks that every field of an index is a text field of the model.
   *
   * @internal
   */
  private validate(model: FullTextModel): void {
    const scalars = context.resource.models.get(model.name)?.config.scalars;
    const invalid = model.fields.filter((field) => {
      const scalar = scalars?.[field] as
        | { type?: string; array?: boolean }
        | undefined;
      return scalar?.type !== 'string' || scalar.array === true;
    });
    if (model.fields.length === 0 || invalid.length > 0) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        model.fields.length === 0
          ? `The full-text search of ${model.name} has no field`
          : `The full-text search of ${model.name} indexes fields that are not text fields of the model: ${invalid.join(', ')}`
      );
    }
  }

  /** @internal */
  private ensureSetup(): Promise<void> {
    this._setup ??= this.setup()
      .then(() => undefined)
      .catch((error) => {
        this._setup = undefined;
        throw error;
      });
    return this._setup;
  }
}

/** An index name compared regardless of the case and of the order of a list of columns (SQL Server). */
function normalizeName(name: string): string {
  return name.toLowerCase().split(',').sort().join(',');
}
