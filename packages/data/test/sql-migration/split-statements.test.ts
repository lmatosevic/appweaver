import { DatabaseType } from '@appweaver/common';
import { splitSqlStatements } from '../../sql-migration/split-statements';

describe('splitSqlStatements', () => {
  test('splits at the semicolons outside of the strings, names and comments', () => {
    const sql = `
      -- a comment; with a semicolon
      CREATE TABLE "a;b" (x TEXT DEFAULT 'it''s; fine');
      /* block; comment */
      INSERT INTO t VALUES ('x');
      SELECT \`c;d\` FROM t
    `;

    expect(splitSqlStatements(sql, DatabaseType.MySQL)).toEqual([
      `-- a comment; with a semicolon\n      CREATE TABLE "a;b" (x TEXT DEFAULT 'it''s; fine')`,
      `/* block; comment */\n      INSERT INTO t VALUES ('x')`,
      'SELECT `c;d` FROM t'
    ]);
  });

  test('keeps the dollar quoted bodies of PostgreSQL whole', () => {
    const sql = `CREATE FUNCTION f() RETURNS trigger AS $body$
      BEGIN NEW.a := 1; RETURN NEW; END;
    $body$ LANGUAGE plpgsql;
    SELECT $$a;b$$;`;

    const statements = splitSqlStatements(sql, DatabaseType.PostgreSQL);
    expect(statements).toHaveLength(2);
    expect(statements[0]).toContain('RETURN NEW; END;');
    expect(statements[1]).toBe('SELECT $$a;b$$');
  });

  test('keeps the BEGIN ... END body of a trigger whole', () => {
    const sql = `CREATE TRIGGER t AFTER INSERT ON a FOR EACH ROW
    BEGIN
      UPDATE b SET n = CASE WHEN n > 0 THEN n ELSE 0 END + 1;
      DELETE FROM c;
    END;
    BEGIN TRANSACTION;
    BEGIN;
    SELECT 1;`;

    expect(splitSqlStatements(sql, DatabaseType.Sqlite)).toEqual([
      expect.stringMatching(/^CREATE TRIGGER[\s\S]*DELETE FROM c;\s+END$/),
      'BEGIN TRANSACTION',
      'BEGIN',
      'SELECT 1'
    ]);
  });

  test('splits SQL Server into the batches between the GO lines', () => {
    const sql = `CREATE TABLE a (x INT);
INSERT INTO a VALUES (1);
GO
CREATE VIEW v AS SELECT x FROM a;
go
-- only a comment
GO`;

    expect(splitSqlStatements(sql, DatabaseType.SQLServer)).toEqual([
      'CREATE TABLE a (x INT);\nINSERT INTO a VALUES (1);',
      'CREATE VIEW v AS SELECT x FROM a;'
    ]);
  });

  test('reads an unterminated string or comment to the end', () => {
    expect(splitSqlStatements("SELECT 'a; b", DatabaseType.Sqlite)).toEqual([
      "SELECT 'a; b"
    ]);
    expect(splitSqlStatements('SELECT 1 /* a; b', DatabaseType.Sqlite)).toEqual(
      ['SELECT 1 /* a; b']
    );
  });
});
