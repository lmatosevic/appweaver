import {
  addDays,
  addMonths,
  addYears,
  parseIsoDate
} from '../../../resource/utils/date-util';

const local = (...args: [number, number, number, number?, number?, number?]) =>
  new Date(args[0], args[1], args[2], args[3] ?? 0, args[4] ?? 0, args[5] ?? 0);

describe('parseIsoDate', () => {
  test('reads a date without a time as the local midnight', () => {
    expect(parseIsoDate('2024-03-05')).toEqual(local(2024, 2, 5));
  });

  test('reads a date with an offset as that instant', () => {
    expect(parseIsoDate('2024-03-05T10:20:30.000Z').toISOString()).toBe(
      '2024-03-05T10:20:30.000Z'
    );
  });

  test('returns an invalid date for a string that is not a date', () => {
    expect(parseIsoDate('not a date').getTime()).toBeNaN();
  });
});

describe('addDays', () => {
  test('adds whole local days', () => {
    expect(addDays(local(2024, 1, 28), 2)).toEqual(local(2024, 2, 1));
    expect(addDays(local(2024, 0, 1), -7)).toEqual(local(2023, 11, 25));
  });

  test('returns a copy for zero days', () => {
    const date = local(2024, 0, 1);
    const result = addDays(date, 0);
    expect(result).toEqual(date);
    expect(result).not.toBe(date);
  });
});

describe('addMonths and addYears', () => {
  test('clamp the day to the last day of a shorter month', () => {
    expect(addMonths(local(2024, 0, 31), 1)).toEqual(local(2024, 1, 29));
    expect(addMonths(local(2023, 0, 31), 1)).toEqual(local(2023, 1, 28));
    expect(addYears(local(2024, 1, 29), 1)).toEqual(local(2025, 1, 28));
  });

  test('keep the day when the month has it', () => {
    expect(addMonths(local(2024, 0, 15), 13)).toEqual(local(2025, 1, 15));
    expect(addMonths(local(2024, 4, 15), 0)).toEqual(local(2024, 4, 15));
  });
});
