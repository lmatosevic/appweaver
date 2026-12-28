// fkill is ESM only, and the tests never kill a process
jest.mock('fkill', () => ({ __esModule: true, default: jest.fn() }));

import {
  assertTestDatabase,
  isTestDatabase
} from '../../testing/test-database';

describe('test-database', () => {
  describe('isTestDatabase', () => {
    test.each([
      'file:./temp/app.db',
      'postgresql://app:pw@localhost:5432/my-app-test',
      'postgresql://app:pw@localhost/app?schema=e2e',
      'mysql://app:pw@db/test_app',
      'sqlserver://localhost:1433;database=hr-test;user=sa;password=pw'
    ])('accepts %s', (url) => {
      expect(isTestDatabase(url, './temp')).toBe(true);
    });

    test.each([
      'file:./data/app.db',
      'file:./data/test.db',
      'postgresql://test:test@test.example.com:5432/my-app',
      'mysql://app:pw@db/latest',
      'mysql://app:pw@db/contests',
      'sqlserver://localhost:1433;user=sa;password=test',
      'postgresql://[test/test'
    ])('refuses %s', (url) => {
      expect(isTestDatabase(url, './temp')).toBe(false);
    });
  });

  describe('assertTestDatabase', () => {
    let exit: jest.SpyInstance;
    let error: jest.SpyInstance;

    beforeEach(() => {
      exit = jest
        .spyOn(process, 'exit')
        .mockImplementation((() => {}) as never);
      error = jest.spyOn(console, 'error').mockImplementation();
    });

    afterEach(() => jest.restoreAllMocks());

    test('passes when every configured database is a test one', () => {
      assertTestDatabase(['postgresql://localhost/app-test', ''], './temp');

      expect(exit).not.toHaveBeenCalled();
    });

    test('exits naming the database, never its credentials', () => {
      assertTestDatabase(
        ['postgresql://localhost/app-test', 'postgresql://u:secret@db/app'],
        './temp'
      );
      assertTestDatabase(['postgresql://u:secret@[db/app'], './temp');

      expect(exit).toHaveBeenCalledTimes(2);
      expect(exit).toHaveBeenCalledWith(1);
      const output = error.mock.calls.flat().join('\n');
      expect(output).toContain('db:5432/app');
      expect(output).not.toContain('secret');
    });
  });
});
