import { DatabaseType } from '@appweaver/common';

/** A dollar quote tag of PostgreSQL, `$$` or `$name$`, its name not starting with a digit (`$1` is a parameter). */
const DOLLAR_TAG = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/;

/** The words after `END` closing a compound statement of a procedure body, not a `BEGIN` block. */
const UNCOUNTED_WORDS = new Set(['IF', 'LOOP', 'WHILE', 'REPEAT']);

/** The words after `END` belonging to it, `END CASE` closing a counted `CASE`. */
const CLOSED_WORDS = new Set([...UNCOUNTED_WORDS, 'CASE']);

/** The words after `BEGIN` starting a transaction instead of a block. */
const TRANSACTION_WORDS = new Set([
  'TRANSACTION',
  'WORK',
  'DEFERRED',
  'IMMEDIATE',
  'EXCLUSIVE',
  'TRAN'
]);

/**
 * Splits a SQL file into the statements its database runs one at a time. On SQL Server the file is split into its
 * batches at the lines holding only `GO`, each sent whole. On the other databases it is split at the semicolons
 * outside of the strings (with the backslash escapes of MySQL and of the `E'...'` strings of PostgreSQL), the quoted
 * names, the comments, the dollar quotes of PostgreSQL and the `BEGIN ... END` bodies of the triggers and the
 * procedures, their `END IF`, `END CASE`, `END LOOP`, `END WHILE` and `END REPEAT` included.
 *
 * @param {string} sql - The content of the file.
 * @param {DatabaseType} type - The database.
 * @return {string[]} The statements, without the empty ones.
 */
export function splitSqlStatements(sql: string, type: DatabaseType): string[] {
  if (type === DatabaseType.SQLServer) {
    return sql
      .split(/^\s*GO\s*;?\s*$/im)
      .map((batch) => batch.trim())
      .filter((batch) => batch !== '' && !isOnlyComments(batch));
  }

  const statements: string[] = [];
  let start = 0;
  let depth = 0;
  let i = 0;
  while (i < sql.length) {
    const char = sql[i];
    const next = sql[i + 1];

    if (char === '-' && next === '-') {
      i = endOf(sql, '\n', i + 2);
    } else if (char === '/' && next === '*') {
      i = endOf(sql, '*/', i + 2);
    } else if (char === "'" || char === '"' || char === '`') {
      i = endOfQuoted(sql, char, i + 1, backslashEscapes(sql, i, type));
    } else if (
      char === '$' &&
      type === DatabaseType.PostgreSQL &&
      DOLLAR_TAG.test(sql.slice(i))
    ) {
      const tag = DOLLAR_TAG.exec(sql.slice(i))![0];
      i = endOf(sql, tag, i + tag.length);
    } else if (/[A-Za-z_]/.test(char) && !/[\w$]/.test(sql[i - 1] ?? '')) {
      const word = /^[A-Za-z_]\w*/.exec(sql.slice(i))![0];
      const upper = word.toUpperCase();
      i += word.length;
      if (upper === 'BEGIN' && opensBlock(sql, i)) {
        depth++;
      } else if (upper === 'CASE' && depth > 0) {
        depth++;
      } else if (upper === 'END' && depth > 0) {
        // END IF, END LOOP, ... close a statement never counted, END CASE the counted CASE
        const closed = /^[ \t\r\n]+([A-Za-z_]\w*)/.exec(sql.slice(i));
        const construct = closed?.[1].toUpperCase();
        if (construct && CLOSED_WORDS.has(construct)) {
          i += closed![0].length;
        }
        if (construct !== undefined && UNCOUNTED_WORDS.has(construct)) {
          continue;
        }
        depth--;
      }
    } else if (char === ';' && depth === 0) {
      statements.push(sql.slice(start, i));
      start = i + 1;
      i++;
    } else {
      i++;
    }
  }
  statements.push(sql.slice(start));

  return statements
    .map((statement) => statement.trim())
    .filter((statement) => statement !== '' && !isOnlyComments(statement));
}

/** Whether a `BEGIN` opens a block, not a transaction (`BEGIN;`, `BEGIN TRANSACTION`). */
function opensBlock(sql: string, from: number): boolean {
  const rest = sql.slice(from).trimStart();
  if (rest.startsWith(';') || rest === '') {
    return false;
  }
  const word = /^[A-Za-z_]+/.exec(rest)?.[0]?.toUpperCase();
  return !word || !TRANSACTION_WORDS.has(word);
}

/** The index after the end marker, or the end of the text. */
function endOf(sql: string, marker: string, from: number): number {
  const index = sql.indexOf(marker, from);
  return index === -1 ? sql.length : index + marker.length;
}

/**
 * Whether a backslash escapes the next character of the string starting at an index: the strings of MySQL, and the
 * `E'...'` strings of PostgreSQL.
 */
function backslashEscapes(
  sql: string,
  index: number,
  type: DatabaseType
): boolean {
  if (sql[index] === '`') {
    return false;
  }
  if (type === DatabaseType.MySQL) {
    return true;
  }
  return (
    type === DatabaseType.PostgreSQL &&
    sql[index] === "'" &&
    /[Ee]/.test(sql[index - 1] ?? '') &&
    !/[\w$]/.test(sql[index - 2] ?? '')
  );
}

/** The index after a quoted text, a doubled quote, or a quote after a backslash where it escapes, being escaped. */
function endOfQuoted(
  sql: string,
  quote: string,
  from: number,
  backslash: boolean
): number {
  let i = from;
  while (i < sql.length) {
    if (backslash && sql[i] === '\\') {
      i += 2;
      continue;
    }
    if (sql[i] === quote) {
      if (sql[i + 1] === quote) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i++;
  }
  return sql.length;
}

function isOnlyComments(statement: string): boolean {
  return (
    statement
      .replace(/--[^\n]*/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .trim() === ''
  );
}
