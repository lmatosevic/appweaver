import { inject } from '@appweaver/core';
import { createLogger, Scheduler } from '@appweaver/common';
import { archiveTransactions, buildDailyReport } from './daily-report';
import { daysBefore, toDate } from './dates';
import { storeReportFile } from './report-file';

const logger = createLogger('reports');

// Shortly after midnight UTC, once the day is over: yesterday's report, its
// CSV file in the file storage, then the transactions past their retention
inject(Scheduler).addJob({
  cronTime: '5 0 * * *',
  timeZone: 'UTC',
  onTick: async () => {
    const date = toDate(daysBefore(new Date(), 1));
    const report = await buildDailyReport(date);
    const file = await storeReportFile(report);
    logger.info(
      { date, transactions: report.transactions, net: report.net, file },
      'Daily report built'
    );

    const archived = await archiveTransactions();
    if (archived > 0) {
      logger.info(`Transactions archived: ${archived}`);
    }
  }
});
