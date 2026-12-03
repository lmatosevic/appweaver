import { DatabaseType } from '@appweaver/common';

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
 * outside of the strings, the quoted names, the comments, the dollar quotes of PostgreSQL and the `BEGIN ... END`
 * bodies of the triggers and the procedures.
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
      i = endOfQuoted(sql, char, i + 1);
    } else if (
      char === '$' &&
      type === DatabaseType.PostgreSQL &&
      /^\$[A-Za-z_]*\$/.test(sql.slice(i))
    ) {
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i))![0];
      i = endOf(sql, tag, i + tag.length);
    } else if (/[A-Za-z_]/.test(char) && !/[\w$]/.test(sql[i - 1] ?? '')) {
      const word = /^[A-Za-z_]\w*/.exec(sql.slice(i))![0];
      const upper = word.toUpperCase();
      if (upper === 'BEGIN' && opensBlock(sql, i + word.length)) {
        depth++;
      } else if (upper === 'CASE' && depth > 0) {
        depth++;
      } else if (upper === 'END' && depth > 0) {
        depth--;
      }
      i += word.length;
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

/** The index after a quoted text, a doubled quote being an escaped one. */
function endOfQuoted(sql: string, quote: string, from: number): number {
  let i = from;
  while (i < sql.length) {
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
