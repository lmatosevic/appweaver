import { createHash, randomBytes } from 'node:crypto';
import {
  BlockchainDriver,
  BlockchainNetwork,
  ChainBlock,
  ChainTransaction,
  FeeEstimate,
  GeneratedWallet,
  SignedMessage,
  SignerKind,
  WalletAccount,
  WalletSigner,
  WalletSource
} from '@appweaver/blockchain';
import { BlockchainError, ErrorCode } from '@appweaver/common';
import { testBlockchainDriverContract } from '../../contracts/blockchain-driver-contract';

const NETWORK: BlockchainNetwork = {
  name: 'basic',
  driver: 'basic',
  chain: 'basic',
  chainId: 99,
  rpcUrls: [],
  confirmations: 1,
  pollingInterval: 1000,
  timeout: 1000,
  maxRetries: 0
};

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const addressOf = (key: string) => `0x${sha(key).slice(0, 40).toUpperCase()}`;
const digestOf = (message: string | Uint8Array) =>
  sha(Buffer.from(message).toString('hex'));
const signatureOf = (address: string, digest: string) =>
  `0x${sha(`${address.toLowerCase()}:${digest}`)}`;

/** A driver of transfers and signatures only, with none of the capabilities, its addresses compared in upper case. */
class BasicDriver extends BlockchainDriver {
  readonly capabilities = [];

  isAddress(value: string): boolean {
    return /^0x[0-9a-fA-F]{40}$/.test(value);
  }

  normalizeAddress(value: string): string {
    if (!this.isAddress(value)) {
      throw new BlockchainError(
        ErrorCode.BlockchainAddressInvalid,
        'Invalid address',
        { address: value }
      );
    }
    return `0x${value.slice(2).toUpperCase()}`;
  }

  async createAccount(source: WalletSource): Promise<WalletAccount> {
    if ('signer' in source) {
      return { address: source.signer.address, signer: source.signer };
    }
    const key =
      'privateKey' in source
        ? source.privateKey
        : sha(`${source.mnemonic}:${source.accountIndex ?? 0}`);
    return { address: addressOf(key), signer: undefined };
  }

  generateWallet(): GeneratedWallet {
    const mnemonic = randomBytes(16).toString('hex');
    const privateKey = sha(`${mnemonic}:0`);
    return { address: addressOf(privateKey), privateKey, mnemonic };
  }

  async getChainId(): Promise<number> {
    return 99;
  }

  async getBlockNumber(): Promise<bigint> {
    return 0n;
  }

  async getBlock(): Promise<ChainBlock | null> {
    return null;
  }

  async getBalance(): Promise<bigint> {
    return 0n;
  }

  async getTransaction(): Promise<ChainTransaction | null> {
    return null;
  }

  async getNonce(): Promise<number> {
    return 0;
  }

  async estimateFee(): Promise<FeeEstimate> {
    return { gas: 1n, gasPrice: 1n, fee: 1n };
  }

  async sendTransaction(): Promise<string> {
    return '0x00';
  }

  async signMessage(
    account: WalletAccount,
    message: string | Uint8Array
  ): Promise<string> {
    const signer = account.signer as WalletSigner | undefined;
    return signer
      ? signer.sign(digestOf(message))
      : signatureOf(account.address, digestOf(message));
  }

  async verifyMessage(signed: SignedMessage): Promise<SignerKind | null> {
    return this.isAddress(signed.address) &&
      signatureOf(signed.address, digestOf(signed.message)) === signed.signature
      ? 'key'
      : null;
  }

  async checkHealth() {
    return { success: true };
  }
}

testBlockchainDriverContract('BasicDriver', () => new BasicDriver(NETWORK));

testBlockchainDriverContract(
  'BasicDriver with an outside signer',
  async () => new BasicDriver(NETWORK),
  {
    signer: (driver) => {
      const { address } = driver.generateWallet();
      return {
        address,
        sign: async (digest) => signatureOf(address, digest)
      };
    }
  }
);
