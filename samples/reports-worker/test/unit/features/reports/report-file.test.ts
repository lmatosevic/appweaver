import {
  formatReportCsv,
  reportFileName
} from '@/features/reports/report-file';

describe('report-file', () => {
  describe('reportFileName', () => {
    test('names the file by the date, in the directory of its year', () => {
      expect(reportFileName('2026-10-26')).toBe('reports/2026/2026-10-26.csv');
    });
  });

  describe('formatReportCsv', () => {
    test('writes a row of every category and the total one', () => {
      expect(
        formatReportCsv({
          date: '2026-10-26',
          net: 296_500,
          categories: { Groceries: -3_500, Rent: -120_000, Salary: 420_000 }
        })
      ).toBe(
        'date,category,net\n' +
          '2026-10-26,Groceries,-3500\n' +
          '2026-10-26,Rent,-120000\n' +
          '2026-10-26,Salary,420000\n' +
          '2026-10-26,Total,296500\n'
      );
    });

    test('quotes a category holding a comma or a quote', () => {
      expect(
        formatReportCsv({
          date: '2026-10-26',
          net: -900,
          categories: { 'Food, "out"': -900 }
        })
      ).toContain('2026-10-26,"Food, ""out""",-900\n');
    });

    test('writes the total alone for a day without transactions', () => {
      expect(
        formatReportCsv({ date: '2026-10-26', net: 0, categories: {} })
      ).toBe('date,category,net\n2026-10-26,Total,0\n');
    });
  });
});
