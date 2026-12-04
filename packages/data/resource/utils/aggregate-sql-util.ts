import { empty, join, raw, Sql, sqltag } from '@prisma/client/runtime/client';
import { DatabaseType, isArray } from '@appweaver/common';
import { AggregationOperations, AggregationRange } from './aggregate-util';

/** The Prisma types of the columns a `where` is compiled against, by field name. */
export type ColumnTypes = Map<string, string>;

/** The SQL of a database the aggregate statement differs in. */
type AggregateDialect = {
  type: DatabaseType;
  quote: (name: string) => string;
  table: (name: string) => string;
};

/** A Prisma aggregation result of a period, the `_first` and `_last` values beside the operators. */
export type PeriodResult = Record<string, Record<string, any>>;

/** The scalar types a `where` compiles for, the others (`Json`, `Bytes`, the lists) left to Prisma. */
const COMPILED_TYPES = new Set([
  'String',
  'Int',
  'BigInt',
  'Float',
  'Decimal',
  'Boolean',
  'DateTime'
]);

/** The columns of the period and of the record count of a row, starting with underscores where a field name cannot. */
export const PERIOD = '__b';
const COUNT = '__n';

const TRUE = raw('1=1');
const FALSE = raw('1=0');
const COMPARISONS: Record<string, string> = {
  lt: '<',
  lte: '<=',
  gt: '>',
  gte: '>='
};
const LIKE_PATTERNS: Record<string, (value: string) => string> = {
  contains: (value) => `%${value}%`,
  startsWith: (value) => `${value}%`,
  endsWith: (value) => `%${value}`
};

/**
 * The SQL dialect of the aggregates of a database.
 *
 * @param {DatabaseType} type - The database type.
 * @param {string} [schema] - The PostgreSQL schema of the connection.
 * @return {AggregateDialect} The dialect.
 */
export function aggregateDialect(
  type: DatabaseType,
  schema?: string
): AggregateDialect {
  const quote =
    type === DatabaseType.MySQL
      ? (name: string) => `\`${name.replace(/`/g, '``')}\``
      : type === DatabaseType.SQLServer
        ? (name: string) => `[${name.replace(/]/g, ']]')}]`
        : (name: string) => `"${name.replace(/"/g, '""')}"`;
  return {
    type,
    quote,
    table: (name) => (schema ? `${quote(schema)}.${quote(name)}` : quote(name))
  };
}

/**
 * Compiles a Prisma `where` of the scalar columns of a model to SQL, with the semantics of the SQL Prisma generates:
 * `AND`, `OR` and `NOT` (a list being the conjunction of the negated conditions), a value or `null`, and `equals`,
 * `not`, `in`, `notIn`, `lt`, `lte`, `gt`, `gte`, `contains`, `startsWith` and `endsWith` (`mode: 'insensitive'` on
 * PostgreSQL). Anything else, a relation filter, a JSON or a list column, is left to Prisma.
 *
 * @param {Object} where - The Prisma `where`.
 * @param {AggregateDialect} dialect - The SQL dialect.
 * @param {ColumnTypes} columns - The scalar columns of the model and their Prisma types.
 * @return {Sql | undefined} The condition, or `undefined` for a `where` it cannot compile.
 */
export function compileWhere(
  where: Record<string, any> | null | undefined,
  dialect: AggregateDialect,
  columns: ColumnTypes
): Sql | undefined {
  if (!where) {
    return TRUE;
  }
  if (!isCondition(where)) {
    return undefined;
  }

  const parts: Sql[] = [];
  for (const [key, condition] of Object.entries(where)) {
    if (condition === undefined) {
      continue;
    }

    let part: Sql | undefined;
    if (key === 'AND' || key === 'NOT') {
      const list = isArray(condition) ? condition : [condition];
      const compiled = list.map((item) => compileWhere(item, dialect, columns));
      if (compiled.some((item) => item === undefined)) {
        return undefined;
      }
      part =
        key === 'AND'
          ? conjunction(compiled as Sql[])
          : conjunction(
              (compiled as Sql[]).map((item) => sqltag`NOT (${item})`)
            );
    } else if (key === 'OR') {
      if (!isArray(condition)) {
        return undefined;
      }
      const compiled = condition.map((item) =>
        compileWhere(item, dialect, columns)
      );
      if (compiled.some((item) => item === undefined)) {
        return undefined;
      }
      part = compiled.length ? sqltag`(${join(compiled, ' OR ')})` : FALSE;
    } else {
      const type = columns.get(key);
      if (!type || !COMPILED_TYPES.has(type)) {
        return undefined;
      }
      part = compileField(dialect.quote(key), condition, dialect, type);
    }

    if (!part) {
      return undefined;
    }
    parts.push(part);
  }

  return conjunction(parts);
}

