import { DatabaseType } from '@appweaver/common';
import {
  fullTextDialect,
  FullTextModel,
  isFullTextTable,
  searchWords
} from '../../search/full-text-dialect';

const model: FullTextModel = {
  name: 'Post',
  table: 'Post',
  fields: ['title', 'content']
};

describe('full-text-dialect', () => {
  describe('searchWords', () => {
    test('keeps the runs of letters and digits', () => {
      expect(searchWords('Ferries, from "Split"* to Vis 2026!')).toEqual([
        'Ferries',
        'from',
        'Split',
        'to',
        'Vis',
        '2026'
      ]);
      expect(searchWords('Čakovec Ｆｕｌｌ')).toEqual(['Čakovec', 'Full']);
      expect(searchWords('*:() & | !')).toEqual([]);
    });

    test('keeps at most 16 words', () => {
      expect(searchWords('a '.repeat(20))).toHaveLength(16);
    });
  });

  describe('fullTextDialect', () => {
    test('names the index after its definition', () => {
      const dialect = fullTextDialect(DatabaseType.PostgreSQL);
      const name = dialect.indexName(model);

      expect(name).toMatch(/^Post_fts_[0-9a-f]{8}$/);
      expect(dialect.indexName({ ...model, language: 'english' })).not.toBe(
        name
      );
      expect(dialect.ownsIndex(model, name)).toBe(true);
      expect(dialect.ownsIndex(model, 'Post_fts_other')).toBe(false);
      expect(dialect.ownsIndex(model, 'Post_title_idx')).toBe(false);
    });

    test('indexes the vector of the fields on PostgreSQL, qualified by the schema', () => {
      const dialect = fullTextDialect(DatabaseType.PostgreSQL, 'cms');
      const name = dialect.indexName(model);

      expect(dialect.create({ ...model, language: 'english' })[0]).toContain(
        `ON "cms"."Post" USING GIN (to_tsvector('english'::regconfig, coalesce("title", '') || ' ' || coalesce("content", '')))`
      );
      expect(dialect.drop(model, name)).toEqual([
        `DROP INDEX IF EXISTS "cms"."${name}"`
      ]);
      const match = dialect.match(model, ['ferries', 'split'], 10);
      expect(match.sql).toContain(
        `FROM "cms"."Post" WHERE to_tsvector('simple'::regconfig`
      );
      expect(match.values).toEqual([
        'ferries:* & split:*',
        'ferries:* & split:*',
        10
      ]);
      expect(
        fullTextDialect(DatabaseType.PostgreSQL).drop(model, name)
      ).toEqual([`DROP INDEX IF EXISTS "${name}"`]);
    });

    test('creates an FTS5 table kept in line by triggers on SQLite', () => {
      const dialect = fullTextDialect(DatabaseType.Sqlite);
      const name = dialect.indexName(model);
      const statements = dialect.create(model);

      expect(statements[0]).toBe(
        `CREATE VIRTUAL TABLE "${name}" USING fts5("title", "content", content='Post', content_rowid='id', tokenize='unicode61 remove_diacritics 2')`
      );
      expect(statements.slice(1, 4).join('\n')).toContain(
        `AFTER UPDATE ON "Post" BEGIN INSERT INTO "${name}" ("${name}", rowid, "title", "content") VALUES ('delete', old."id", old."title", old."content");`
      );
      expect(statements[4]).toBe(
        `INSERT INTO "${name}" ("${name}") VALUES ('rebuild')`
      );
      expect(dialect.drop(model, name)).toHaveLength(5);
      const match = dialect.match(model, ['split'], 5);
      expect(match.sql).toContain('SELECT f.rowid AS id FROM');
      expect(match.values).toEqual(['"split"*', 5]);
      expect(dialect.missingParts!(model).values).toEqual([
        `${name}_ai`,
        `${name}_ad`,
        `${name}_au`,
        'Post'
      ]);
    });

    test('keys the FTS5 table of a string id by a table of the keys on SQLite', () => {
      const dialect = fullTextDialect(DatabaseType.Sqlite);
      const keyed = { ...model, stringId: true };
      const name = dialect.indexName(keyed);
      const statements = dialect.create(keyed);

      expect(name).not.toBe(dialect.indexName(model));
      expect(isFullTextTable(name)).toBe(true);
      expect(isFullTextTable(`${name}_keys`)).toBe(true);
      expect(isFullTextTable(`${name}_docsize`)).toBe(true);
      expect(isFullTextTable('Post_fts')).toBe(false);
      expect(isFullTextTable('Post')).toBe(false);
      expect(statements[0]).toBe(
        `CREATE TABLE "${name}_keys" ("key" INTEGER PRIMARY KEY, "id" TEXT NOT NULL UNIQUE)`
      );
      expect(statements[1]).toBe(
        `CREATE VIRTUAL TABLE "${name}" USING fts5("title", "content", tokenize='unicode61 remove_diacritics 2')`
      );
      expect(statements[2]).toContain(
        `INSERT INTO "${name}_keys" ("id") VALUES (new."id");`
      );
      expect(statements.at(-1)).toBe(
        `INSERT INTO "${name}" (rowid, "title", "content") SELECT k."key", t."title", t."content" FROM "Post" t JOIN "${name}_keys" k ON k."id" = t."id"`
      );
      expect(dialect.drop(keyed, name).at(-1)).toBe(
        `DROP TABLE IF EXISTS "${name}_keys"`
      );
      expect(dialect.match(keyed, ['split'], 5).sql).toContain(
        `SELECT k."id" AS id FROM`
      );
    });

    test('adds a FULLTEXT index matched in boolean mode on MySQL', () => {
      const dialect = fullTextDialect(DatabaseType.MySQL);
      const name = dialect.indexName(model);

      expect(dialect.create(model)).toEqual([
        `ALTER TABLE \`Post\` ADD FULLTEXT INDEX \`${name}\` (\`title\`, \`content\`)`
      ]);
      expect(dialect.drop(model, name)).toEqual([
        `ALTER TABLE \`Post\` DROP INDEX \`${name}\``
      ]);
      expect(dialect.match(model, ['ferries', 'split'], 5).values).toEqual([
        '+ferries* +split*',
        '+ferries* +split*',
        5
      ]);
    });

    test('creates the full-text index of the primary key on SQL Server', () => {
      const dialect = fullTextDialect(DatabaseType.SQLServer);
      const statements = dialect.create({ ...model, language: 'English' });

      expect(dialect.indexName(model)).toBe('content,title');
      expect(dialect.ownsIndex(model, 'anything')).toBe(true);
      expect(statements[0]).toContain('CREATE FULLTEXT CATALOG [appweaver]');
      expect(statements[1]).toContain(
        `DECLARE @sql nvarchar(max) = N'CREATE FULLTEXT INDEX ON [Post] ([title] LANGUAGE ''English'', [content] LANGUAGE ''English'') KEY INDEX ' + QUOTENAME(@key) + N' ON [appweaver] WITH CHANGE_TRACKING AUTO'; EXEC(@sql)`
      );
      expect(dialect.create({ ...model, language: '1033' })[1]).toContain(
        '[title] LANGUAGE 1033'
      );
      expect(dialect.drop(model, 'content,title')).toEqual([
        'DROP FULLTEXT INDEX ON [Post]'
      ]);
      // One CONTAINSTABLE per word, since the words of different columns never match one together
      const match = dialect.match(model, ['ferries', 'split'], 5);
      expect(match.values).toEqual([5, '"ferries*"', '"split*"']);
      expect(match.sql).toContain(
        'JOIN CONTAINSTABLE([Post], ([title], [content]), ?) k1 ON t.[id] = k1.[KEY]'
      );
      expect(match.sql).toContain('ORDER BY k0.[RANK] + k1.[RANK] DESC');
    });
  });
});
