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

  test('keeps the END IF, END CASE and END LOOP of a procedure body in its block', () => {
    const sql = `CREATE PROCEDURE p(n INT)
    BEGIN
      IF n > 0 THEN
        SET @a = 1;
      ELSEIF n < 0 THEN
        SET @a = (CASE WHEN n < -9 THEN 2 ELSE 3 END);
      END IF;
      CASE n
        WHEN 0 THEN SET @b = 0;
        ELSE SET @b = 1;
      END CASE;
      l: LOOP
        LEAVE l;
      END LOOP l;
      WHILE n > 0 DO SET n = n - 1; END WHILE;
      REPEAT SET n = n + 1; UNTIL n > 2 END REPEAT;
    END;
    SELECT 1;`;

    const statements = splitSqlStatements(sql, DatabaseType.MySQL);
    expect(statements).toHaveLength(2);
    expect(statements[0]).toMatch(/END REPEAT;\s+END$/);
    expect(statements[1]).toBe('SELECT 1');
  });

  test('reads the backslash escapes of the strings of MySQL and the E strings of PostgreSQL', () => {
    expect(
      splitSqlStatements(
        'INSERT INTO t VALUES (\'it\\\'s; here\', "a\\"; b"); SELECT 1',
        DatabaseType.MySQL
      )
    ).toEqual([
      'INSERT INTO t VALUES (\'it\\\'s; here\', "a\\"; b")',
      'SELECT 1'
    ]);
    expect(
      splitSqlStatements(
        "SELECT E'it\\'s; here', 'a\\'; SELECT 1",
        DatabaseType.PostgreSQL
      )
    ).toEqual(["SELECT E'it\\'s; here', 'a\\'", 'SELECT 1']);
  });

  test('reads the dollar quote tags of PostgreSQL holding digits', () => {
    const sql = `CREATE FUNCTION f() RETURNS int AS $f1$ SELECT 1; $f1$ LANGUAGE sql;
    PREPARE q AS SELECT $1; SELECT 2;`;

    expect(splitSqlStatements(sql, DatabaseType.PostgreSQL)).toEqual([
      'CREATE FUNCTION f() RETURNS int AS $f1$ SELECT 1; $f1$ LANGUAGE sql',
      'PREPARE q AS SELECT $1',
      'SELECT 2'
    ]);
  });
});
