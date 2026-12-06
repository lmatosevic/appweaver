import type {
  BlockchainCapability,
  BlockchainDriver,
  TypedData,
  WalletSigner
} from '@appweaver/blockchain';
import { ContractFactory, runner } from './contract-util';

/** The options of {@link testBlockchainDriverContract}. */
export type BlockchainDriverContractOptions<
  T extends BlockchainDriver = BlockchainDriver
> = {
  /**
   * Creates a signer keeping its key outside of the driver, as a key management service does: it signs the digests
   * the driver hands it, for the address it tells. The accounts of such a signer are then tested.
   */
  signer?: (driver: T) => WalletSigner | Promise<WalletSigner>;
};

const CAPABILITIES: BlockchainCapability[] = [
  'contracts',
  'events',
  'tokens',
  'typed-data',
  'names',
  'sign-in'
];

const UNSUPPORTED = { code: 'BLOCKCHAIN_CAPABILITY_UNSUPPORTED' };

/** Verified without a call to a node, a smart contract wallet being asked through one. */
const OFFLINE = { contracts: false };

/**
 * Tests a `BlockchainDriver` against the behavior every driver shares, with the `describe` and `test` globals of
 * Jest, Vitest or Bun. It calls no node: the addresses, the keys, the signatures and the sign-in messages are tested,
 * and a capability the driver does not declare is tested to throw `BLOCKCHAIN_CAPABILITY_UNSUPPORTED`. What a node
 * answers (balances, transactions, contracts, events) is left to the test of the driver, against a mocked node.
 *
 * @param {string} name - The name of the driver, i.e. `EthereumDriver`.
 * @param {ContractFactory<BlockchainDriver>} create - Creates the driver of a network.
 * @param {BlockchainDriverContractOptions} [options] - The hook standing for a signer outside of the driver.
 */
