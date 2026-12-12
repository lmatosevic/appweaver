import {
  BlockchainDriver,
  BlockchainDriverClass
} from '../../driver/blockchain-driver';
import {
  BlockchainCapability,
  BlockchainNetwork,
  ContractCall,
  ContractEventQuery,
  SignInMessage,
  TypedData,
  WalletAccount
} from '../../types';

const network: BlockchainNetwork = {
  name: 'testnet',
  driver: 'basic',
  chain: 'testnet',
  rpcUrls: [],
  confirmations: 3,
  pollingInterval: 4000,
  timeout: 30000,
  maxRetries: 2
};

/** A driver with the abstract methods only, and the capabilities of the test. */
class BasicDriver extends BlockchainDriver {
  capabilities: BlockchainCapability[] = [];

  isAddress = () => true;
  normalizeAddress = (value: string) => value;
  createAccount = async () => ({ address: '0x1', signer: undefined });
  generateWallet = () => ({ address: '0x1', privateKey: '0x2', mnemonic: '' });
  getChainId = async () => 5;
  getBlockNumber = async () => 1n;
  getBlock = async () => null;
  getBalance = async () => 0n;
  getTransaction = async () => null;
  getNonce = async () => 0;
  estimateFee = async () => ({ gas: 1n, gasPrice: 1n, fee: 1n });
  signTransaction = async () => ({ hash: '0xhash', raw: '0xraw' });
  broadcastTransaction = async () => undefined;
  signMessage = async () => '0xsignature';
  verifyMessage = async () => null;
  checkHealth = async () => ({ success: true });
}

class SolanaDriver extends BasicDriver {
  override capabilities: BlockchainCapability[] = ['sign-in'];
  protected override readonly accountName = 'Solana';
  override readonly namespace = 'solana';
}

const account: WalletAccount = { address: '0x1', signer: undefined };
const call = { address: '0x2', abi: [], function: 'read' } as ContractCall;
const typedData = {
  domain: {},
  types: {},
  primaryType: 'Mail',
  message: {}
};
const fields: SignInMessage = {
  address: '0x52908400098527886E0F7030069857D2E4169EE7',
  chainId: 5,
  domain: 'app.example.com',
  nonce: 'abcdefgh12345678',
  uri: 'https://app.example.com',
  version: '1',
  issuedAt: new Date('2026-01-01T00:00:00.000Z')
};

describe('BlockchainDriver', () => {
  let driver: BasicDriver;

  beforeEach(() => {
    driver = new BasicDriver(network);
  });

  test('keeps the network it was created for', () => {
    const Driver: BlockchainDriverClass = BasicDriver;

    expect(new Driver(network).network).toBe(network);
  });

  test('stores its accounts under the namespace of the EVM chains by default', () => {
    expect(driver.namespace).toBe('eip155');
    expect(new SolanaDriver(network).namespace).toBe('solana');
  });

  describe('supports', () => {
    test('tells the capabilities of the driver', () => {
      driver.capabilities = ['contracts', 'tokens'];

      expect(driver.supports('contracts')).toBe(true);
      expect(driver.supports('tokens')).toBe(true);
      expect(driver.supports('events')).toBe(false);
    });
  });

  describe('builtinAbi', () => {
    test('has no ABI by default', () => {
      expect(driver.builtinAbi('erc20')).toBeUndefined();
    });
  });

  describe('the methods of a missing capability', () => {
    const calls: [BlockchainCapability, (d: BlockchainDriver) => unknown][] = [
      ['contracts', (d) => d.readContract(call)],
      ['contracts', (d) => d.simulateContract(call)],
      ['contracts', (d) => d.signContractWrite(account, call)],
      ['contracts', (d) => d.estimateContractFee('0x1', call)],
      ['events', (d) => d.getEvents(call)],
      ['tokens', (d) => d.getToken('0x2')],
      ['typed-data', (d) => d.signTypedData(account, typedData)],
      [
        'typed-data',
        (d) => d.verifyTypedData({ address: '0x1', signature: '0x', typedData })
      ],
      ['names', (d) => d.resolveName('alice.eth')],
      ['names', (d) => d.lookupAddress('0x1')]
    ];

    test.each(calls)('rejects a call needing %s', async (capability, run) => {
      await expect(run(driver)).rejects.toMatchObject({
        code: 'BLOCKCHAIN_CAPABILITY_UNSUPPORTED',
        message: `The 'basic' driver of the 'testnet' network does not support ${capability}`,
        details: { network: 'testnet', capability }
      });
    });
  });

  describe('createSignInMessage', () => {
    test('writes the message for the accounts of the chain', () => {
      driver.capabilities = ['sign-in'];

      expect(driver.createSignInMessage(fields)).toContain(
        'app.example.com wants you to sign in with your Ethereum account:'
      );
      expect(new SolanaDriver(network).createSignInMessage(fields)).toContain(
        'wants you to sign in with your Solana account:'
      );
    });

    test('throws without the sign-in capability', () => {
      expect(() => driver.createSignInMessage(fields)).toThrow(
        expect.objectContaining({
          code: 'BLOCKCHAIN_CAPABILITY_UNSUPPORTED',
          details: { network: 'testnet', capability: 'sign-in' }
        })
      );
    });
  });

  describe('parseSignInMessage', () => {
    test('reads the message of the accounts of the chain only', () => {
      driver.capabilities = ['sign-in'];
      const solana = new SolanaDriver(network);
      const message = driver.createSignInMessage(fields);

      expect(driver.parseSignInMessage(message)).toEqual(fields);
      expect(() => solana.parseSignInMessage(message)).toThrow(
        expect.objectContaining({ code: 'BLOCKCHAIN_SIGNATURE_INVALID' })
      );
      expect(
        solana.parseSignInMessage(solana.createSignInMessage(fields))
      ).toEqual(fields);
    });

    test('throws without the sign-in capability', () => {
      expect(() => driver.parseSignInMessage('message')).toThrow(
        expect.objectContaining({ code: 'BLOCKCHAIN_CAPABILITY_UNSUPPORTED' })
      );
    });
  });
});
