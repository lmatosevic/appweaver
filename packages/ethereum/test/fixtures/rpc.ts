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
