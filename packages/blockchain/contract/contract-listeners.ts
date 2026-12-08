import { ConfigurationError, ErrorCode } from '@appweaver/common';
import { BlockchainEventRecord } from '../types';
import { ContractInput } from './contract-registry';

/** What a listener reads the events of. */
export type ContractListenerOptions = {
  /** The name of the listener, unique: its cursor and its stored events are kept under it, so renaming it starts it
   * again */
  name: string;
  /** The contract emitting the events */
  contract: ContractInput;
  /** The name of the event, every event of the ABI when missing */
  event?: string;
  /** The network listened on. Default: the default one */
  network?: string;
  /** The values of the indexed arguments of the event, i.e. `{ to: '0x...' }` */
  filter?: Record<string, unknown>;
  /** The block the listener starts at the first time it runs. Default: the latest one, so only the new events */
  fromBlock?: bigint;
  /** The blocks on top of the block of an event before it is handled. Default: the ones of the network */
  confirmations?: number;
};

/** Handles a stored event of a listener, retried when it throws, so it may run more than once for an event. */
export type ContractEventHandler = (
  event: BlockchainEventRecord
) => unknown | Promise<unknown>;

/** A listener with its handler. */
export type ContractListener = ContractListenerOptions & {
  handler: ContractEventHandler;
};

const LISTENERS = Symbol.for('appweaver.BlockchainContractListeners');
const globals = globalThis as {
  [LISTENERS]?: Map<string, ContractListener>;
};
const listeners = (globals[LISTENERS] ??= new Map<string, ContractListener>());

/**
 * Listens to the events of a contract: the new ones are read every `blockchain.events.pollingInterval`, once their block
 * has the confirmations of the network, stored as `BlockchainEvent` records and handed to the handler at least once,
 * also after a restart, since the listener continues from its stored cursor. Needs the `@appweaver/data` module and
 * `blockchain.events.enabled`. Register it when the application starts, i.e. in a file of its `main` part.
 *
 * @example
 * onContractEvent(
 *   { name: 'deposits', contract: 'usdc', event: 'Transfer', filter: { to: depositAddress } },
 *   async (event) => credit(event.args.from as string, BigInt(event.args.value as string))
 * );
 *
 * @param {ContractListenerOptions} options - The name of the listener, the contract and the event.
 * @param {ContractEventHandler} handler - Handles an event, the integers of its arguments as decimal strings.
 * @return {Function} Removes the listener, its cursor and its stored events kept.
 * @throws {ConfigurationError} `CONFIGURATION_INVALID` for a name another listener has.
 */
export function onContractEvent(
  options: ContractListenerOptions,
  handler: ContractEventHandler
): () => void {
  if (listeners.has(options.name)) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `The contract event listener '${options.name}' is already registered, name each listener differently`
    );
  }
  listeners.set(options.name, { ...options, handler });
  return () => removeContractListener(options.name);
}

/**
 * Removes a listener, or every listener, i.e. between the cases of a test. Its cursor and stored events are kept.
 *
 * @param {string} [name] - The name of the listener, every one when missing.
 */
export function removeContractListener(name?: string): void {
  if (name === undefined) {
    listeners.clear();
  } else {
    listeners.delete(name);
  }
}

/**
 * Returns the registered listeners by name.
 *
 * @return {ReadonlyMap<string, ContractListener>} The listeners.
 */
export function contractListeners(): ReadonlyMap<string, ContractListener> {
  return listeners;
}
