import { FetchOptions } from 'openapi-fetch';
import { HttpMethod } from 'openapi-typescript-helpers';
import { BaseClientInterface, InitParam } from '../base-client-interface';
import { FileContentRange, FileDataResponse } from '../responses';
import { ClientError, ClientProblem } from '../../errors';

export type RequestOptions<T = any> = FetchOptions<T>;

/**
 * The outcome of a raw request, which an error response does not throw: the data of a successful response or the
 * problem details of a failed one, and the response itself, with its status and headers.
 */
export type RawResponse<T> =
  | { data: T; response: Response; error?: undefined }
  | { error: ClientProblem; response: Response; data?: undefined };

/**
 * The operations of a module client, each resolving to its {@link RawResponse} (`{ data, error, response }`) instead
 * of its data, and not throwing for an error response.
 */
export type RawModuleClient<Client, Interface> = {
  [K in keyof Interface & keyof Client]: Client[K] extends (
    ...args: infer Args
  ) => Promise<infer Data>
    ? (...args: Args) => Promise<RawResponse<Data>>
    : never;
};

// A parameter of a header value: its name, and its token or quoted string value
const PARAMETER = /;\s*([^\s=;]+)\s*=\s*("(?:[^"\\]|\\.)*"|[^;]*)/g;

/**
 * Reads the file name of a `Content-Disposition` header value of RFC 6266: the RFC 8187 `filename*` when it decodes,
 * otherwise the `filename`, unquoted.
 */
function dispositionFileName(header: string | null): string | undefined {
  const parameters = new Map<string, string>();
  for (const [, name, value] of header?.matchAll(PARAMETER) ?? []) {
    parameters.set(name.toLowerCase(), value.trim());
  }

  const extended = parameters
    .get('filename*')
    ?.match(/^([\w!#$%&+^`{}~-]+)'[^']*'(.*)$/);
  if (extended) {
    const [, charset, encoded] = extended;
    try {
      if (/^utf-8$/i.test(charset)) {
        return decodeURIComponent(encoded);
      }
      if (/^iso-8859-1$/i.test(charset)) {
        return encoded.replace(/%([\da-f]{2})/gi, (_, hex: string) =>
          String.fromCharCode(parseInt(hex, 16))
        );
      }
    } catch {
      // A malformed encoding falls back to the plain name
    }
  }

  const plain = parameters.get('filename');
  return plain?.startsWith('"')
    ? plain.slice(1, -1).replace(/\\(.)/g, '$1')
    : plain || undefined;
}

export abstract class BaseModule {
  /** Whether the requests resolve to their {@link RawResponse} instead of their data, an error response included. */
  protected readonly rawResponses: boolean = false;
  /** The signal aborting the requests of this view, unless their options carry a signal of their own. */
  protected readonly abortSignal?: AbortSignal;
  private rawView?: object;

  protected constructor(private readonly _client: BaseClientInterface) {}

  /**
   * A view of this client, sharing its client, paths and methods, whose requests are aborted with the signal, unless
   * their options carry a signal of their own. The React client aborts the request of a cancelled query with it.
   *
   * @internal
   */
  public withSignal(signal: AbortSignal): this {
    return Object.create(this, { abortSignal: { value: signal } });
  }

  /**
   * A view of this client, sharing its client, paths and methods, whose requests resolve to their
   * {@link RawResponse} instead of their data.
   */
  protected rawClient<T>(): T {
    this.rawView ??= Object.create(this, { rawResponses: { value: true } });
    return this.rawView as T;
  }

  /**
   * Sends a request through the client, resolving to the response data or throwing a `ClientError`. With
   * `rawResponses`, it resolves to the {@link RawResponse} instead.
   */
  protected async sendRequest<Resp = any>(
    method: HttpMethod,
    path: string,
    ...params: InitParam<any>
  ): Promise<Resp> {
    const signed = this.withAbortSignal(params);
    if (this.rawResponses) {
      return this._client.sendRequestRawPromise(
        method,
        path,
        ...signed
      ) as Promise<any>;
    }
    return this._client.sendRequestPromise(method, path, ...signed);
  }

  /** Sends a request through the client, resolving to the data, the error, and the raw response. */
  protected async sendRequestRaw<Resp = any>(
    method: HttpMethod,
    path: string,
    ...params: InitParam<any>
  ): Promise<{ data: Resp; error: any; response: Response }> {
    return (await this._client.sendRequestRawPromise(
      method,
      path,
      ...this.withAbortSignal(params)
    )) as any;
  }

  /**
   * Wraps a file download response, reading the file name, length, byte range, and cache headers.
   *
   * @param {Response} response - The response streaming the file content.
   * @param {string} [defaultName='unknown'] - The file name used when the response names none.
   * @return {FileDataResponse} The file content with its metadata.
   */
  protected toFileResponse(
    response: Response,
    defaultName: string = 'unknown'
  ): FileDataResponse {
    const fileName =
      dispositionFileName(response.headers.get('Content-Disposition')) ??
      defaultName;

    const length = response.headers.get('Content-Length') ?? '0';

    const maxAge = response.headers
      .get('Cache-Control')
      ?.split('max-age=')[1]
      ?.replace(/"/g, '');

    const matchRangeParts = response.headers
      .get('Content-Range')
      ?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);

    let range: FileContentRange | undefined = undefined;

    if (matchRangeParts) {
      const [, start, end, total] = matchRangeParts;
      range = {
        start: parseInt(start, 10),
        end: parseInt(end, 10),
        total: parseInt(total, 10)
      };
    }

    return new FileDataResponse({
      fileName,
      stream: response.body!,
      type: response.headers.get('Content-Type') ?? '',
      length: parseInt(length, 10),
      range,
      maxAge: maxAge ? parseInt(maxAge, 10) : undefined,
      expiresAt: response.headers.get('Expires') ?? undefined
    });
  }

  /** Throws the `ClientError` of a failed response. */
  protected handleError(
    error: any,
    response: Response,
    route?: { method: HttpMethod; path: string }
  ): void {
    throw ClientError.fromResponse(error, response, route);
  }

  /** Adds the signal of this view to the parameters of a request carrying none. */
  private withAbortSignal(params: InitParam<any>): InitParam<any> {
    if (!this.abortSignal || params[0]?.signal) {
      return params;
    }
    return [{ ...params[0], signal: this.abortSignal }];
  }
}
