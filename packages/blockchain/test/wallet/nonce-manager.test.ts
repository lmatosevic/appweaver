import { Memory } from '@appweaver/common';
import { define } from '@appweaver/core';
import { InMemory } from '@appweaver/core/drivers';
import { resetContext } from '@appweaver/testing';
import { BlockchainDriver } from '../../driver/blockchain-driver';
import { NonceManager } from '../../wallet/nonce-manager';

const ADDRESS = '0xAbCd000000000000000000000000000000000001';
const OTHER = '0xabcd000000000000000000000000000000000002';

/** A driver whose node counts the transactions the test tells it. */
function useDriver(counted = 0, network = 'mock') {
  const state = { counted };
  const driver = {
    network: { name: network },
    getNonce: jest.fn(async () => state.counted)
  } as unknown as BlockchainDriver & { getNonce: jest.Mock };
  return { driver, state };
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

describe('NonceManager', () => {
  let memory: InMemory;

  beforeEach(() => {
    resetContext();
    memory = new InMemory();
    define(memory, Memory);
  });

  afterAll(() => {
    resetContext();
  });

  describe('run', () => {
    test('sends with the nonce the node counts, and returns the result', async () => {
      const { driver } = useDriver(5);
      const send = jest.fn(async (nonce: number) => `hash-${nonce}`);

      await expect(new NonceManager().run(driver, ADDRESS, send)).resolves.toBe(
        'hash-5'
      );
      expect(driver.getNonce).toHaveBeenCalledWith(ADDRESS);
    });

    test('follows the last nonce sent while the node has not seen its transaction', async () => {
      const { driver, state } = useDriver(5);
      const nonces = new NonceManager();
      const send = async (nonce: number) => nonce;

      expect(await nonces.run(driver, ADDRESS, send)).toBe(5);
      expect(await nonces.run(driver, ADDRESS, send)).toBe(6);
      // The same address in another case, and from another instance sharing the Memory
      expect(
        await new NonceManager().run(driver, ADDRESS.toLowerCase(), send)
      ).toBe(7);

      state.counted = 7;
      expect(await nonces.run(driver, ADDRESS, send)).toBe(8);

      // The node counts transactions sent elsewhere
      state.counted = 12;
      expect(await nonces.run(driver, ADDRESS, send)).toBe(12);
    });

    test('counts the nonces of each address and each network apart', async () => {
      const { driver } = useDriver(3);
      const other = useDriver(0, 'sepolia').driver;
      const nonces = new NonceManager();
      const send = async (nonce: number) => nonce;

      expect(await nonces.run(driver, ADDRESS, send)).toBe(3);
      expect(await nonces.run(driver, OTHER, send)).toBe(3);
      expect(await nonces.run(other, ADDRESS, send)).toBe(0);
      expect(await nonces.run(driver, ADDRESS, send)).toBe(4);
    });

    test('sends the transactions of an address one after another', async () => {
      const { driver } = useDriver(0);
      const nonces = new NonceManager();
      const first = deferred();
      const log: string[] = [];

      const one = nonces.run(driver, ADDRESS, async (nonce) => {
        log.push(`start ${nonce}`);
        await first.promise;
        log.push(`end ${nonce}`);
        return nonce;
      });
      const two = nonces.run(driver, ADDRESS, async (nonce) => {
        log.push(`start ${nonce}`);
        return nonce;
      });
      const other = nonces.run(driver, OTHER, async (nonce) => {
        log.push(`other ${nonce}`);
        return nonce;
      });

      await other;
      expect(log).toEqual(['start 0', 'other 0']);
      first.resolve();
      expect(await Promise.all([one, two])).toEqual([0, 1]);
      expect(log).toEqual(['start 0', 'other 0', 'end 0', 'start 1']);
    });

    test('sends with a nonce the call sets, without counting it', async () => {
      const { driver } = useDriver(4);
      const nonces = new NonceManager();
      const send = async (nonce: number) => nonce;
      expect(await nonces.run(driver, ADDRESS, send)).toBe(4);
      driver.getNonce.mockClear();

      expect(await nonces.run(driver, ADDRESS, send, 2)).toBe(2);

      expect(driver.getNonce).not.toHaveBeenCalled();
      expect(await nonces.run(driver, ADDRESS, send)).toBe(5);
    });

    test('uses the nonce of a failed sending again, and goes on with the next ones', async () => {
      const { driver } = useDriver(9);
      const nonces = new NonceManager();
      const send = jest.fn(async (nonce: number) => nonce);

      const failed = nonces.run(driver, ADDRESS, async () => {
        throw new Error('rejected');
      });
      const next = nonces.run(driver, ADDRESS, send);

      await expect(failed).rejects.toThrow('rejected');
      expect(await next).toBe(9);
      expect(await nonces.run(driver, ADDRESS, send)).toBe(10);
    });

    test('fails when the nonce cannot be read, releasing the lock', async () => {
      const { driver } = useDriver(1);
      const nonces = new NonceManager();
      driver.getNonce.mockRejectedValueOnce(new Error('node down'));
      const send = jest.fn(async (nonce: number) => nonce);

      await expect(nonces.run(driver, ADDRESS, send)).rejects.toThrow(
        'node down'
      );

      expect(send).not.toHaveBeenCalled();
      expect(await nonces.run(driver, ADDRESS, send)).toBe(1);
    });

    test('locks the address across the instances while it sends', async () => {
      const { driver } = useDriver(0);
      const lock = jest.spyOn(memory, 'lock');
      const held = deferred();
      const sending = deferred();

      const one = new NonceManager().run(driver, ADDRESS, async (nonce) => {
        sending.resolve();
        await held.promise;
        return nonce;
      });
      await sending.promise;
      const two = new NonceManager().run(driver, ADDRESS, async (n) => n);
      const order: number[] = [];
      void one.then((nonce) => order.push(nonce));
      void two.then((nonce) => order.push(nonce));
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(order).toEqual([]);

      held.resolve();

      expect(await Promise.all([one, two])).toEqual([0, 1]);
      expect(order).toEqual([0, 1]);
      expect(lock).toHaveBeenCalledWith(
        `blockchain:nonce:mock:${ADDRESS.toLowerCase()}`,
        { expireMs: 60_000, retryCount: 300, retryDelay: 100 }
      );
    });

    test('ignores a lock that cannot be released', async () => {
      const { driver } = useDriver(2);
      jest.spyOn(memory, 'lock').mockResolvedValue({
        release: jest.fn().mockRejectedValue(new Error('expired'))
      });

      await expect(
        new NonceManager().run(driver, ADDRESS, async (nonce) => nonce)
      ).resolves.toBe(2);
    });

    test('works in the process without a Memory provider', async () => {
      resetContext();
      const { driver, state } = useDriver(0);
      const nonces = new NonceManager();
      const send = async (nonce: number) => {
        state.counted = nonce + 1;
        return nonce;
      };

      expect(
        await Promise.all([
          nonces.run(driver, ADDRESS, send),
          nonces.run(driver, ADDRESS, send),
          nonces.run(driver, ADDRESS, send, 7)
        ])
      ).toEqual([0, 1, 7]);
    });
  });
});
