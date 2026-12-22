import { BaseModule, RawModuleClient } from './base-module';
import { BaseClientInterface } from '../base-client-interface';
import { HEALTH_OPERATIONS, HEALTH_TYPES } from '../../constants';
import { RequestOptions } from '../../types/http';

export type HealthType = Record<(typeof HEALTH_TYPES)[number], unknown>;

export type HealthInterface = {
  [K in keyof typeof HEALTH_OPERATIONS]: (...args: any[]) => Promise<any>;
};

export class HealthClient<Health extends HealthType>
  extends BaseModule
  implements HealthInterface
{
  constructor(
    client: BaseClientInterface,
    public readonly basePath: string
  ) {
    super(client);
  }

  /**
   * The same operations, each resolving to `{ data, error, response }` instead of its data, and not throwing for an
   * error response. Use it to read the status or the headers of a response, or to handle an error inline.
   *
   * @example
   * const { data, error, response } = await client.health.raw.ready();
   */
  public get raw(): RawModuleClient<HealthClient<Health>, HealthInterface> {
    return this.rawClient();
  }

  /**
   * Performs a basic health check against the server.
   *
   * @param {RequestOptions} options - Additional request options.
   * @return The health check response indicating overall server and it's services status.
   */
  public async check(
    options: RequestOptions = {}
  ): Promise<Health['checkResponse']> {
    return this.status('check', options);
  }

  /**
   * Checks whether the server is ready to accept traffic (e.g., database connected, migrations applied).
   *
   * @param {RequestOptions} options - Additional request options.
   * @return The readiness response indicating whether the server is fully operational.
   */
  public async ready(
    options: RequestOptions = {}
  ): Promise<Health['readyResponse']> {
    return this.status('ready', options);
  }

  /** Sends a health request, whose 503 response carries the status of the server too, as its data. */
  private async status(
    route: 'check' | 'ready',
    options: RequestOptions
  ): Promise<any> {
    const path = `${this.basePath}/${route}`;
    const { data, error, response } = await this.sendRequestRaw(
      'get',
      path,
      options
    );

    // A server not healthy or not ready yet responds with 503 and its status
    if (!response.ok && response.status !== 503) {
      if (this.rawResponses) {
        return { error, response };
      }
      this.handleError(error, response, { method: 'get', path });
    }

    return this.rawResponses
      ? { data: data ?? error, response }
      : (data ?? error);
  }
}
