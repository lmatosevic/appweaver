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
   * Checks whether the server process answers requests, whatever the state of its services, as the liveness probe of
   * an orchestrator does.
   *
   * @param {RequestOptions} options - Additional request options.
   * @return The liveness response of the server.
   */
  public async live(
    options: RequestOptions = {}
  ): Promise<Health['liveResponse']> {
    return this.sendRequest('get', `${this.basePath}/live`, options);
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

  /**
   * Reads the system metrics of the instance answering: its CPU, memory, event loop and disks, and the sections of
   * its modules. The route exists once the server enables `healthCheck.metrics.enabled`. The `instance.id` of the
   * response is the key of the `health.metrics` realtime stream of that instance.
   *
   * @param {RequestOptions} options - Additional request options.
   * @return The latest sample of the system metrics.
   */
  public async metrics(
    options: RequestOptions = {}
  ): Promise<Health['metricsResponse']> {
    return this.sendRequest('get', `${this.basePath}/metrics`, options);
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