/**
 * Builds the statement aggregating a model in one pass: the rows of the `where` grouped by period, with a `CASE` tree
 * over the starts of the periods, the whole range in a row of its own, and the `first` and `last` values taken with
 * window functions. Its rows hold the period (`__b`, `-1` for the whole range), the record count (`__n`), and a column
 * `<operator>__<field>` per selected operation.
 *
 * @param {AggregateDialect} dialect - The SQL dialect.
 * @param {string} table - The table of the model.
 * @param {Sql} where - The compiled condition, the range of the periods included.
 * @param {string} dateField - The date field of the periods.
 * @param {AggregationOperations} operations - The selected operations.
 * @param {AggregationRange[]} periods - The periods, none to aggregate the whole range only.
 * @param {ColumnTypes} columns - The scalar columns of the model and their Prisma types.
 * @return {Sql} The statement.
 */
export function aggregateStatement(
  dialect: AggregateDialect,
  table: string,
  where: Sql,
  dateField: string,
  operations: AggregationOperations,
  periods: AggregationRange[],
  columns: ColumnTypes
): Sql {
  const q = dialect.quote;
  const fields = selectedFields(operations);
  const boundary = operations.first.length + operations.last.length > 0;
  const date = q(dateField);
  const id = q('id');

  const bucket =
    periods.length > 1 ? bucketCase(dialect, date, periods) : raw('0');
  const source = sqltag`SELECT ${bucket} AS ${raw(q(PERIOD))}, ${raw(
    [`${date} AS ${q('__d')}`, `${id} AS ${q('__i')}`, ...fields.map(q)].join(
      ', '
    )
  )} FROM ${raw(dialect.table(table))} WHERE ${where}`;

  const numbered = boundary
    ? raw(
        `, ${q('s')} AS (SELECT ${q('s0')}.*, ` +
          [
            `ROW_NUMBER() OVER (PARTITION BY ${q(PERIOD)} ORDER BY ${q('__d')} ASC, ${q('__i')} ASC) AS ${q('__rf')}`,
            `ROW_NUMBER() OVER (PARTITION BY ${q(PERIOD)} ORDER BY ${q('__d')} DESC, ${q('__i')} DESC) AS ${q('__rl')}`,
            `ROW_NUMBER() OVER (ORDER BY ${q('__d')} ASC, ${q('__i')} ASC) AS ${q('__tf')}`,
            `ROW_NUMBER() OVER (ORDER BY ${q('__d')} DESC, ${q('__i')} DESC) AS ${q('__tl')}`
          ].join(', ') +
          ` FROM ${q('s0')})`
      )
    : empty;
  const from = q(boundary ? 's' : 's0');

  const select = (total: boolean) =>
    [
      `COUNT(*) AS ${q(COUNT)}`,
      ...aggregateColumns(dialect, operations, columns),
      ...boundaryColumns(dialect, operations, total)
    ].join(', ');

  const perPeriod =
    periods.length > 1
      ? raw(
          `SELECT ${q(PERIOD)} AS ${q(PERIOD)}, ${select(false)} FROM ${from} GROUP BY ${q(PERIOD)} UNION ALL `
        )
      : empty;

  return sqltag`WITH ${raw(q('s0'))} AS (${source})${numbered} ${perPeriod}${raw(
    `SELECT -1 AS ${q(PERIOD)}, ${select(true)} FROM ${from}`
  )}`;
}

/**
 * Maps a row of the aggregate statement to the result of a Prisma aggregation, its values in the types Prisma returns
 * for them: a number for the counts, the averages and the `Int` and `Float` fields, a `bigint` for the `BigInt` fields
 * and a `Date` for the dates.
 *
 * @param {Object | undefined} row - The row, undefined for a period without a record.
 * @param {AggregationOperations} operations - The selected operations.
 * @param {ColumnTypes} columns - The scalar columns of the model and their Prisma types.
 * @return {PeriodResult} The result.
 */
