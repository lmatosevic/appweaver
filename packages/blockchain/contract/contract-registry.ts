import fs from 'node:fs';
import path from 'node:path';
import {
  BlockchainError,
  ConfigurationError,
  ErrorCode
} from '@appweaver/common';
import { blockchainConfig } from '../config';
import { BlockchainDriver } from '../driver/blockchain-driver';
import { ContractRef } from '../types';

/** A contract by name: its ABI and the addresses it is deployed at. */
export type ContractDefinition = {
  /** The name the contract is called by, i.e. `usdc` */
  name: string;
  /** The ABI in the form of the driver, the name of one built into it (`erc20`), or the path of a JSON file */
  abi: unknown;
  /** The address on every network naming none in `addresses` */
  address?: string;
  /** The address by the name of the network */
  addresses?: Record<string, string>;
};

/**
 * The contract of a call: a name of the registry, an ABI with the address it is called at, or a name with another
 * address than the ones of its definition.
 */
export type ContractInput =
  | string
  | { abi: unknown; address: string }
  | { name: string; address?: string };

/** A contract resolved for a network. */
export type ResolvedContract = ContractRef & {
  /** The name of the contract, missing for one given by its ABI */
  name?: string;
};

const CONTRACTS = Symbol.for('appweaver.BlockchainContracts');
const globals = globalThis as {
  [CONTRACTS]?: Map<string, ContractDefinition>;
};
const defined = (globals[CONTRACTS] ??= new Map<string, ContractDefinition>());

/** The ABIs read from their files, by path. */
const files = new Map<string, unknown>();

/**
 * Registers a contract under its name, replacing the one of the `blockchain.contracts` config with the same name.
 *
 * @param {ContractDefinition} definition - The contract.
 */
export function registerContract(definition: ContractDefinition): void {
  defined.set(definition.name, definition);
}

/**
 * Removes a contract registered in the code, or every one, i.e. between the cases of a test.
 *
 * @param {string} [name] - The name of the contract, every one when missing.
 */
export function removeContract(name?: string): void {
  if (name === undefined) {
    defined.clear();
  } else {
    defined.delete(name);
  }
}

/** Resolves the contracts registered in the code and of the `blockchain.contracts` config. */
export class ContractRegistry {
  /**
   * Returns the names of the contracts: the registered ones and the configured ones.
   *
   * @return {string[]} The names.
   */
  public names(): string[] {
    return [
      ...new Set([
        ...defined.keys(),
        ...Object.keys(blockchainConfig.CONTRACTS)
      ])
    ];
  }

  /**
   * Returns the definition of a contract.
   *
   * @param {string} name - The name of the contract.
   * @return {ContractDefinition} The definition.
   * @throws {BlockchainError} `BLOCKCHAIN_CONTRACT_UNKNOWN` for a contract that is neither registered nor configured.
   */
  public definition(name: string): ContractDefinition {
    const registered = defined.get(name);
    if (registered) {
      return registered;
    }
    const config = blockchainConfig.CONTRACTS[name];
    if (!config) {
      throw new BlockchainError(
        ErrorCode.BlockchainContractUnknown,
        `No blockchain contract '${name}' defined, the contracts are: ${this.names().join(', ') || 'none'}`,
        { contract: name }
      );
    }
    return {
      name,
      abi: config.abi,
      address: config.address,
      addresses: parseAddresses(name, config.addresses ?? [])
    };
  }

