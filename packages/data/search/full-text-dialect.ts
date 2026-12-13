import { createHash } from 'node:crypto';
import { join, raw, Sql, sqltag } from '@prisma/client/runtime/client';
import { DatabaseType } from '@appweaver/common';

/** The full-text index of a model, from the `textSearch` of its service. */
export type FullTextModel = {
  /** The model name */
  name: string;
  /** The table name */
  table: string;
  /** The indexed text fields */
  fields: string[];
  /** The text search configuration of PostgreSQL, and the language of the columns on SQL Server */
  language?: string;
  /** Whether the primary key is a string, keyed on SQLite by a table of its own (an integer one keys the index) */
  stringId?: boolean;
};

/** The SQL of the full-text index of a database. */
export type FullTextDialect = {
  /** The name of the index (the FTS5 table on SQLite) of a model, changing with its definition */
  indexName: (model: FullTextModel) => string;
  /** Lists the full-text indexes of the table, the name of each under `name` */
  listIndexes: (model: FullTextModel) => Sql;
  /** Whether a listed index belongs to the model (another full-text index of the table is left alone) */
  ownsIndex: (model: FullTextModel, name: string) => boolean;
  /** The statements creating the index of the model, and filling it */
  create: (model: FullTextModel) => string[];
  /** The statements dropping a listed index of the model */
  drop: (model: FullTextModel, name: string) => string[];
  /** Lists the parts of the index of the model missing beside it (the triggers of SQLite, which a table
   * redefinition drops), each under `name`, the index being created again when one is */
  missingParts?: (model: FullTextModel) => Sql;
  /** The ids of the records matching the words, the most relevant first */
  match: (model: FullTextModel, words: string[], limit: number) => Sql;
};

/** The most words of a searched text the query keeps. */
const MAX_WORDS = 16;

/**
 * Splits a searched text into the words a full-text query matches: the runs of letters and digits, so no character
 * reaches the query syntax of a database.
 *
 * @param {string} text - The searched text.
 * @return {string[]} The words, at most 16, none when the text has none.
 */
export function searchWords(text: string): string[] {
  return (text.normalize('NFKC').match(/[\p{L}\p{N}]+/gu) ?? []).slice(
    0,
    MAX_WORDS
  );
}

/**
 * Returns the SQL of the full-text index of a database.
 *
 * @param {DatabaseType} type - The database type.
 * @param {string} [schema] - The PostgreSQL schema of the connection, the raw queries are qualified with.
 * @return {FullTextDialect} The dialect.
 */
export function fullTextDialect(
  type: DatabaseType,
  schema?: string
): FullTextDialect {
  switch (type) {
    case DatabaseType.PostgreSQL:
      return postgresDialect(schema);
    case DatabaseType.MySQL:
      return mysqlDialect;
    case DatabaseType.SQLServer:
      return mssqlDialect;
    default:
      return sqliteDialect;
  }
}

const ansiQuote = (name: string) => `"${name.replace(/"/g, '""')}"`;
const mysqlQuote = (name: string) => `\`${name.replace(/`/g, '``')}\``;
const mssqlQuote = (name: string) => `[${name.replace(/]/g, ']]')}]`;
const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;

/** The short hash of the definition of an index, its name changing with it. */
function definitionHash(model: FullTextModel, ...parts: string[]): string {
  return createHash('sha1')
    .update(JSON.stringify([model.fields, model.language ?? null, ...parts]))
    .digest('hex')
    .slice(0, 8);
}

/** The name of an index of the table, within the 63 characters of PostgreSQL and the 64 of MySQL. */
function hashedName(model: FullTextModel, ...parts: string[]): string {
  return `${model.table.slice(0, 40)}_fts_${definitionHash(model, ...parts)}`;
}

const prefixOf = (model: FullTextModel) => `${model.table.slice(0, 40)}_fts_`;

/** Whether an index name is one of the hashed names of the model. */
const ownedName = (model: FullTextModel, name: string) =>
  name.startsWith(prefixOf(model)) &&
  /^[0-9a-f]{8}$/.test(name.slice(prefixOf(model).length));

