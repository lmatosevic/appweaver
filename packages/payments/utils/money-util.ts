import { ErrorCode, PaymentError } from '@appweaver/common';
import { paymentsConfig } from '../config';

const exponents = new Map<string, number>();

/**
 * Normalizes a currency code to upper case and checks it is an ISO 4217 code among the allowed currencies.
 *
 * @param {string} [currency] - The currency code, the `payments.currency` config when left out.
 * @return {string} The code in upper case.
 * @throws {PaymentError} `PAYMENT_CURRENCY_UNSUPPORTED` for an unknown code, or one not in `payments.currencies`.
 */
export function normalizeCurrency(currency?: string): string {
  const code = (currency ?? paymentsConfig.CURRENCY).toUpperCase();
  const allowed = paymentsConfig.CURRENCIES.map((entry) => entry.toUpperCase());
  if (
    !/^[A-Z]{3}$/.test(code) ||
    (allowed.length > 0 && !allowed.includes(code))
  ) {
    throw new PaymentError(
      ErrorCode.PaymentCurrencyUnsupported,
      `The currency '${code}' is not supported`,
      { currency: code }
    );
  }
  return code;
}

/**
 * Returns the number of decimals of a currency: `2` for most, `0` for the yen, `3` for the Kuwaiti dinar.
 *
 * @param {string} currency - The ISO 4217 code of the currency.
 * @return {number} The number of decimals of its amounts.
 */
export function currencyExponent(currency: string): number {
  const code = currency.toUpperCase();
  let exponent = exponents.get(code);
  if (exponent === undefined) {
    try {
      exponent =
        new Intl.NumberFormat('en', {
          style: 'currency',
          currency: code
        }).resolvedOptions().maximumFractionDigits ?? 2;
    } catch {
      exponent = 2;
    }
    exponents.set(code, exponent);
  }
  return exponent;
}

/**
 * Converts an amount to the minor units of its currency, the integer the payments are stored and charged in.
 *
 * @example
 * toMinorUnits(19.99, 'USD'); // 1999
 * toMinorUnits('500', 'JPY'); // 500
 *
 * @param {number | string} amount - The amount in the currency, i.e. `19.99`.
 * @param {string} currency - The ISO 4217 code of the currency.
 * @return {number} The amount in minor units.
 * @throws {PaymentError} `PAYMENT_AMOUNT_INVALID` for an amount that is not a number, or with more decimals than the
 * currency has.
 */
export function toMinorUnits(
  amount: number | string,
  currency: string
): number {
  const exponent = currencyExponent(currency);
  const text = String(amount).trim();
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match || (match[3] ?? '').replace(/0+$/, '').length > exponent) {
    throw new PaymentError(
      ErrorCode.PaymentAmountInvalid,
      `The amount '${text}' is not an amount of ${currency.toUpperCase()}`,
      { amount: Number(amount), currency: currency.toUpperCase() }
    );
  }
  const [, sign, whole, fraction = ''] = match;
  const minor = Number(
    whole + fraction.padEnd(exponent, '0').slice(0, exponent)
  );
  return sign ? -minor : minor;
}

/**
 * Converts an amount in minor units to the amount in its currency.
 *
 * @example
 * fromMinorUnits(1999, 'USD'); // 19.99
 *
 * @param {number} amount - The amount in minor units.
 * @param {string} currency - The ISO 4217 code of the currency.
 * @return {number} The amount in the currency.
 */
export function fromMinorUnits(amount: number, currency: string): number {
  return amount / 10 ** currencyExponent(currency);
}

/**
 * Formats an amount in minor units for a reader, i.e. in an email.
 *
 * @example
 * formatAmount(1999, 'USD'); // '$19.99'
 * formatAmount(1999, 'EUR', 'de'); // '19,99 €'
 *
 * @param {number} amount - The amount in minor units.
 * @param {string} currency - The ISO 4217 code of the currency.
 * @param {string} [locale='en'] - The locale of the format.
 * @return {string} The formatted amount with its currency.
 */
export function formatAmount(
  amount: number,
  currency: string,
  locale: string = 'en'
): string {
  const value = fromMinorUnits(amount, currency);
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: currency.toUpperCase()
    }).format(value);
  } catch {
    return `${value.toFixed(currencyExponent(currency))} ${currency.toUpperCase()}`;
  }
}

/**
 * Checks the amount of a payment: a positive safe integer of minor units.
 *
 * @param {number} amount - The amount in minor units.
 * @param {string} [currency] - The currency, named by the error.
 * @throws {PaymentError} `PAYMENT_AMOUNT_INVALID` otherwise.
 */
export function validateAmount(amount: number, currency?: string): void {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new PaymentError(
      ErrorCode.PaymentAmountInvalid,
      `The amount of a payment is a positive integer of minor units, not '${amount}'`,
      { amount, currency }
    );
  }
}