  /**
   * Resolves the contract of a call on the network of a driver: its address there and its ABI.
   *
   * @param {ContractInput} contract - The name of a contract, optionally at another address, or an ABI and an address.
   * @param {BlockchainDriver} driver - The driver of the network.
   * @return {ResolvedContract} The address and the ABI.
   * @throws {BlockchainError} `BLOCKCHAIN_CONTRACT_UNKNOWN` for an unknown contract, or one with no address on the
   * network.
   */
  public resolve(
    contract: ContractInput,
    driver: BlockchainDriver
  ): ResolvedContract {
    if (typeof contract !== 'string' && 'abi' in contract) {
      return {
        address: driver.normalizeAddress(contract.address),
        abi: this.abi(contract.abi, driver)
      };
    }
    const input = typeof contract === 'string' ? { name: contract } : contract;
    const network = driver.network.name;
    // A name that is no contract may be an ABI of the driver, called at the given address
    const definition =
      input.address && !this.names().includes(input.name)
        ? { name: input.name, abi: input.name }
        : this.definition(input.name);
    const address =
      input.address ?? definition.addresses?.[network] ?? definition.address;
    if (!address) {
      throw new BlockchainError(
        ErrorCode.BlockchainContractUnknown,
        `The blockchain contract '${input.name}' has no address on the '${network}' network`,
        { contract: input.name, network }
      );
    }
    return {
      name: input.name,
      address: driver.normalizeAddress(address),
      abi: this.abi(definition.abi, driver, input.name)
    };
  }

  /**
   * Checks the configured contracts: their ABI is one of the driver or a readable file, and their addresses are
   * valid ones of configured networks.
   *
   * @param {Function} driverOf - Returns the driver of a network, of the default one without a name.
   * @return {Promise<string[]>} The errors, empty when the config is valid.
   */
  public async validate(
    driverOf: (network?: string) => Promise<BlockchainDriver>
  ): Promise<string[]> {
    const errors = new Set<string>();
    for (const name of Object.keys(blockchainConfig.CONTRACTS)) {
      try {
        const definition = this.definition(name);
        const networks = Object.keys(definition.addresses ?? {});
        this.abi(definition.abi, await driverOf(networks[0]), name);
        for (const network of networks) {
          (await driverOf(network)).normalizeAddress(
            definition.addresses![network]
          );
        }
        if (definition.address) {
          (await driverOf()).normalizeAddress(definition.address);
        }
      } catch (error) {
        errors.add(
          `Blockchain contract '${name}': ${(error as Error).message}`
        );
      }
    }
    return [...errors];
  }

  /** @internal */
  private abi(abi: unknown, driver: BlockchainDriver, name?: string): unknown {
    if (typeof abi !== 'string') {
      return abi;
    }
    const builtin = driver.builtinAbi(abi);
    if (builtin !== undefined) {
      return builtin;
    }
    const file = path.resolve(abi);
    if (!files.has(file)) {
      files.set(file, readAbi(file, abi, name));
    }
    return files.get(file);
  }
}

/** Reads the ABI of a JSON file: the ABI itself, or a build artifact holding it in its `abi` property. */
function readAbi(file: string, abi: string, name?: string): unknown {
  let json: unknown;
  try {
    json = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `The ABI '${abi}'${name ? ` of the blockchain contract '${name}'` : ''} is neither an ABI of the driver nor a readable JSON file (${file}): ${(error as Error).message}`,
      {},
      { cause: error }
    );
  }
  const found = Array.isArray(json)
    ? json
    : (json as { abi?: unknown } | null)?.abi;
  if (!Array.isArray(found)) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `The file ${file}${name ? ` of the blockchain contract '${name}'` : ''} holds no ABI: expected a JSON array, or an artifact with it in its 'abi'`
    );
  }
  return found;
}

/** Parses the `<network>:<address>` strings of a configured contract. */
function parseAddresses(
  name: string,
  addresses: string[]
): Record<string, string> {
  const parsed: Record<string, string> = {};
  for (const entry of addresses) {
    const separator = entry.indexOf(':');
    const network = entry.slice(0, separator).trim();
    const address = entry.slice(separator + 1).trim();
    if (separator < 1 || !address) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `Invalid address '${entry}' of the blockchain contract '${name}', expected <network>:<address>`
      );
    }
    parsed[network] = address;
  }
  return parsed;
}