export function mapAggregateRow(
  row: Record<string, unknown> | undefined,
  operations: AggregationOperations,
  columns: ColumnTypes
): PeriodResult {
  const result: PeriodResult = {};
  const read = (operator: string, field: string) => {
    const value = row?.[`${operator}__${field}`];
    if (operator === 'count') {
      return field === '_all' ? Number(row?.[COUNT] ?? 0) : Number(value ?? 0);
    }
    if (value === null || value === undefined) {
      return null;
    }
    return operator === 'avg'
      ? Number(value)
      : toFieldValue(value, columns.get(field));
  };

  for (const [key, fields] of Object.entries(operations.aggregate)) {
    const operator = key.slice(1);
    result[key] = {};
    for (const field of Object.keys(fields)) {
      result[key][field] = read(operator, field);
    }
  }
  for (const operator of ['first', 'last'] as const) {
    if (operations[operator].length) {
      result[`_${operator}`] = Object.fromEntries(
        operations[operator].map((field) => [field, read(operator, field)])
      );
    }
  }
  return result;
}

function compileField(
  column: string,
  condition: unknown,
  dialect: AggregateDialect,
  type: string,
  insensitive = false
): Sql | undefined {
  if (condition === null) {
    return raw(`${column} IS NULL`);
  }
  if (!isCondition(condition)) {
    return comparison(column, '=', condition, type, insensitive);
  }

  const { mode, ...operators } = condition;
  if (mode !== undefined && mode !== 'default') {
    if (mode !== 'insensitive' || dialect.type !== DatabaseType.PostgreSQL) {
      return undefined;
    }
  }
  const lower = mode === 'insensitive';

  const parts: Sql[] = [];
  for (const [operator, value] of Object.entries(operators)) {
    if (value === undefined) {
      continue;
    }
    let part: Sql | undefined;
    switch (operator) {
      case 'equals':
        part = compileField(column, value, dialect, type, lower);
        break;
      case 'not':
        part =
          value === null
            ? raw(`${column} IS NOT NULL`)
            : isCondition(value)
              ? negate(compileField(column, { mode, ...value }, dialect, type))
              : comparison(column, '<>', value, type, lower);
        break;
      case 'in':
      case 'notIn': {
        if (!isArray(value)) {
          return undefined;
        }
        const values = value.map((item) => fieldValue(item, type, lower));
        if (values.some((item) => item === undefined)) {
          return undefined;
        }
        part = values.length
          ? sqltag`${raw(lower ? `LOWER(${column})` : column)} ${raw(operator === 'in' ? 'IN' : 'NOT IN')} (${join(values)})`
          : operator === 'in'
            ? FALSE
            : TRUE;
        break;
      }
      default:
        if (COMPARISONS[operator]) {
          part = comparison(column, COMPARISONS[operator], value, type, lower);
        } else if (LIKE_PATTERNS[operator] && typeof value === 'string') {
          const like = lower ? 'ILIKE' : 'LIKE';
          part = sqltag`${raw(column)} ${raw(like)} ${LIKE_PATTERNS[operator](value)}`;
        }
    }
    if (!part) {
      return undefined;
    }
    parts.push(part);
  }
  return conjunction(parts);
}

/** A comparison of a column with a value, both lowered for an insensitive one. */
function comparison(
  column: string,
  operator: string,
  value: unknown,
  type: string,
  insensitive: boolean
): Sql | undefined {
  const bound = fieldValue(value, type, insensitive);
  return (
    bound &&
    sqltag`${raw(insensitive ? `LOWER(${column})` : column)} ${raw(operator)} ${bound}`
  );
}

/**
 * The SQL of a value compared with a column: a date of a `DateTime` column bound as a `Date`, so the driver writes it
 * as the column stores it (a text would be compared as a text, its offset ignored), and an insensitive text lowered.
 * Undefined for a value the column cannot hold, left to Prisma.
 */
function fieldValue(
  value: unknown,
  type: string,
  insensitive: boolean
): Sql | undefined {
  if (type === 'DateTime') {
    const date =
      value instanceof Date
        ? value
        : typeof value === 'string'
          ? new Date(value)
          : undefined;
    return date && !isNaN(date.getTime()) ? sqltag`${date}` : undefined;
  }
  if (insensitive) {
    return typeof value === 'string' ? sqltag`LOWER(${value})` : undefined;
  }
  return sqltag`${value}`;
}

