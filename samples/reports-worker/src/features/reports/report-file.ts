import { Readable } from 'node:stream';
import { ApplicationError, Storage } from '@appweaver/common';
import { inject } from '@appweaver/core';
import { DailyReport } from '@/types';
import { Summary } from './summary';

/** The name the report of a day is stored by, i.e. `reports/2026/2026-10-26.csv`. */
export function reportFileName(date: string): string {
  return `reports/${date.slice(0, 4)}/${date}.csv`;
}

/** The report of a day as a CSV file: a row of every category and the total one, the net amounts in cents. */
export function formatReportCsv(
  report: Pick<DailyReport, 'date' | 'net' | 'categories'>
): string {
  const rows = [
    ['date', 'category', 'net'],
    ...Object.entries(report.categories as Summary['categories']).map(
      ([category, net]) => [report.date, category, String(net)]
    ),
    [report.date, 'Total', String(report.net)]
  ];
  return rows.map((row) => row.map(csvCell).join(',')).join('\n') + '\n';
}

/**
 * Stores the report of a day as a CSV file in the file storage, replacing the one stored before. The storage is a
 * bucket (`@appweaver/s3`), so the file is not kept on the disk of the worker that built it.
 *
 * @param {DailyReport} report - The report.
 * @return {Promise<string>} The name of the stored file.
 * @throws {ApplicationError} `REPORT_FILE_NOT_STORED` if the storage did not take the file.
 */
export async function storeReportFile(report: DailyReport): Promise<string> {
  const name = await inject(Storage).store(
    reportFileName(report.date),
    Readable.from([formatReportCsv(report)]),
    { contentType: 'text/csv' }
  );
  if (!name) {
    throw new ApplicationError(
      'REPORT_FILE_NOT_STORED',
      `The report of ${report.date} could not be stored`,
      { date: report.date }
    );
  }
  return name;
}

/** Quotes a cell holding a comma, a quote or a line break. */
function csvCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}