// Unicode words without their diacritics, the same as the words the queries split
const SQLITE_TOKENIZER = 'unicode61 remove_diacritics 2';

/** The tables of SQLite a full-text index is made of: its FTS5 table, the shadow tables of FTS5 and the keys of the
 * string ids. */
const SQLITE_TABLE =
  /_fts_[0-9a-f]{8}(?:_(?:data|idx|docsize|config|content|keys))?$/;

/**
 * Whether a table of SQLite is a part of a full-text index, which Prisma must leave alone.
 *
 * @param {string} name - The table name.
 * @return {boolean} Whether it is one.
 */
export function isFullTextTable(name: string): boolean {
  return SQLITE_TABLE.test(name);
}

/**
 * SQLite: an FTS5 table holding the text of the fields, kept in line by triggers, keyed by the id. An integer id
 * keys it directly (its content read from the table); a string id is keyed by the integer of a table of the keys,
 * the `rowid` of a table without an integer primary key changing with a `VACUUM`.
 */
const sqliteDialect: FullTextDialect = {
  indexName: (model) =>
    hashedName(model, SQLITE_TOKENIZER, model.stringId ? 'keys' : 'id'),
  listIndexes: (model) =>
    sqltag`SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE 'CREATE VIRTUAL TABLE%' AND name LIKE ${`${prefixOf(model)}%`}`,
  ownsIndex: (model, name) => ownedName(model, name),
  create: (model) => {
    const name = sqliteDialect.indexName(model);
    const fts = ansiQuote(name);
    const keys = ansiQuote(`${name}_keys`);
    const table = ansiQuote(model.table);
    const columns = model.fields.map(ansiQuote).join(', ');
    const values = (row: string) =>
      model.fields.map((field) => `${row}.${ansiQuote(field)}`).join(', ');
    const trigger = (suffix: string) => ansiQuote(`${name}_${suffix}`);
    const triggers = (remove: string, insert: string) => [
      `CREATE TRIGGER ${trigger('ai')} AFTER INSERT ON ${table} BEGIN ${insert} END`,
      `CREATE TRIGGER ${trigger('ad')} AFTER DELETE ON ${table} BEGIN ${remove} END`,
      `CREATE TRIGGER ${trigger('au')} AFTER UPDATE ON ${table} BEGIN ${remove} ${insert} END`
    ];
    const options = `tokenize=${literal(SQLITE_TOKENIZER)}`;

    if (!model.stringId) {
      return [
        `CREATE VIRTUAL TABLE ${fts} USING fts5(${columns}, content=${literal(model.table)}, content_rowid='id', ${options})`,
        ...triggers(
          `INSERT INTO ${fts} (${fts}, rowid, ${columns}) VALUES ('delete', old."id", ${values('old')});`,
          `INSERT INTO ${fts} (rowid, ${columns}) VALUES (new."id", ${values('new')});`
        ),
        `INSERT INTO ${fts} (${fts}) VALUES ('rebuild')`
      ];
    }
    const key = (row: string) =>
      `(SELECT "key" FROM ${keys} WHERE "id" = ${row}."id")`;
    return [
      `CREATE TABLE ${keys} ("key" INTEGER PRIMARY KEY, "id" TEXT NOT NULL UNIQUE)`,
      `CREATE VIRTUAL TABLE ${fts} USING fts5(${columns}, ${options})`,
      ...triggers(
        `DELETE FROM ${fts} WHERE rowid = ${key('old')}; DELETE FROM ${keys} WHERE "id" = old."id";`,
        `INSERT INTO ${keys} ("id") VALUES (new."id"); INSERT INTO ${fts} (rowid, ${columns}) VALUES (${key('new')}, ${values('new')});`
      ),
      `INSERT INTO ${keys} ("id") SELECT "id" FROM ${table}`,
      `INSERT INTO ${fts} (rowid, ${columns}) SELECT k."key", ${values('t')} FROM ${table} t JOIN ${keys} k ON k."id" = t."id"`
    ];
  },
  // Dropping the table drops neither the triggers of the content table nor the keys
  drop: (_model, name) => [
    ...['ai', 'ad', 'au'].map(
      (suffix) => `DROP TRIGGER IF EXISTS ${ansiQuote(`${name}_${suffix}`)}`
    ),
    `DROP TABLE IF EXISTS ${ansiQuote(name)}`,
    `DROP TABLE IF EXISTS ${ansiQuote(`${name}_keys`)}`
  ],
  missingParts: (model) => {
    const name = sqliteDialect.indexName(model);
    return sqltag`SELECT t.name FROM (SELECT ${`${name}_ai`} AS name UNION ALL SELECT ${`${name}_ad`} UNION ALL SELECT ${`${name}_au`}) t WHERE NOT EXISTS (SELECT 1 FROM sqlite_master m WHERE m.type = 'trigger' AND m.name = t.name AND m.tbl_name = ${model.table})`;
  },
  match: (model, words, limit) => {
    const name = sqliteDialect.indexName(model);
    const fts = ansiQuote(name);
    // Every word as a quoted prefix, all of them matched
    const query = words.map((word) => `"${word}"*`).join(' ');
    const matched = sqltag`(SELECT rowid, rank FROM ${raw(fts)} WHERE ${raw(fts)} MATCH ${query} ORDER BY rank LIMIT ${limit}) f`;
    return model.stringId
      ? sqltag`SELECT k."id" AS id FROM ${matched} JOIN ${raw(ansiQuote(`${name}_keys`))} k ON k."key" = f.rowid ORDER BY f.rank`
      : sqltag`SELECT f.rowid AS id FROM ${matched} ORDER BY f.rank`;
  }
};

