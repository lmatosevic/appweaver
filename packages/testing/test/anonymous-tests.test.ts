import { currentAuthUser, isSystemCall, runAsSystem } from '@appweaver/core';
import { runTestsAsAnonymous } from '../anonymous-tests';

runTestsAsAnonymous();

describe('anonymous-tests', () => {
  describe('runTestsAsAnonymous', () => {
    test('runs a test in an anonymous request', () => {
      expect(isSystemCall()).toBe(false);
      expect(currentAuthUser()).toBeNull();
    });

    test('runs an async test in an anonymous request', async () => {
      await new Promise((resolve) => setImmediate(resolve));
      expect(isSystemCall()).toBe(false);
    });

    // eslint-disable-next-line jest/no-done-callback
    test('keeps the done callback of a test', (done) => {
      expect(isSystemCall()).toBe(false);
      done();
    });

    test.each([1, 2])('runs the tests of a table (%i)', (value) => {
      expect(value).toBeGreaterThan(0);
      expect(isSystemCall()).toBe(false);
    });

    it('runs it in an anonymous request too', () => {
      expect(isSystemCall()).toBe(false);
    });

    it.each([1])('runs the tests of a table of it (%i)', () => {
      expect(isSystemCall()).toBe(false);
    });

    test("runs the application's own call with runAsSystem", () => {
      expect(runAsSystem(() => isSystemCall())).toBe(true);
    });

    test('fails without the test globals instead of running the tests as the application', () => {
      const globals = globalThis as Record<string, unknown>;
      const { test: originalTest, it: originalIt } = globals;
      delete globals.test;
      delete globals.it;
      try {
        expect(() => runTestsAsAnonymous()).toThrow(
          'runTestsAsAnonymous needs the test and it globals'
        );
      } finally {
        globals.test = originalTest;
        globals.it = originalIt;
      }
    });
  });
});
