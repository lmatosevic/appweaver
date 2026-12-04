import { AsyncLocalStorage } from 'node:async_hooks';
import { currentAuthUser, runAs } from '../../context/auth-context';
import { runInRootContext } from '../../context/root-context';

describe('root-context', () => {
  describe('runInRootContext', () => {
    test('runs a function outside of every store of the call', async () => {
      const marker = new AsyncLocalStorage<string>();

      const seen = await marker.run('call', () =>
        runAs({ id: 1 } as never, () =>
          runInRootContext(async () => {
            await Promise.resolve();
            return [currentAuthUser(), marker.getStore()];
          })
        )
      );

      expect(seen).toEqual([undefined, undefined]);
    });

    test('returns the value of the function', () => {
      expect(runInRootContext(() => 42)).toBe(42);
    });
  });
});
