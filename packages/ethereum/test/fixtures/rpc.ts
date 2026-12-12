import {
  Hex,
  keccak256,
  numberToHex,
  parseTransaction,
  recoverTransactionAddress
} from 'viem';

/** A request of the driver to the mocked node. */
export type RpcCall = {
  url: string;
  method: string;
  params: any[];
};

/** The error a node answers a method with. */
export class RpcFailure {
  constructor(
    public readonly code: number,
    public readonly message: string,
    public readonly data?: unknown
  ) {}
}

/**
 * What a method is answered with: a result, an `RpcFailure`, a `Response` standing for the HTTP answer of the node,
 * or a function of the request returning one of them.
 */
export type RpcHandler =
  | unknown
  | ((params: any[], call: RpcCall) => unknown | Promise<unknown>);

export type MockRpc = {
  /** The requests received, in their order */
  calls: RpcCall[];
  /** The answers by method, replaced or completed by a test */
  handlers: Record<string, RpcHandler>;
  /** The requests of a method */
  of(method: string): RpcCall[];
  restore(): void;
};

/** The node reverting a call with an encoded error, as geth answers it. */
export function revert(data: string): RpcFailure {
  return new RpcFailure(3, 'execution reverted', data);
}

/**
 * Replaces `fetch` with a JSON-RPC node answering every method with its handler, a method without one failing as an
 * unknown method.
 *
 * @param {Record<string, RpcHandler>} [handlers] - The answers by method.
 * @return {MockRpc} The requests received and the handlers.
 */
export function mockRpc(handlers: Record<string, RpcHandler> = {}): MockRpc {
  const calls: RpcCall[] = [];
  const answer = async (
    url: string,
    request: { id: number; method: string; params?: any[] }
  ): Promise<Response | object> => {
    const call = { url, method: request.method, params: request.params ?? [] };
    calls.push(call);
    const handler = rpc.handlers[request.method];
    const result =
      typeof handler === 'function'
        ? await handler(call.params, call)
        : handler;
    if (result instanceof Response) {
      return result;
    }
    const failure =
      result instanceof RpcFailure
        ? result
        : result === undefined
          ? new RpcFailure(-32601, `Method ${request.method} not found`)
          : undefined;
    return failure
      ? {
          jsonrpc: '2.0',
          id: request.id,
          error: {
            code: failure.code,
            message: failure.message,
            ...(failure.data !== undefined ? { data: failure.data } : {})
          }
        }
      : { jsonrpc: '2.0', id: request.id, result };
  };

  const spy = jest
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      const body = JSON.parse(init?.body as string);
      const answered = await answer(url, body);
      return answered instanceof Response
        ? answered
        : new Response(JSON.stringify(answered), {
            headers: { 'content-type': 'application/json' }
          });
    });

  const rpc: MockRpc = {
    calls,
    handlers,
    of: (method) => calls.filter((call) => call.method === method),
    restore: () => spy.mockRestore()
  };
  return rpc;
}

/** A mocked node keeping the transactions it is sent, in its pool and then in its blocks. */
export type MockNode = MockRpc & {
  /** Mines blocks, the first one with the transactions of the pool */
  mine(blocks?: number): void;
};

/**
 * Replaces `fetch` with a node answering as geth does: a transaction sent is in the pool until a block is mined, one
 * sent again is `already known` while it is in the pool and has a `nonce too low` once it is mined.
 *
 * @param {object} [options] - `automine`: mine a block for every transaction, as anvil does. `nonce`: the nonce
 * every address starts with.
 * @return {MockNode} The requests received, the handlers and the mining.
 */
export function mockNode(
  options: { automine?: boolean; nonce?: number } = {}
): MockNode {
  type Sent = { hash: Hex; from: string; block?: number; fields: object };
  const sent = new Map<string, Sent>();
  let head = 16;

  const hash = (block: number) => numberToHex(block, { size: 32 });
  const count = (address: string, pending: boolean) =>
    (options.nonce ?? 0) +
    [...sent.values()].filter(
      (entry) =>
        entry.from === address.toLowerCase() &&
        (pending || entry.block !== undefined)
    ).length;
  const mine = (blocks = 1) => {
    head += blocks;
    for (const entry of sent.values()) {
      entry.block ??= head - blocks + 1;
    }
  };
  /** The block of a transaction, `null` values for one in the pool. */
  const position = (entry: Sent) => ({
    blockNumber: entry.block === undefined ? null : numberToHex(entry.block),
    blockHash: entry.block === undefined ? null : hash(entry.block),
    transactionIndex: entry.block === undefined ? null : '0x0'
  });

  const rpc = mockRpc({
    eth_blockNumber: () => numberToHex(head),
    eth_getBlockByNumber: () => ({
      number: numberToHex(head),
      hash: hash(head),
      parentHash: hash(head - 1),
      timestamp: '0x65000000',
      baseFeePerGas: '0x3b9aca00',
      transactions: []
    }),
    eth_maxPriorityFeePerGas: '0x3b9aca00',
    eth_estimateGas: '0x5208',
    eth_getTransactionCount: ([address, tag]: [string, string]) =>
      numberToHex(count(address, tag === 'pending')),
    eth_sendRawTransaction: async ([raw]: [Hex]) => {
      const id = keccak256(raw);
      const known = sent.get(id);
      if (known && known.block === undefined) {
        return new RpcFailure(-32000, 'already known');
      }
      const transaction = parseTransaction(raw);
      const from = (
        await recoverTransactionAddress({
          serializedTransaction: raw as `0x02${string}`
        })
      ).toLowerCase();
      if (transaction.nonce! < count(from, false)) {
        return new RpcFailure(-32000, 'nonce too low');
      }
      sent.set(id, {
        hash: id,
        from,
        fields: {
          hash: id,
          from,
          to: transaction.to,
          value: numberToHex(transaction.value ?? 0n),
          nonce: numberToHex(transaction.nonce!),
          gas: numberToHex(transaction.gas!),
          gasPrice: numberToHex(transaction.maxFeePerGas!),
          input: transaction.data ?? '0x',
          type: '0x2'
        }
      });
      if (options.automine) {
        mine();
      }
      return id;
    },
    eth_getTransactionByHash: ([id]: [string]) => {
      const entry = sent.get(id);
      return entry ? { ...entry.fields, ...position(entry) } : null;
    },
    eth_getTransactionReceipt: ([id]: [string]) => {
      const entry = sent.get(id);
      return entry?.block === undefined
        ? null
        : {
            transactionHash: entry.hash,
            ...position(entry),
            status: '0x1',
            gasUsed: '0x5208',
            cumulativeGasUsed: '0x5208',
            effectiveGasPrice: '0x77359400',
            contractAddress: null,
            logs: []
          };
    }
  });
  return { ...rpc, mine };
}
