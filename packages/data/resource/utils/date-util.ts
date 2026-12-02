/** A date-only ISO string, which reads as the local midnight instead of the UTC one of the `Date` constructor. */
const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Parses an ISO 8601 date string. A date without a time is the local midnight of that day, a date and time without an
 * offset is local, and one with an offset is that exact instant.
 *
 * @param {string} value - The ISO date string.
 * @return {Date} The parsed date, invalid when the string is not a date.
 */
export function parseIsoDate(value: string): Date {
  const dateOnly = DATE_ONLY_PATTERN.exec(value);
  if (dateOnly) {
    const [, year, month, day] = dateOnly;
    return new Date(Number(year), Number(month) - 1, Number(day));
  }
  return new Date(value);
}

/** Adds whole local days, keeping the time of day across daylight saving time changes. */
export function addDays(date: Date, amount: number): Date {
  const result = new Date(date.getTime());
  if (amount) {
    result.setDate(result.getDate() + amount);
  }
  return result;
}

/** Adds whole local months, clamping the day to the last day of a shorter month (January 31 plus one is February 28). */
export function addMonths(date: Date, amount: number): Date {
  const result = new Date(date.getTime());
  if (!amount) {
    return result;
  }
  const dayOfMonth = result.getDate();
  const endOfDesiredMonth = new Date(date.getTime());
  endOfDesiredMonth.setMonth(result.getMonth() + amount + 1, 0);
  if (dayOfMonth >= endOfDesiredMonth.getDate()) {
    return endOfDesiredMonth;
  }
  result.setFullYear(
    endOfDesiredMonth.getFullYear(),
    endOfDesiredMonth.getMonth(),
    dayOfMonth
  );
  return result;
}

export function addYears(date: Date, amount: number): Date {
  return addMonths(date, amount * 12);
}
