import { BlockchainError, ErrorCode } from '@appweaver/common';

const DECIMAL = /^(\d+)(?:\.(\d+))?$/;

/**
 * Parses an amount in the whole units of a currency into its base units, i.e. `1.5` ether into wei. The amounts of
 * a chain are integers of base units, never floating point numbers.
 *
 * @example
 * parseUnits('1.5', 18); // 1500000000000000000n
 *
 * @param {string | number} value - The amount in whole units, a decimal string to keep its precision.
 * @param {number} decimals - The decimals of the currency, i.e. `18` of ether, `6` of USDC.
 * @return {bigint} The amount in base units.
 * @throws {BlockchainError} `BLOCKCHAIN_AMOUNT_INVALID` for a value that is not a positive decimal, or has more
 * decimals than the currency.
 */
export function parseUnits(value: string | number, decimals: number): bigint {
  const text = typeof value === 'number' ? decimalString(value) : value.trim();
  const match = DECIMAL.exec(text);
  const fraction = match?.[2]?.replace(/0+$/, '') ?? '';
  if (!match || fraction.length > decimals) {
    throw new BlockchainError(
      ErrorCode.BlockchainAmountInvalid,
      match
        ? `The amount ${text} has more than ${decimals} decimals`
        : `Invalid amount '${text}', expected a positive decimal number`,
      { amount: text }
    );
  }
  return BigInt(match[1] + fraction.padEnd(decimals, '0'));
}

/**
 * Formats an amount of base units in the whole units of its currency, i.e. wei as ether, without trailing zeros.
 *
 * @example
 * formatUnits(1500000000000000000n, 18); // '1.5'
 *
 * @param {bigint} value - The amount in base units.
 * @param {number} decimals - The decimals of the currency.
 * @return {string} The amount in whole units, as a decimal string.
 */
export function formatUnits(value: bigint, decimals: number): string {
  const negative = value < 0n;
  const digits = (negative ? -value : value)
    .toString()
    .padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

/**
 * Turns the values JSON cannot hold into ones it can, in a value of any depth: a `bigint` into its decimal string, a
 * byte array into a `0x` hex string. For the arguments of an event or the result of a contract call stored or sent
 * as JSON.
 *
 * @param {unknown} value - The value, i.e. the arguments of an event.
 * @return {unknown} The value as JSON.
 */
export function toJsonValue(value: unknown): unknown {
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (value instanceof Uint8Array) {
    return `0x${Buffer.from(value).toString('hex')}`;
  }
  if (Array.isArray(value)) {
    return value.map(toJsonValue);
  }
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, toJsonValue(entry)])
    );
  }
  return value;
}

/** A number as a decimal string, without the exponent of the small and large ones. */
function decimalString(value: number): string {
  return Number.isFinite(value)
    ? value.toLocaleString('en-US', {
        useGrouping: false,
        maximumFractionDigits: 20
      })
    : String(value);
}
