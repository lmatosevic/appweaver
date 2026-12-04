import { TUnsafe, Type } from 'typebox';

const DURATION_UNITS: Record<string, number> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000
};

const SIZE_UNITS: Record<string, number> = {
  '': 1,
  b: 1,
  k: 1024,
  m: 1024 ** 2,
  g: 1024 ** 3,
  t: 1024 ** 4
};

/** A duration string, a number and a unit (`200ms`, `30s`, `15m`, `12h`, `7d`, `2w`), or milliseconds without one. */
export const DURATION_PATTERN = '^\\s*\\d+(\\.\\d+)?\\s*(ms|s|m|h|d|w)?\\s*$';

/** A size string, a number and an optional unit, in powers of 1024: `512`, `64KB`, `5MB`, `1.5G`, `2TiB`. */
export const SIZE_PATTERN =
  '^\\s*\\d+(\\.\\d+)?\\s*([kKmMgGtT](i?[bB])?|[bB])?\\s*$';

const DURATION = new RegExp(DURATION_PATTERN);
const SIZE = new RegExp(SIZE_PATTERN);

/** The unit of a `Duration` or a `Size` config key, the keyword the config parser converts its values by. */
export type ConfigUnit = 'duration' | 'size';

export type UnitOptions = {
  /** The default, in milliseconds or bytes, or a string with a unit. */
  default?: number | string;
  /** The smallest value, in milliseconds or bytes. */
  minimum?: number;
  description?: string;
};

/**
 * Parses a duration into milliseconds: a number of milliseconds (`5000`, `'5000'`), or a number with a unit (`200ms`,
 * `30s`, `15m`, `12h`, `7d`, `2w`).
 *
 * @param {string | number} value - The duration.
 * @return {number | undefined} The milliseconds, rounded, or `undefined` for a value that is not a duration.
 */
export function parseDurationMs(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
  }
  if (typeof value !== 'string' || !DURATION.test(value)) {
    return undefined;
  }
  const [, amount, unit] = value.trim().match(/^([\d.]+)\s*(ms|s|m|h|d|w)?$/)!;
  return Math.round(Number(amount) * DURATION_UNITS[unit ?? 'ms']);
}

/**
 * Parses a duration into seconds, the unit of the time series and their buckets: `parseDurationMs` divided by 1000, a
 * number without a unit being milliseconds, as everywhere.
 *
 * @param {string | number} value - The duration, i.e. `1h`.
 * @return {number | undefined} The seconds, possibly a fraction, or `undefined` for a value that is not a duration.
 */
export function parseDurationSeconds(value: unknown): number | undefined {
  const ms = parseDurationMs(value);
  return ms === undefined ? undefined : ms / 1000;
}

/**
 * Parses a size into bytes: an integer of bytes, or a number with a unit in powers of 1024 (`64KB`, `5MB`, `1.5G`,
 * `2TiB`; `K`, `KB` and `KiB` alike).
 *
 * @param {string | number} value - The size.
 * @return {number | undefined} The bytes, rounded, or `undefined` for a value that is not a size.
 */
export function parseSize(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
  }
  if (typeof value !== 'string' || !SIZE.test(value)) {
    return undefined;
  }
  const [, amount, unit] = value.trim().match(/^([\d.]+)\s*([a-zA-Z]*)$/)!;
  const symbol = unit.toLowerCase().replace(/i?b$/, '') || (unit ? 'b' : '');
  return Math.round(Number(amount) * SIZE_UNITS[symbol]);
}

/**
 * Parses the value of a config key of a unit: a duration into milliseconds, a size into bytes.
 *
 * @param {ConfigUnit} unit - The unit of the key.
 * @param {unknown} value - The value.
 * @return {number | undefined} The milliseconds or bytes, `undefined` for a value of another kind.
 */
export function parseUnit(
  unit: ConfigUnit,
  value: unknown
): number | undefined {
  return unit === 'duration' ? parseDurationMs(value) : parseSize(value);
}

/**
 * A duration config key: an integer of milliseconds, or a string with a unit (`'200ms'`, `'15m'`, `'7d'`), read as
 * milliseconds.
 *
 * @example
 * defineConfig('reports', { TIMEOUT: Duration({ default: '30s', minimum: 1000 }) });
 * reportsConfig.TIMEOUT; // 30000
 *
 * @param {UnitOptions} [options={}] - The default, the minimum in milliseconds and the description.
 * @return The schema of the key, typed as a number of milliseconds.
 */
export function Duration(options: UnitOptions = {}): TUnsafe<number> {
  return unitSchema('duration', DURATION_PATTERN, options);
}

/**
 * A size config key: an integer of bytes, or a string with a unit in powers of 1024 (`'64KB'`, `'5MB'`), read as
 * bytes.
 *
 * @example
 * defineConfig('uploads', { MAX_SIZE: Size({ default: '5MB' }) });
 * uploadsConfig.MAX_SIZE; // 5242880
 *
 * @param {UnitOptions} [options={}] - The default, the minimum in bytes and the description.
 * @return The schema of the key, typed as a number of bytes.
 */
export function Size(options: UnitOptions = {}): TUnsafe<number> {
  return unitSchema('size', SIZE_PATTERN, options);
}

function unitSchema(
  unit: ConfigUnit,
  pattern: string,
  { minimum = 0, ...options }: UnitOptions
): TUnsafe<number> {
  return Type.Unsafe<number>({
    anyOf: [
      { type: 'integer', minimum },
      { type: 'string', pattern }
    ],
    unit,
    ...(minimum ? { unitMinimum: minimum } : {}),
    ...options
  });
}