export function testBlockchainDriverContract<T extends BlockchainDriver>(
  name: string,
  create: ContractFactory<T>,
  options: BlockchainDriverContractOptions<T> = {}
): void {
  const { describe, test, expect, beforeEach } = runner();

  /** The error a call throws, `undefined` when it throws none. */
  const thrown = (call: () => unknown): unknown => {
    try {
      call();
    } catch (error) {
      return error;
    }
    return undefined;
  };

  describe(`${name} implements the BlockchainDriver contract`, () => {
    let driver: T;

    const typedData = (contents: string): TypedData => ({
      domain: {
        name: 'Contract Test',
        version: '1',
        chainId: driver.network.chainId
      },
      types: {
        Mail: [
          { name: 'to', type: 'address' },
          { name: 'contents', type: 'string' }
        ]
      },
      primaryType: 'Mail',
      message: { to: driver.generateWallet().address, contents }
    });

    beforeEach(async () => {
      driver = await create();
    });

    test('keeps its network, with the ID of its chain', () => {
      expect(typeof driver.network.name).toBe('string');
      expect(typeof driver.network.driver).toBe('string');
      expect(Number.isInteger(driver.network.chainId)).toBe(true);
      expect(typeof driver.namespace).toBe('string');
    });

    test('declares only the known capabilities', () => {
      for (const capability of driver.capabilities) {
        expect(CAPABILITIES.includes(capability)).toBe(true);
      }
      for (const capability of CAPABILITIES) {
        expect(driver.supports(capability)).toBe(
          driver.capabilities.includes(capability)
        );
      }
    });

    test('tells an address from another value', () => {
      const { address } = driver.generateWallet();

      expect(driver.isAddress(address)).toBe(true);
      expect(driver.isAddress('')).toBe(false);
      expect(driver.isAddress('not an address')).toBe(false);
    });

    test('normalizes an address into one form', () => {
      const { address } = driver.generateWallet();
      const normalized = driver.normalizeAddress(address);

      expect(driver.isAddress(normalized)).toBe(true);
      expect(driver.normalizeAddress(normalized)).toBe(normalized);
      expect(driver.normalizeAddress(address.toLowerCase())).toBe(normalized);
    });

    test('rejects a value that is not an address', () => {
      expect(
        thrown(() => driver.normalizeAddress('not an address'))
      ).toMatchObject({ code: 'BLOCKCHAIN_ADDRESS_INVALID' });
    });

    test('generates a new key every time', () => {
      const first = driver.generateWallet();
      const second = driver.generateWallet();

      expect(first.address === second.address).toBe(false);
      expect(first.privateKey === second.privateKey).toBe(false);
      expect(first.mnemonic === second.mnemonic).toBe(false);
    });

    test('creates the account of a generated key from its private key and its mnemonic', async () => {
      const wallet = driver.generateWallet();
      const address = driver.normalizeAddress(wallet.address);

      const fromKey = await driver.createAccount({
        privateKey: wallet.privateKey
      });
      const fromMnemonic = await driver.createAccount({
        mnemonic: wallet.mnemonic
      });
      const second = await driver.createAccount({
        mnemonic: wallet.mnemonic,
        accountIndex: 1
      });

      expect(driver.normalizeAddress(fromKey.address)).toBe(address);
      expect(driver.normalizeAddress(fromMnemonic.address)).toBe(address);
      expect(driver.normalizeAddress(second.address) === address).toBe(false);
    });

    test('verifies the signature of a message for the address signing it', async () => {
      const wallet = driver.generateWallet();
      const account = await driver.createAccount({
        privateKey: wallet.privateKey
      });

      const signature = await driver.signMessage(account, 'Hello, chain');

      expect(
        await driver.verifyMessage(
          { address: account.address, message: 'Hello, chain', signature },
          OFFLINE
        )
      ).toBe('key');
    });

    test('signs the bytes of a message', async () => {
      const wallet = driver.generateWallet();
      const account = await driver.createAccount({
        privateKey: wallet.privateKey
      });
      const message = new Uint8Array([1, 2, 3, 250]);

      const signature = await driver.signMessage(account, message);

      expect(
        await driver.verifyMessage(
          { address: account.address, message, signature },
          OFFLINE
        )
      ).toBe('key');
    });

    test('refuses a signature for another address or another message', async () => {
      const wallet = driver.generateWallet();
      const account = await driver.createAccount({
        privateKey: wallet.privateKey
      });
      const signature = await driver.signMessage(account, 'Hello, chain');

      expect(
        await driver.verifyMessage(
          {
            address: driver.generateWallet().address,
            message: 'Hello, chain',
            signature
          },
          OFFLINE
        )
      ).toBeNull();
      expect(
        await driver.verifyMessage(
          { address: account.address, message: 'Hello, chains', signature },
          OFFLINE
        )
      ).toBeNull();
      expect(
        await driver.verifyMessage(
          { address: 'not an address', message: 'Hello, chain', signature },
          OFFLINE
        )
      ).toBeNull();
    });

    if (options.signer) {
      test('signs with a signer keeping its key outside of the driver', async () => {
        const signer = await options.signer!(driver);
        const account = await driver.createAccount({ signer });

        const signature = await driver.signMessage(account, 'Hello, signer');

        expect(driver.normalizeAddress(account.address)).toBe(
          driver.normalizeAddress(signer.address)
        );
        expect(
          await driver.verifyMessage(
            { address: account.address, message: 'Hello, signer', signature },
            OFFLINE
          )
        ).toBe('key');
      });
    }

    test('writes and parses a sign-in message, or supports none', async () => {
      const wallet = driver.generateWallet();
      const fields = {
        address: wallet.address,
        chainId: driver.network.chainId ?? 1,
        domain: 'app.example.com',
        nonce: 'a1B2c3D4e5F6g7H8',
        uri: 'https://app.example.com/login',
        version: '1',
        statement: 'Sign in to the contract test.',
        issuedAt: new Date('2026-01-01T10:00:00.000Z'),
        expirationTime: new Date('2026-01-01T10:05:00.000Z')
      };
      if (!driver.supports('sign-in')) {
        expect(thrown(() => driver.createSignInMessage(fields))).toMatchObject(
          UNSUPPORTED
        );
        expect(thrown(() => driver.parseSignInMessage('any'))).toMatchObject(
          UNSUPPORTED
        );
        return;
      }

      const message = driver.createSignInMessage(fields);
      const parsed = driver.parseSignInMessage(message);

      expect(parsed).toMatchObject({
        chainId: fields.chainId,
        domain: fields.domain,
        nonce: fields.nonce,
        uri: fields.uri,
        version: fields.version,
        statement: fields.statement
      });
      expect(driver.normalizeAddress(parsed.address)).toBe(
        driver.normalizeAddress(wallet.address)
      );
      expect(parsed.issuedAt?.getTime()).toBe(fields.issuedAt.getTime());
      expect(parsed.expirationTime?.getTime()).toBe(
        fields.expirationTime.getTime()
      );
      expect(driver.createSignInMessage(parsed)).toBe(message);

      const account = await driver.createAccount({
        privateKey: wallet.privateKey
      });
      const signature = await driver.signMessage(account, message);
      expect(
        await driver.verifyMessage(
          { address: parsed.address, message, signature },
          OFFLINE
        )
      ).toBe('key');
    });

    test('rejects a text that is not a sign-in message', () => {
      if (!driver.supports('sign-in')) {
        return;
      }
      const message = driver.createSignInMessage({
        address: driver.generateWallet().address,
        chainId: driver.network.chainId ?? 1,
        domain: 'app.example.com',
        nonce: 'a1B2c3D4e5F6g7H8',
        uri: 'https://app.example.com',
        version: '1'
      });
      const invalid = { code: 'BLOCKCHAIN_SIGNATURE_INVALID' };

      expect(thrown(() => driver.parseSignInMessage('Sign in'))).toMatchObject(
        invalid
      );
      // A field cannot be appended to a message, nor hidden before it
      expect(
        thrown(() => driver.parseSignInMessage(`${message}\nNonce: 12345678`))
      ).toMatchObject(invalid);
      expect(
        thrown(() => driver.parseSignInMessage(`Welcome\n${message}`))
      ).toMatchObject(invalid);
      expect(
        thrown(() =>
          driver.parseSignInMessage(message.replace(/Nonce: .*/, 'Nonce: -'))
        )
      ).toMatchObject(invalid);
    });

    test('signs and verifies a structured message, or supports none', async () => {
      const wallet = driver.generateWallet();
      const account = await driver.createAccount({
        privateKey: wallet.privateKey
      });
      const data = typedData('Hello');
      if (!driver.supports('typed-data')) {
        await expect(driver.signTypedData(account, data)).rejects.toMatchObject(
          UNSUPPORTED
        );
        await expect(
          driver.verifyTypedData({
            address: account.address,
            typedData: data,
            signature: '0x00'
          })
        ).rejects.toMatchObject(UNSUPPORTED);
        return;
      }

      const signature = await driver.signTypedData(account, data);

      expect(
        await driver.verifyTypedData(
          { address: account.address, typedData: data, signature },
          OFFLINE
        )
      ).toBe('key');
      expect(
        await driver.verifyTypedData(
          {
            address: driver.generateWallet().address,
            typedData: data,
            signature
          },
          OFFLINE
        )
      ).toBeNull();
      expect(
        await driver.verifyTypedData(
          {
            address: account.address,
            typedData: {
              ...data,
              message: { ...data.message, contents: 'Bye' }
            },
            signature
          },
          OFFLINE
        )
      ).toBeNull();
    });

    test('throws for the calls of a capability it does not declare', async () => {
      const wallet = driver.generateWallet();
      const account = await driver.createAccount({
        privateKey: wallet.privateKey
      });
      const call = {
        address: wallet.address,
        abi: [],
        function: 'balanceOf',
        args: [wallet.address]
      };

      if (!driver.supports('contracts')) {
        await expect(driver.readContract(call)).rejects.toMatchObject(
          UNSUPPORTED
        );
        await expect(driver.simulateContract(call)).rejects.toMatchObject(
          UNSUPPORTED
        );
        await expect(driver.writeContract(account, call)).rejects.toMatchObject(
          UNSUPPORTED
        );
        await expect(
          driver.estimateContractFee(account.address, call)
        ).rejects.toMatchObject(UNSUPPORTED);
      }
      if (!driver.supports('events')) {
        await expect(
          driver.getEvents({ address: wallet.address, abi: [] })
        ).rejects.toMatchObject(UNSUPPORTED);
      }
      if (!driver.supports('tokens')) {
        await expect(driver.getToken(wallet.address)).rejects.toMatchObject(
          UNSUPPORTED
        );
      }
      if (!driver.supports('names')) {
        await expect(driver.resolveName('name.test')).rejects.toMatchObject(
          UNSUPPORTED
        );
        await expect(
          driver.lookupAddress(wallet.address)
        ).rejects.toMatchObject(UNSUPPORTED);
      }
    });

    test('has no ABI of an unknown name', () => {
      expect(driver.builtinAbi('no-such-standard')).toBeUndefined();
    });
  });
}
