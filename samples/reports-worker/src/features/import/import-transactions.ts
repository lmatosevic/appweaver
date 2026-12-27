import db from '@db/client';
import {
  archivedReports,
  buildDailyReport
} from '@/features/reports/daily-report';
import { toDate } from '@/features/reports/dates';
import { TransactionRow } from './csv';

/** The outcome of an import. */
export type ImportResult = {
  imported: number;
  /** The rows whose reference was imported before. */
  skipped: number;
  /** The rows of an archived day, whose report can no longer count them. */
  archived: number;
  /** The dates whose report was built again. */
  rebuilt: string[];
};

/**
 * Imports the transactions not imported before, by their reference, and builds again the reports of the past days
 * they belong to, so a late transaction is counted. The rows of an archived day are left out: its transactions are
 * deleted, so they may be imported before, and a report built from them alone would lose the totals of the others.
 *
 * @param {TransactionRow[]} rows - The transactions.
 * @param {Date} [now] - The current moment.
 * @return {Promise<ImportResult>} The outcome.
 */
export async function importTransactions(
  rows: TransactionRow[],
  now: Date = new Date()
): Promise<ImportResult> {
  const existing = await db.transaction.findMany({
    where: { reference: { in: rows.map((row) => row.reference) } },
    select: { reference: true }
  });
  const known = new Set(existing.map((row) => row.reference));
  // The first row of a reference repeated in the file wins
  const unknown = rows.filter(
    (row) => !known.has(row.reference) && !!known.add(row.reference)
  );
  const closed = new Set(
    (
      await archivedReports([
        ...new Set(unknown.map((row) => toDate(row.occurredAt)))
      ])
    ).map((report) => report.date)
  );
  const added = unknown.filter((row) => !closed.has(toDate(row.occurredAt)));

  await db.transaction.createMany({ data: added });

  const today = toDate(now);
  const rebuilt = [...new Set(added.map((row) => toDate(row.occurredAt)))]
    .filter((date) => date < today)
    .sort();
  for (const date of rebuilt) {
    await buildDailyReport(date);
  }

  return {
    imported: added.length,
    skipped: rows.length - unknown.length,
    archived: unknown.length - added.length,
    rebuilt
  };
}
