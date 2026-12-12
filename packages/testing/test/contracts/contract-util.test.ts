import { runner } from '../../contracts/contract-util';

const bunTest = { describe: jest.fn() };
jest.mock('bun:test', () => bunTest, { virtual: true });

describe('contract-util', () => {
  describe('runner', () => {
    const globals = globalThis as Record<string, unknown>;
    let describeGlobal: unknown;

    beforeEach(() => {
      describeGlobal = globals.describe;
    });

    afterEach(() => {
      globals.describe = describeGlobal;
      delete globals.Bun;
    });

    test('returns the globals of Jest and Vitest', () => {
      expect(runner().describe).toBe(describeGlobal);
    });

    test('reads the module of Bun, which gives its globals to the test files alone', () => {
      delete globals.describe;
      globals.Bun = {};

      expect(runner()).toBe(bunTest);
    });

    test('fails without the globals of a runner', () => {
      delete globals.describe;

      expect(() => runner()).toThrow(
        'The contract suites need the describe, test and expect globals'
      );
    });
  });
});