/** PostgreSQL: a GIN expression index of the `tsvector` of the fields, matched with a prefix `tsquery`. */
function postgresDialect(schema?: string): FullTextDialect {
  const table = (model: FullTextModel) =>
    schema
      ? `${ansiQuote(schema)}.${ansiQuote(model.table)}`
      : ansiQuote(model.table);
  const config = (model: FullTextModel) =>
    `${literal(model.language ?? 'simple')}::regconfig`;
  const vector = (model: FullTextModel) =>
    `to_tsvector(${config(model)}, ${model.fields
      .map((field) => `coalesce(${ansiQuote(field)}, '')`)
      .join(" || ' ' || ")})`;

  const dialect: FullTextDialect = {
    indexName: (model) => hashedName(model),
    listIndexes: (model) =>
      sqltag`SELECT indexname AS name FROM pg_indexes WHERE schemaname = COALESCE(${schema ?? null}::text, current_schema()) AND tablename = ${model.table} AND indexname LIKE ${`${prefixOf(model)}%`}`,
    ownsIndex: (model, name) => ownedName(model, name),
    create: (model) => [
      `CREATE INDEX IF NOT EXISTS ${ansiQuote(dialect.indexName(model))} ON ${table(model)} USING GIN (${vector(model)})`
    ],
    drop: (_model, name) => [
      `DROP INDEX IF EXISTS ${schema ? `${ansiQuote(schema)}.` : ''}${ansiQuote(name)}`
    ],
    match: (model, words, limit) => {
      const query = words.map((word) => `${word}:*`).join(' & ');
      const tsquery = sqltag`to_tsquery(${raw(config(model))}, ${query})`;
      return sqltag`SELECT "id" AS id FROM ${raw(table(model))} WHERE ${raw(vector(model))} @@ ${tsquery} ORDER BY ts_rank(${raw(vector(model))}, ${tsquery}) DESC LIMIT ${limit}`;
    }
  };
  return dialect;
}