/** Whether a value is a condition object, not a value such as a `Date` or a `Decimal`. */
function isCondition(value: unknown): value is Record<string, any> {
  if (typeof value !== 'object' || value === null || isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function negate(condition: Sql | undefined): Sql | undefined {
  return condition && sqltag`NOT (${condition})`;
}

function conjunction(parts: Sql[]): Sql {
  if (parts.length === 0) {
    return TRUE;
  }
  return parts.length === 1 ? parts[0] : sqltag`(${join(parts, ' AND ')})`;
}

/**
 * The index of the period of a date: a `CASE` over groups of about the square root of the periods, each a `CASE`
 * over its periods, so a row is compared with tens of starts for a thousand periods, and nested two levels only, the
 * limit of SQL Server being ten. The starts are bound, but written on SQL Server, whose 2,100 parameters a thousand
 * periods and a filter would exceed.
 */
function bucketCase(
  dialect: AggregateDialect,
  date: string,
  periods: AggregationRange[]
): Sql {
  const start = (value: Date): Sql =>
    dialect.type === DatabaseType.SQLServer
      ? raw(`CAST('${value.toISOString().replace('Z', '')}' AS DATETIME2)`)
      : sqltag`${value}`;
  const size = Math.ceil(Math.sqrt(periods.length));
  const groups: Sql[] = [];
  for (let first = 0; first < periods.length; first += size) {
    const indexes = periods
      .slice(first, first + size)
      .map((_, offset) => first + offset);
    const last = indexes[indexes.length - 1];
    const group =
      indexes.length > 1
        ? sqltag`CASE ${join(
            indexes
              .slice(0, -1)
              .map(
                (index) =>
                  sqltag`WHEN ${raw(date)} < ${start(periods[index + 1].from)} THEN ${raw(String(index))}`
              ),
            ' '
          )} ELSE ${raw(String(last))} END`
        : raw(String(last));
    const end = periods[last + 1]?.from;
    groups.push(
      end ? sqltag`WHEN ${raw(date)} < ${start(end)} THEN ${group}` : group
    );
  }
  if (groups.length === 1) {
    return groups[0];
  }
  const fallback = groups.pop() as Sql;
  return sqltag`CASE ${join(groups, ' ')} ELSE ${fallback} END`;
}

function selectedFields(operations: AggregationOperations): string[] {
  const fields = new Set<string>([...operations.first, ...operations.last]);
  for (const selected of Object.values(operations.aggregate)) {
    for (const field of Object.keys(selected)) {
      if (field !== '_all') {
        fields.add(field);
      }
    }
  }
  return [...fields];
}

function aggregateColumns(
  dialect: AggregateDialect,
  operations: AggregationOperations,
  columns: ColumnTypes
): string[] {
  const q = dialect.quote;
  const mssql = dialect.type === DatabaseType.SQLServer;
  const result: string[] = [];
  for (const [key, fields] of Object.entries(operations.aggregate)) {
    const operator = key.slice(1);
    for (const field of Object.keys(fields)) {
      if (field === '_all') {
        continue;
      }
      const column = q(field);
      let expression: string;
      switch (operator) {
        case 'sum':
          // SQL Server sums an INT into an INT, overflowing past 2^31
          expression = `SUM(${mssql && columns.get(field) === 'Int' ? `CAST(${column} AS BIGINT)` : column})`;
          break;
        case 'avg':
          expression = `AVG(${mssql ? `CAST(${column} AS FLOAT)` : column})`;
          break;
        default:
          expression = `${operator.toUpperCase()}(${column})`;
      }
      result.push(`${expression} AS ${q(`${operator}__${field}`)}`);
    }
  }
  return result;
}

function boundaryColumns(
  dialect: AggregateDialect,
  operations: AggregationOperations,
  total: boolean
): string[] {
  const q = dialect.quote;
  return (['first', 'last'] as const).flatMap((operator) => {
    const rank = q(`__${total ? 't' : 'r'}${operator === 'first' ? 'f' : 'l'}`);
    return operations[operator].map(
      (field) =>
        `MAX(CASE WHEN ${rank} = 1 THEN ${q(field)} END) AS ${q(`${operator}__${field}`)}`
    );
  });
}

function toFieldValue(value: unknown, type: string | undefined): unknown {
  switch (type) {
    case 'DateTime':
      return value instanceof Date ? value : new Date(value as string);
    case 'BigInt':
      return typeof value === 'bigint' ? value : BigInt(String(value));
    case 'Int':
    case 'Float':
      return Number(value);
    default:
      return value;
  }
}
