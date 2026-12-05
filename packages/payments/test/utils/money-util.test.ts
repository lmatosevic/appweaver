import { configOverrides } from '@appweaver/common';
import {
  currencyExponent,
  formatAmount,
  fromMinorUnits,
  normalizeCurrency,
  toMinorUnits,
  validateAmount
} from '../../utils/money-util';

describe('money-util', () => {
  afterEach(() => {
    delete configOverrides.PAYMENTS_CURRENCY;
    delete configOverrides.PAYMENTS_CURRENCIES;
  });

  describe('normalizeCurrency', () => {
    test('returns the code in upper case, the default one without a code', () => {
      expect(normalizeCurrency('eur')).toBe('EUR');
      expect(normalizeCurrency()).toBe('USD');
      configOverrides.PAYMENTS_CURRENCY = 'gbp';
      expect(normalizeCurrency()).toBe('GBP');
    });

    test('refuses a code that is no currency or not allowed', () => {
      expect(() => normalizeCurrency('euro')).toThrow(
        expect.objectContaining({
          code: 'PAYMENT_CURRENCY_UNSUPPORTED',
          details: { currency: 'EURO' }
        })
      );
      configOverrides.PAYMENTS_CURRENCIES = ['usd', 'EUR'];
      expect(normalizeCurrency('usd')).toBe('USD');
      expect(() => normalizeCurrency('GBP')).toThrow(
        expect.objectContaining({ code: 'PAYMENT_CURRENCY_UNSUPPORTED' })
      );
    });
  });

  describe('currencyExponent', () => {
    test('returns the decimals of a currency', () => {
      expect(currencyExponent('USD')).toBe(2);
      expect(currencyExponent('jpy')).toBe(0);
      expect(currencyExponent('KWD')).toBe(3);
      // Cached
      expect(currencyExponent('JPY')).toBe(0);
    });

    test('returns two decimals for a code that is no currency', () => {
      expect(currencyExponent('not a code')).toBe(2);
    });
  });

  describe('toMinorUnits', () => {
    test('converts an amount without the errors of floating point numbers', () => {
      expect(toMinorUnits(19.99, 'USD')).toBe(1999);
      expect(toMinorUnits('19.9', 'usd')).toBe(1990);
      expect(toMinorUnits(0.07, 'EUR')).toBe(7);
      expect(toMinorUnits(1.1, 'EUR')).toBe(110);
      expect(toMinorUnits('500', 'JPY')).toBe(500);
      expect(toMinorUnits('1.5', 'KWD')).toBe(1500);
      expect(toMinorUnits(' 12.50 ', 'USD')).toBe(1250);
      expect(toMinorUnits('12.500', 'USD')).toBe(1250);
      expect(toMinorUnits(-5, 'USD')).toBe(-500);
    });

    test('refuses what is no amount of the currency', () => {
      for (const amount of ['abc', '1,5', '1e3', '', '19.999']) {
        expect(() => toMinorUnits(amount, 'usd')).toThrow(
          expect.objectContaining({
            code: 'PAYMENT_AMOUNT_INVALID',
            details: expect.objectContaining({ currency: 'USD' })
          })
        );
      }
      expect(() => toMinorUnits(1.5, 'JPY')).toThrow(
        expect.objectContaining({ code: 'PAYMENT_AMOUNT_INVALID' })
      );
    });
  });

  describe('fromMinorUnits', () => {
    test('converts minor units to the amount of the currency', () => {
      expect(fromMinorUnits(1999, 'USD')).toBe(19.99);
      expect(fromMinorUnits(500, 'JPY')).toBe(500);
      expect(fromMinorUnits(1500, 'KWD')).toBe(1.5);
    });
  });

  describe('formatAmount', () => {
    test('formats an amount in a locale', () => {
      expect(formatAmount(1999, 'USD')).toBe('$19.99');
      expect(formatAmount(1999, 'eur', 'de')).toMatch(/^19,99\s€$/);
      expect(formatAmount(500, 'JPY')).toBe('¥500');
    });

    test('falls back to the number and the code', () => {
      expect(formatAmount(1999, 'not a code')).toBe('19.99 NOT A CODE');
    });
  });

  describe('validateAmount', () => {
    test('accepts a positive integer of minor units only', () => {
      expect(() => validateAmount(1)).not.toThrow();
      for (const amount of [0, -1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
        expect(() => validateAmount(amount, 'USD')).toThrow(
          expect.objectContaining({
            code: 'PAYMENT_AMOUNT_INVALID',
            details: { amount, currency: 'USD' }
          })
        );
      }
    });
  });
});
