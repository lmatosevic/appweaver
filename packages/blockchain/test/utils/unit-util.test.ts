import { formatUnits, parseUnits, toJsonValue } from '../../utils/unit-util';

describe('parseUnits', () => {
  test('converts whole units to base units', () => {
    expect(parseUnits('1', 18)).toBe(10n ** 18n);
    expect(parseUnits('0.5', 18)).toBe(5n * 10n ** 17n);
    expect(parseUnits(' 25.000001 ', 6)).toBe(25000001n);
    expect(parseUnits('7', 0)).toBe(7n);
  });

  test('ignores the trailing zeros of the fraction', () => {
    expect(parseUnits('1.500000000', 2)).toBe(150n);
  });

  test('takes a number, never in the exponent form', () => {
    expect(parseUnits(0.25, 6)).toBe(250000n);
    expect(parseUnits(0.0000001, 18)).toBe(10n ** 11n);
    expect(parseUnits(1e21, 0)).toBe(10n ** 21n);
  });

  test('rejects an amount with more decimals than the unit', () => {
    expect(() => parseUnits('0.0000001', 6)).toThrow(
      expect.objectContaining({
        code: 'BLOCKCHAIN_AMOUNT_INVALID',
        message: 'The amount 0.0000001 has more than 6 decimals',
        details: { amount: '0.0000001' }
      })
    );
  });

  test.each(['', '-1', '1e3', 'abc', '1.', '.5', '1,5'])(
    'rejects the value %p',
    (value) => {
      expect(() => parseUnits(value, 18)).toThrow(
        expect.objectContaining({
          code: 'BLOCKCHAIN_AMOUNT_INVALID',
          message: expect.stringContaining('expected a positive decimal number')
        })
      );
    }
  );

  test.each([Number.NaN, Number.POSITIVE_INFINITY, -2])(
    'rejects the number %p',
    (value) => {
      expect(() => parseUnits(value, 18)).toThrow(
        expect.objectContaining({ code: 'BLOCKCHAIN_AMOUNT_INVALID' })
      );
    }
  );
});

describe('formatUnits', () => {
  test('converts base units to whole units', () => {
    expect(formatUnits(10n ** 18n, 18)).toBe('1');
    expect(formatUnits(1500000n, 6)).toBe('1.5');
    expect(formatUnits(1n, 18)).toBe('0.000000000000000001');
    expect(formatUnits(0n, 18)).toBe('0');
    expect(formatUnits(42n, 0)).toBe('42');
  });

  test('keeps the sign of a negative value', () => {
    expect(formatUnits(-2500n, 3)).toBe('-2.5');
  });

  test('reverses parseUnits', () => {
    expect(formatUnits(parseUnits('123.456', 9), 9)).toBe('123.456');
  });
});

describe('toJsonValue', () => {
  test('writes the integers as strings and the bytes as hex', () => {
    const date = new Date('2026-01-01T00:00:00Z');

    expect(
      toJsonValue({
        value: 10n ** 20n,
        data: new Uint8Array([1, 255]),
        list: [1n, { nested: 2n }],
        date,
        text: 'a',
        none: null,
        missing: undefined,
        flag: true
      })
    ).toEqual({
      value: '100000000000000000000',
      data: '0x01ff',
      list: ['1', { nested: '2' }],
      date,
      text: 'a',
      none: null,
      missing: undefined,
      flag: true
    });
  });
});
