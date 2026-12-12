import { runAs } from '@appweaver/core';

type TestFn = (...args: unknown[]) => unknown;
type TestCall = (title: unknown, fn?: TestFn, timeout?: number) => unknown;
type TestGlobal = TestCall & {
  each?: (...table: unknown[]) => TestCall;
  only?: TestGlobal;
  skip?: TestGlobal;
};

/**
 * Runs every test of the calling file (`test` and `it`, with `.only`, `.skip` and `.each`) in the auth context of an
 * anonymous request (`runAs(null, ...)`), so the resource and file policies apply to the services the tests call,
 * which the application's own calls, outside of a request, skip. Called once at the top level of a test file; a test
 * sets its user with `runAs(user, fn)`, or tests the application's own calls with `runAsSystem(fn)`.
 *
 * @throws {Error} When the runner has no `test` or `it` global, i.e. Bun, whose tests then call `runAs(null, fn)`.
 */
export function runTestsAsAnonymous(): void {
  const globals = globalThis as unknown as Record<string, TestGlobal>;
  // Without them the tests would run as the application, the policies skipped, and pass for the wrong reason
  if (!globals.test && !globals.it) {
    throw new Error(
      'runTestsAsAnonymous needs the test and it globals of Jest or Vitest (with globals: true), which Bun gives ' +
        'to the test files alone: run each test in runAs(null, fn) instead.'
    );
  }
  for (const name of ['test', 'it']) {
    if (globals[name]) {
      globals[name] = anonymous(globals[name]);
    }
  }
}

/** A test function of the runner whose tests run in an anonymous request, its modifiers too. */
function anonymous(original: TestGlobal): TestGlobal {
  const wrap =
    (call: TestCall): TestCall =>
    (title, fn, timeout) =>
      call(title, fn && inRequest(fn), timeout);
  const wrapped: TestGlobal = Object.assign(wrap(original), original);
  if (original.each) {
    wrapped.each = (...table) => wrap(original.each!(...table));
  }
  for (const modifier of ['only', 'skip'] as const) {
    if (original[modifier]) {
      wrapped[modifier] = anonymous(original[modifier]);
    }
  }
  return wrapped;
}

/**
 * The test function run in an anonymous request, keeping its arity, by which the runner tells a `done` callback (and
 * `.each` the arguments of a row from it).
 */
function inRequest(fn: TestFn): TestFn {
  const wrapped = function (this: unknown, ...args: unknown[]) {
    return runAs(null, () => fn.apply(this, args));
  };
  return Object.defineProperty(wrapped, 'length', { value: fn.length });
}