/** MySQL: a `FULLTEXT` index of the fields, matched in boolean mode. */
const mysqlDialect: FullTextDialect = {
  indexName: (model) => hashedName(model),
  listIndexes: (model) =>
    sqltag`SELECT DISTINCT INDEX_NAME AS name FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ${model.table} AND INDEX_TYPE = 'FULLTEXT'`,
  ownsIndex: (model, name) => ownedName(model, name),
  create: (model) => [
    `ALTER TABLE ${mysqlQuote(model.table)} ADD FULLTEXT INDEX ${mysqlQuote(mysqlDialect.indexName(model))} (${model.fields
      .map(mysqlQuote)
      .join(', ')})`
  ],
  drop: (model, name) => [
    `ALTER TABLE ${mysqlQuote(model.table)} DROP INDEX ${mysqlQuote(name)}`
  ],
  match: (model, words, limit) => {
    const columns = raw(model.fields.map(mysqlQuote).join(', '));
    const query = words.map((word) => `+${word}*`).join(' ');
    return sqltag`SELECT ${raw(mysqlQuote('id'))} AS id FROM ${raw(mysqlQuote(model.table))} WHERE MATCH(${columns}) AGAINST(${query} IN BOOLEAN MODE) ORDER BY MATCH(${columns}) AGAINST(${query} IN BOOLEAN MODE) DESC LIMIT ${limit}`;
  }
};

/** The full-text catalog of SQL Server holding the indexes. */
const MSSQL_CATALOG = 'appweaver';

/**
 * SQL Server: the one full-text index of the table, on its primary key, populated by the change tracking of the
 * server. Its name is the list of its columns, compared with the fields of the model (a changed `language` alone is
 * not detected).
 */
const mssqlDialect: FullTextDialect = {
  indexName: (model) => [...model.fields].sort().join(','),
  listIndexes: (model) =>
    sqltag`SELECT STRING_AGG(c.name, ',') WITHIN GROUP (ORDER BY c.name) AS name FROM sys.fulltext_index_columns ic JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id WHERE ic.object_id = OBJECT_ID(${model.table}) HAVING COUNT(*) > 0`,
  ownsIndex: () => true,
  create: (model) => {
    const language = model.language
      ? ` LANGUAGE ${/^\d+$/.test(model.language) ? model.language : literal(model.language)}`
      : '';
    const columns = model.fields
      .map((field) => `${mssqlQuote(field)}${language}`)
      .join(', ');
    // Run by EXEC, since the key index is the primary key Prisma named, read first
    const escape = (sql: string) => sql.replace(/'/g, "''");
    const before = escape(
      `CREATE FULLTEXT INDEX ON ${mssqlQuote(model.table)} (${columns}) KEY INDEX `
    );
    const after = escape(
      ` ON ${mssqlQuote(MSSQL_CATALOG)} WITH CHANGE_TRACKING AUTO`
    );
    // EXEC takes literals and variables only, so the statement is built in a variable first
    return [
      `IF NOT EXISTS (SELECT 1 FROM sys.fulltext_catalogs WHERE name = ${literal(MSSQL_CATALOG)}) CREATE FULLTEXT CATALOG ${mssqlQuote(MSSQL_CATALOG)}`,
      `DECLARE @key sysname = (SELECT name FROM sys.indexes WHERE object_id = OBJECT_ID(${literal(model.table)}) AND is_primary_key = 1); ` +
        `DECLARE @sql nvarchar(max) = N'${before}' + QUOTENAME(@key) + N'${after}'; EXEC(@sql)`
    ];
  },
  drop: (model) => [`DROP FULLTEXT INDEX ON ${mssqlQuote(model.table)}`],
  match: (model, words, limit) => {
    const table = raw(mssqlQuote(model.table));
    const columns = raw(model.fields.map(mssqlQuote).join(', '));
    // One CONTAINSTABLE per word: the AND of a single one holds within one column, so words of different fields never
    // matched together
    const matches = words.map((word, index) => {
      const alias = raw(`k${index}`);
      return sqltag`JOIN CONTAINSTABLE(${table}, (${columns}), ${`"${word}*"`}) ${alias} ON t.[id] = ${alias}.[KEY]`;
    });
    const rank = raw(words.map((_, index) => `k${index}.[RANK]`).join(' + '));
    return sqltag`SELECT TOP (${limit}) t.[id] AS id FROM ${table} t ${join(matches, ' ')} ORDER BY ${rank} DESC`;
  }
};
