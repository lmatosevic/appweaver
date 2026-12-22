import { BaseModule, RawModuleClient } from './base-module';
import { BaseClientInterface } from '../base-client-interface';
import { FileDataResponse } from '../responses';
import { FILE_OPERATIONS } from '../../constants';
import { RequestOptions } from '../../types/http';

export type FilesInterface = {
  [K in keyof typeof FILE_OPERATIONS]: (...args: any[]) => Promise<any>;
};

export class FilesClient extends BaseModule implements FilesInterface {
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
   * const { data, error, response } = await client.files.raw.public('avatars/1.png');
   */
  public get raw(): RawModuleClient<FilesClient, FilesInterface> {
    return this.rawClient();
  }

  /**
   * Downloads a publicly accessible file by its path/name.
   *
   * @param {string} fileName - The path or name of the file to retrieve from the public storage.
   * @param {RequestOptions} options - Additional request options.
   * @return {@link FileDataResponse} containing the readable stream and file metadata.
   */
  public async public(
    fileName: string,
    options: RequestOptions = {}
  ): Promise<FileDataResponse> {
    return this.download('public', fileName, options);
  }

  /**
   * Downloads a protected file by its path/name. Requires the request to be authenticated.
   *
   * @param {string} fileName - The path or name of the file to retrieve from the protected storage.
   * @param {RequestOptions} options - Additional request options.
   * @return {@link FileDataResponse} containing the readable stream and file metadata.
   */
  public async protected(
    fileName: string,
    options: RequestOptions = {}
  ): Promise<FileDataResponse> {
    return this.download('protected', fileName, options);
  }

  /** Downloads a file of the public or the protected storage, streaming its content. */
  private async download(
    storage: 'public' | 'protected',
    fileName: string,
    options: RequestOptions
  ): Promise<any> {
    const { error, response } = await this.sendRequestRaw(
      'get',
      `${this.basePath}/${storage}/${fileName}`,
      { ...options, parseAs: 'stream' }
    );

    if (this.rawResponses) {
      return response.ok
        ? { data: this.toFileResponse(response, fileName), response }
        : { error, response };
    }

    if (!response.ok) {
      this.handleError(error, response, {
        method: 'get',
        path: `${this.basePath}/${storage}/{*}`
      });
    }

    return this.toFileResponse(response, fileName);
  }
}
