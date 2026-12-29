import { isArray, isBoolean, isNumber, isString } from '@appweaver/common';
import { exportConfig } from '../export/export-config';

/**
 * Converts an array of data into a CSV-formatted string (RFC 4180, a row ending with a line feed). A cell is quoted
 * when it holds the delimiter, a quote or a line feed, with its quotes doubled.
 *
 * @param {Object[]} data - The array of data to be converted into CSV format, each a record or an array of cells.
 * @param {boolean} [header=false] - Whether to include a header row in the generated CSV.
 * @param {string[]} [columns] - The keys of the columns, in their order, so the rows of several calls line up: a key a
 * record lacks is an empty cell, and a key outside of them is left out. Default: the keys of the first record.
 * @return {string} The CSV-formatted string representation of the input data.
 */
export function toCsv(
  data: any[],
  header: boolean = false,
  columns?: string[]
): string {
  const delimiter = exportConfig.CSV_DELIMITER;
  const toRow = (cells: unknown[]) =>
    `${cells.map((cell) => toCell(cell, delimiter)).join(delimiter)}\n`;

  let keys = columns;
  let csv = '';
  let first = true;

  for (const record of Object.values(data)) {
    if (typeof record !== 'object') {
      throw new Error(
        `Invalid Record: expect an array or an object, got ${JSON.stringify(record)}`
      );
    }
    const cells = Array.isArray(record);
    if (first && cells && header && !keys) {
      throw new Error(
        'Undiscoverable Columns: header option requires column option or object records'
      );
    }
    if (!cells) {
      keys ??= Object.keys(record);
    }
    if (first && header && keys) {
      csv += toRow(keys);
    }
    first = false;

    if (cells) {
      csv += toRow(keys ? record.slice(0, keys.length) : record);
    } else {
      csv += toRow(keys!.map((key) => readColumn(record, key)));
    }
  }

  // The header of the given columns, also without a record
  return first && header && keys ? toRow(keys) : csv;
}

// The keys are read as csv-stringify read them, by the path grammar of lodash `get`. A key reading a nested value:
// one with a dot, or with a part in brackets
const PATH_KEY = /\.|\[(?:[^[\]]*|(["'])(?:(?!\1)[^\\]|\\.)*?\1)\]/;

// The parts of such a key: a name, a part in brackets, quoted or not, or the empty name between two dots
const PATH_PART =
  /[^.[\]]+|\[(?:([^"'][^[]*)|(["'])((?:(?!\2)[^\\]|\\.)*?)\2)\]|(?=(?:\.|\[\])(?:\.|\[\]|$))/g;

/**
 * Reads the value of a column off a record: the property named by the key, or without one, the nested value the key
 * leads to as a path (`author.name`, `tags[0]`).
 */
function readColumn(record: any, key: string): unknown {
  if (record === null) {
    return undefined;
  }
  if (!PATH_KEY.test(key) || key in record) {
    return record[key];
  }

  let value = record;
  if (key.startsWith('.')) {
    value = value[''];
  }
  for (const [part, expression, quote, quoted] of key.matchAll(PATH_PART)) {
    if (value === null || value === undefined) {
      return undefined;
    }
    value =
      value[
        quote ? quoted.replace(/\\(\\)?/g, '$1') : (expression?.trim() ?? part)
      ];
  }
  return value;
}

/** Writes a value as the text of its cell, quoted where the row would not read back without it. */
function toCell(field: unknown, delimiter: string): string {
  const value = toText(field);
  if (!value) {
    return '';
  }

  const hasQuote = value.includes('"');
  const quoted =
    hasQuote ||
    (delimiter.length > 0 && value.includes(delimiter)) ||
    value.includes('\n');
  const text = hasQuote ? value.replaceAll('"', '""') : value;
  return quoted ? `"${text}"` : text;
}

/** The text of a value, none for the empty cell of a null. */
function toText(value: unknown): string | undefined {
  switch (typeof value) {
    case 'string':
      return escapeFormula(value);
    case 'number':
    case 'bigint':
      return `${value}`;
    case 'boolean':
      // `false` written as `0`, rather than as the empty cell of a null
      return value ? '1' : '0';
    case 'undefined':
      return undefined;
    case 'object':
      if (value === null) {
        return undefined;
      }
      if (value instanceof Date) {
        return value.toISOString();
      }
      return escapeFormula(
        isArray(value) &&
          value.every(
            (item) => isString(item) || isNumber(item) || isBoolean(item)
          )
          ? value.join(exportConfig.CSV_JOIN_DELIMITER)
          : JSON.stringify(value)
      );
    default:
      throw new Error(
        `Invalid Casting Value: returned value must return a string, an object, null or undefined, got ${JSON.stringify(value)}`
      );
  }
}

// The first characters a spreadsheet reads as the start of a formula
const FORMULA_PREFIX = /^[=+\-@\t\r]/;

// A signed number, a phone number or a date written with digits and separators only, which no spreadsheet runs
const NUMERIC_TEXT = /^[+-]?[\d\s.,()/-]*\d[\d\s.,()/-]*$/;

/**
 * Prefixes with `'` a cell a spreadsheet would run as a formula (CSV injection), unless `export.csvEscapeFormulas` is
 * off or the text is only a signed number.
 *
 * @param {string} value - The text of the cell.
 * @return {string} The text, prefixed when it starts like a formula.
 */
export function escapeFormula(value: string): string {
  if (
    !exportConfig.CSV_ESCAPE_FORMULAS ||
    !FORMULA_PREFIX.test(value) ||
    NUMERIC_TEXT.test(value)
  ) {
    return value;
  }
  return `'${value}`;
}
