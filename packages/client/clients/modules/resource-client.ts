import { BaseModule, RawResponse, RequestOptions } from './base-module';
import { BaseClientInterface } from '../base-client-interface';
import { FileDataResponse } from '../responses';
import {
  RESOURCE_FILE_OPERATIONS,
  RESOURCE_OPERATIONS,
  RESOURCE_SERIES_OPERATIONS,
  RESOURCE_TYPES
} from '../../constants';
import { BulkItem, BulkResponse, ResourceId } from '../../types';

/** A file uploaded as a new version of a current file of its field, named by `replace`. */
export type FileReplace = {
  /** The new content */
  file: File | Blob;
  /** The name of the current file the new content replaces */
  replace: string;
};

/** The files of an upload by field, each a file, or a {@link FileReplace} uploading a new version of a file. */
export type FileUploadInput<Resource extends ResourceType> = {
  [K in keyof Resource['fileUpload']]?: Resource['fileUpload'][K] extends
    | unknown[]
    | undefined
    ? (File | Blob | FileReplace)[]
    : File | Blob | FileReplace;
};

/** A file record of a resource, the type of the items of its file fields. */
export type ResourceFile<Resource extends ResourceType> =
  NonNullable<Resource['files'][keyof Resource['files']]> extends infer F
    ? F extends (infer E)[]
      ? E
      : F
    : never;

/** The points of a write of the time series of a resource. */
type SeriesWritePoints<Resource extends ResourceType> =
  Resource['seriesWrite'] extends {
    points: infer P;
  }
    ? P
    : Record<string, unknown>[];

/** The points of a write of the time series of many resources, each naming its resource. */
type SeriesBulkWritePoints<Resource extends ResourceType> =
  Resource['seriesBulkWrite'] extends {
    points: infer P;
  }
    ? P
    : Record<string, unknown>[];

/** The query of the time series of a resource, its fields a list. */
export type SeriesQueryParams<Resource extends ResourceType = ResourceType> =
  Omit<
    Resource['seriesQuery'] extends object
      ? Resource['seriesQuery']
      : Record<string, unknown>,
    'ids' | 'filter'
  >;

/** The response of a write of time series points: their count, and whether a worker writes them later. */
export type SeriesWriteResult = { count: number; queued: boolean };

/** The options of a write of time series points. */
export type SeriesWriteOptions = RequestOptions & {
  /** Write the points in the request, instead of queueing them for a model queueing its points */
  direct?: boolean;
};

/** The types of a resource by kind, a kind its model does not have left out (or `never`, as older clients set it). */
export type ResourceType = { single: unknown } & Partial<
  Record<Exclude<(typeof RESOURCE_TYPES)[number], 'single'>, unknown>
>;

/** Whether a resource has a type of a kind, neither left out nor `never`. */
type HasType<Resource, Kind extends string> = Kind extends keyof Resource
  ? [NonNullable<Resource[Kind]>] extends [never]
    ? false
    : true
  : false;

type FileOperations = (typeof RESOURCE_FILE_OPERATIONS)[number];

type SeriesOperations = (typeof RESOURCE_SERIES_OPERATIONS)[number];

/** The operations a resource cannot have: those of the files or the time series its model does not declare. */
export type InapplicableOperations<Resource> =
  | (HasType<Resource, 'files'> extends true ? never : FileOperations)
  | (HasType<Resource, 'seriesQuery'> extends true ? never : SeriesOperations);

/** The operations of a resource client: the omitted ones, or the used ones only (`{ only: [...] }`). */
export type ResourceOperationSelection =
  | readonly (keyof ResourceInterface)[]
  | { only: readonly (keyof ResourceInterface)[] };

/** The operations a selection leaves out. */
export type OmittedOperations<Selection extends ResourceOperationSelection> =
  Selection extends { only: readonly (infer Used)[] }
    ? Exclude<keyof ResourceInterface, Used>
    : Selection extends readonly (infer Omitted)[]
      ? Omitted
      : never;

/** The operations a resource client is left without: the ones its selection leaves out or its resource cannot have. */
type LeftOutOperations<
  Resource extends ResourceType,
  Selection extends ResourceOperationSelection
> = OmittedOperations<Selection> | InapplicableOperations<Resource>;

/** A resource client without the operations its selection leaves out or its resource cannot have, raw or not. */
export type SelectedResourceClient<
  Resource extends ResourceType,
  Selection extends ResourceOperationSelection = []
> = [LeftOutOperations<Resource, Selection>] extends [never]
  ? ResourceClient<Resource>
  : Omit<
      ResourceClient<Resource>,
      LeftOutOperations<Resource, Selection> | 'raw'
    > & {
      readonly raw: Omit<
        RawResourceClient<Resource>,
        LeftOutOperations<Resource, Selection>
      >;
    };

/**
 * The operations of a resource client, each resolving to its {@link RawResponse} (`{ data, error, response }`)
 * instead of its data, and not throwing for an error response.
 */
export type RawResourceClient<Resource extends ResourceType> = {
  [K in keyof ResourceInterface]: ResourceClient<Resource>[K] extends (
    ...args: infer Args
  ) => Promise<infer Data>
    ? (...args: Args) => Promise<RawResponse<Data>>
    : never;
};

/** The response of a bulk request: the records by default, or the {@link BulkResponse} of a server configured to
 * return only their count (`RESOURCE_BULK_RETURN_RECORDS`, or the `returnRecords` option of the route). */
export type ResourceBulkResponse<Resource extends ResourceType> =
  | Resource['single'][]
  | BulkResponse;

/** The HTTP methods of the query and aggregate requests. */
export type ResourceMethods = {
  query?: 'get' | 'post';
  aggregate?: 'get' | 'post';
};

export type ResourceInterface = {
  [K in keyof typeof RESOURCE_OPERATIONS]: (...args: any[]) => Promise<any>;
};

export class ResourceClient<Resource extends ResourceType>
  extends BaseModule
  implements ResourceInterface
{
  private rawClient?: RawResourceClient<Resource>;

  constructor(
    client: BaseClientInterface,
    public readonly basePath: string,
    public readonly methods: ResourceMethods = {}
  ) {
    super(client);
  }

  /**
   * The same operations, each resolving to `{ data, error, response }` instead of its data, and not throwing for an
   * error response. Use it to read the status or the headers of a response, or to handle an error inline.
   *
   * @example
   * const { data, error, response } = await client.post.raw.find(1);
   * if (error) {
   *   console.log(response.status, error.code);
   * }
   */
  public get raw(): RawResourceClient<Resource> {
    // A view of this client, sharing its path and methods, whose requests resolve raw
    this.rawClient ??= Object.create(this, {
      rawResponses: { value: true }
    }) as RawResourceClient<Resource>;
    return this.rawClient;
  }

  /**
   * Fetches a single resource by its ID.
   *
   * @param {ResourceId} id - The ID of the resource to retrieve.
   * @param {RequestOptions} options - Additional request options (headers, query params, etc.).
   * @return The resource record matching the given ID.
   */
  public async find(
    id: ResourceId,
    options: RequestOptions = {}
  ): Promise<Resource['single']> {
    return this.sendRequest('get', `${this.basePath}/{id}`, {
      ...options,
      params: {
        ...(options.params ?? {}),
        path: {
          id
        }
      }
    });
  }

  /**
   * Executes a query against the resource collection.
   *
   * @param {Object} request - The query payload (filters, sorting, pagination, etc.).
   * @param {RequestOptions}  options - Additional request options.
   * @return A paginated or filtered list of matching resource records.
   */
  public async query(
    request: Resource['queryRequest'],
    options: RequestOptions = {}
  ): Promise<Resource['queryResponse']> {
    return this.sendCriteriaRequest(
      this.methods.query,
      `${this.basePath}/query`,
      request,
      options
    );
  }

  /**
   * Runs an aggregation query (e.g., count, sum, avg) against the resource collection.
   *
   * @param {Object} request - The aggregation payload describing the desired computation.
   * @param {RequestOptions} options - Additional request options.
   * @return The aggregated result for the given query.
   */
  public async aggregate(
    request: Resource['aggregateRequest'],
    options: RequestOptions = {}
  ): Promise<Resource['aggregateResponse']> {
    return this.sendCriteriaRequest(
      this.methods.aggregate,
      `${this.basePath}/aggregate`,
      request,
      options
    );
  }

  /**
   * Creates a new resource record.
   *
   * @param {Object} resource - The data for the resource to create.
   * @param {RequestOptions} options - Additional request options.
   * @return The newly created resource record.
   */
  public async create(
    resource: Resource['create'],
    options: RequestOptions = {}
  ): Promise<Resource['single']> {
    return this.sendRequest('post', `${this.basePath}`, {
      ...options,
      body: resource
    });
  }

  /**
   * Updates the given fields of an existing resource record identified by `id` (PATCH). The `id` goes into the path
   * only, since the server rejects the body properties its schema does not declare.
   *
   * @param {Object} resource - The updated field values including the mandatory `id`.
   * @param {RequestOptions} options - Additional request options.
   * @return The updated resource record.
   */
  public async update(
    resource: Resource['update'] & { id: ResourceId },
    options: RequestOptions = {}
  ): Promise<Resource['single']> {
    const { id, ...body } = resource;
    return this.sendRequest('patch', `${this.basePath}/{id}`, {
      ...options,
      params: {
        ...(options.params ?? {}),
        path: {
          id
        }
      },
      body
    });
  }

  /**
   * Replaces an existing resource record identified by `id` as a whole (PUT). The fields left out are reset to their
   * default value, or to null. The `id` goes into the path only.
   *
   * @param {Object} resource - The new state of the record including the mandatory `id`.
   * @param {RequestOptions} options - Additional request options.
   * @return The replaced resource record.
   */
  public async replace(
    resource: Resource['replace'] & { id: ResourceId },
    options: RequestOptions = {}
  ): Promise<Resource['single']> {
    const { id, ...body } = resource;
    return this.sendRequest('put', `${this.basePath}/{id}`, {
      ...options,
      params: {
        ...(options.params ?? {}),
        path: {
          id
        }
      },
      body
    });
  }

  /**
   * Deletes a resource record by its ID.
   *
   * @param {ResourceId} id - The ID of the resource to delete.
   * @param {RequestOptions} options - Additional request options.
   * @return The deleted resource record.
   */
  public async delete(
    id: ResourceId,
    options: RequestOptions = {}
  ): Promise<Resource['single']> {
    return this.sendRequest('delete', `${this.basePath}/{id}`, {
      ...options,
      params: {
        ...(options.params ?? {}),
        path: {
          id
        }
      }
    });
  }

  /**
   * Exports resource records as a file (e.g., CSV) and returns a streaming response.
   *
   * @param {Object} request - The export request payload (filters, format, etc.).
   * @param {RequestOptions} options - Additional request options.
   * @return {@link FileDataResponse} containing the readable stream and file metadata.
   */
  public async export(
    request: Resource['exportRequest'],
    options: RequestOptions = {}
  ): Promise<FileDataResponse> {
    const { error, response } = await this.sendRequestRaw(
      'post',
      `${this.basePath}/export`,
      {
        ...options,
        parseAs: 'stream',
        body: request
      }
    );

    if (this.rawResponses) {
      const raw: RawResponse<FileDataResponse> = response.ok
        ? { data: this.toFileResponse(response), response }
        : { error, response };
      return raw as any;
    }

    if (error) {
      this.handleError(error, response, {
        method: 'post',
        path: `${this.basePath}/export`
      });
    }

    return this.toFileResponse(response);
  }

  /**
   * Uploads one or more files to the resource record.
   *
   * Each entry in `files` maps a field name to a single `File` or an array of `File` objects. With file versions, a
   * `{ file, replace }` entry uploads a new version of the current file named by `replace`, sent as the
   * `<field>:replace` part before the file.
   *
   * @param {ResourceId} id - The ID of the resource for which to upload files.
   * @param {Object} files - A map of field names to the file(s) to upload.
   * @param {RequestOptions} options - Additional request options.
   * @return The updated file metadata for the resource.
   */
  public async uploadFiles(
    id: ResourceId,
    files: FileUploadInput<Resource>,
    options: RequestOptions = {}
  ): Promise<Resource['files']> {
    const formData = new FormData();

    for (const [fieldName, fileData] of Object.entries(
      files as Record<string, Blob | FileReplace | (Blob | FileReplace)[]>
    )) {
      for (const file of Array.isArray(fileData) ? fileData : [fileData]) {
        if (file instanceof Blob) {
          formData.append(fieldName, file);
        } else {
          formData.append(`${fieldName}:replace`, file.replace);
          formData.append(fieldName, file.file);
        }
      }
    }

    return this.sendRequest('post', `${this.basePath}/{id}/files`, {
      ...options,
      body: formData,
      params: {
        ...(options.params ?? {}),
        path: {
          id
        }
      }
    });
  }

  /**
   * Removes specific files from the resource record.
   *
   * @param {ResourceId} id - The ID of the resource for which to delete files.
   * @param {Object} files - The file deletion payload identifying which files to remove.
   * @param {RequestOptions} options - Additional request options.
   * @return The updated file metadata for the resource after deletion.
   */
  public async deleteFiles(
    id: ResourceId,
    files: Resource['fileDelete'],
    options: RequestOptions = {}
  ): Promise<Resource['files']> {
    return this.sendRequest('post', `${this.basePath}/{id}/delete-files`, {
      ...options,
      body: files,
      params: {
        ...(options.params ?? {}),
        path: {
          id
        }
      }
    });
  }

  /**
   * Lists the versions of a current file of the resource record, newest first (`GET /{id}/file-versions`). A previous
   * version is read from its `url`, the URL of the current file with its `version`.
   *
   * @param {ResourceId} id - The ID of the resource owning the file.
   * @param {string} name - The name of the current file.
   * @param {RequestOptions} options - Additional request options.
   * @return The versions of the file, the current one first.
   */
  public async fileVersions<FileRecord = ResourceFile<Resource>>(
    id: ResourceId,
    name: string,
    options: RequestOptions = {}
  ): Promise<FileRecord[]> {
    return this.sendRequest('get', `${this.basePath}/{id}/file-versions`, {
      ...options,
      params: {
        ...(options.params ?? {}),
        path: {
          id
        },
        query: { ...(options.params?.query ?? {}), name }
      }
    });
  }

  /**
   * Deletes versions of the files of the resource record (`POST /{id}/delete-file-versions`), by the name of the
   * current file and the version number. Deleting the current version (`latest`) makes the previous one current.
   *
   * @param {ResourceId} id - The ID of the resource owning the files.
   * @param {Object} versions - The versions to delete by file field.
   * @param {RequestOptions} options - Additional request options.
   * @return The deleted versions.
   */
  public async deleteFileVersions<FileRecord = ResourceFile<Resource>>(
    id: ResourceId,
    versions: Resource['fileVersionDelete'],
    options: RequestOptions = {}
  ): Promise<FileRecord[]> {
    return this.sendRequest(
      'post',
      `${this.basePath}/{id}/delete-file-versions`,
      {
        ...options,
        body: versions,
        params: {
          ...(options.params ?? {}),
          path: {
            id
          }
        }
      }
    );
  }

  /**
   * Creates many resource records in a single transaction, either all of them or none (`POST /bulk`).
   *
   * Type the response as {@link BulkResponse} (i.e. `bulkCreate<BulkResponse>(...)`) when the route only returns the
   * count of the records.
   *
   * @param {Object[]} resources - The data of every record to create.
   * @param {RequestOptions} options - Additional request options.
   * @return The created records, in the order of the items, or their count.
   */
  public async bulkCreate<
    Result extends ResourceBulkResponse<Resource> = Resource['single'][]
  >(
    resources: Resource['create'][],
    options: RequestOptions = {}
  ): Promise<Result> {
    return this.sendRequest('post', `${this.basePath}/bulk`, {
      ...options,
      body: resources
    });
  }

  /**
   * Updates the given fields of many resource records in a single transaction, either all of them or none
   * (`PATCH /bulk`).
   *
   * Type the response as {@link BulkResponse} (i.e. `bulkCreate<BulkResponse>(...)`) when the route only returns the
   * count of the records.
   *
   * @param {BulkItem[]} items - The id and the updated field values of every record.
   * @param {RequestOptions} options - Additional request options.
   * @return The updated records, in the order of the items, or their count.
   */
  public async bulkUpdate<
    Result extends ResourceBulkResponse<Resource> = Resource['single'][]
  >(
    items: BulkItem<Resource['update']>[],
    options: RequestOptions = {}
  ): Promise<Result> {
    return this.sendRequest('patch', `${this.basePath}/bulk`, {
      ...options,
      body: items
    });
  }

  /**
   * Replaces many resource records as a whole in a single transaction, either all of them or none (`PUT /bulk`).
   *
   * Type the response as {@link BulkResponse} (i.e. `bulkCreate<BulkResponse>(...)`) when the route only returns the
   * count of the records.
   *
   * @param {BulkItem[]} items - The id and the new state of every record.
   * @param {RequestOptions} options - Additional request options.
   * @return The replaced records, in the order of the items, or their count.
   */
  public async bulkReplace<
    Result extends ResourceBulkResponse<Resource> = Resource['single'][]
  >(
    items: BulkItem<Resource['replace']>[],
    options: RequestOptions = {}
  ): Promise<Result> {
    return this.sendRequest('put', `${this.basePath}/bulk`, {
      ...options,
      body: items
    });
  }

  /**
   * Deletes many resource records by their IDs in a single transaction, either all of them or none
   * (`DELETE /bulk`).
   *
   * Type the response as {@link BulkResponse} (i.e. `bulkCreate<BulkResponse>(...)`) when the route only returns the
   * count of the records.
   *
   * @param {ResourceId[]} ids - The IDs of the records to delete.
   * @param {RequestOptions} options - Additional request options.
   * @return The deleted records, in the order of the IDs, leaving out the ones an earlier cascade removed, or the
   * count of the IDs.
   */
  public async bulkDelete<
    Result extends ResourceBulkResponse<Resource> = Resource['single'][]
  >(ids: ResourceId[], options: RequestOptions = {}): Promise<Result> {
    return this.sendRequest('delete', `${this.basePath}/bulk`, {
      ...options,
      body: ids
    });
  }

  /**
   * Writes the time series points of a resource, merging a point into the one stored at the same time
   * (`POST /{id}/series`).
   *
   * @param {ResourceId} id - The ID of the resource.
   * @param {Object[]} points - The points, each with its optional `time` and the values of the series fields.
   * @param {SeriesWriteOptions} options - Additional request options, and `direct` to skip the queue.
   * @return The count of the points, and whether they were queued.
   */
  public async writeSeries(
    id: ResourceId,
    points: SeriesWritePoints<Resource>,
    options: SeriesWriteOptions = {}
  ): Promise<SeriesWriteResult> {
    const { direct, ...requestOptions } = options;
    return this.sendRequest('post', `${this.basePath}/{id}/series`, {
      ...requestOptions,
      body: { points },
      params: {
        ...(requestOptions.params ?? {}),
        path: { id },
        query: {
          ...(requestOptions.params?.query ?? {}),
          ...(direct ? { ingest: 'direct' } : {})
        }
      }
    });
  }

  /**
   * Writes the time series points of many resources, each point naming its `resourceId` (`POST /series`).
   *
   * @param {Object[]} points - The points.
   * @param {SeriesWriteOptions} options - Additional request options, and `direct` to skip the queue.
   * @return The count of the points, and whether they were queued.
   */
  public async writeManySeries(
    points: SeriesBulkWritePoints<Resource>,
    options: SeriesWriteOptions = {}
  ): Promise<SeriesWriteResult> {
    const { direct, ...requestOptions } = options;
    return this.sendRequest('post', `${this.basePath}/series`, {
      ...requestOptions,
      body: { points },
      params: {
        ...(requestOptions.params ?? {}),
        query: {
          ...(requestOptions.params?.query ?? {}),
          ...(direct ? { ingest: 'direct' } : {})
        }
      }
    });
  }

  /**
   * Queries the time series points of a resource (`GET /{id}/series`), aggregated by bucket with a `bucket` or an
   * `aggregate`.
   *
   * @param {ResourceId} id - The ID of the resource.
   * @param {SeriesQueryParams} query - The fields, the range, the bucket, the aggregate, the order and the limit.
   * @param {RequestOptions} options - Additional request options.
   * @return The points, in their time order.
   */
  public async querySeries(
    id: ResourceId,
    query: SeriesQueryParams<Resource> = {} as SeriesQueryParams<Resource>,
    options: RequestOptions = {}
  ): Promise<Resource['seriesPoints']> {
    const params: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(
      query as Record<string, unknown>
    )) {
      if (value !== undefined && value !== null) {
        params[key] = Array.isArray(value) ? value.join(',') : value;
      }
    }

    return this.sendRequest('get', `${this.basePath}/{id}/series`, {
      ...options,
      params: {
        ...(options.params ?? {}),
        path: { id },
        query: { ...(options.params?.query ?? {}), ...params }
      }
    });
  }

  /**
   * Queries the time series points of the resources of the `ids`, the `filter`, or both (`POST /series/query`).
   *
   * @param {Object} request - The resources, the fields, the range, the bucket, the aggregate, the order and the
   * limit.
   * @param {RequestOptions} options - Additional request options.
   * @return The points, each naming its resource.
   */
  public async queryManySeries(
    request: Resource['seriesQuery'],
    options: RequestOptions = {}
  ): Promise<Resource['seriesBulkPoints']> {
    return this.sendRequest('post', `${this.basePath}/series/query`, {
      ...options,
      body: request
    });
  }

  /**
   * Deletes the time series points of a resource within a time range, all of them without one
   * (`POST /{id}/delete-series`).
   *
   * @param {ResourceId} id - The ID of the resource.
   * @param {Object} range - The `from` (inclusive) and `to` (exclusive) of the range.
   * @param {RequestOptions} options - Additional request options.
   * @return The count of the deleted points.
   */
  public async deleteSeries(
    id: ResourceId,
    range: { from?: string; to?: string } = {},
    options: RequestOptions = {}
  ): Promise<{ count: number }> {
    return this.sendRequest('post', `${this.basePath}/{id}/delete-series`, {
      ...options,
      body: range,
      params: {
        ...(options.params ?? {}),
        path: { id }
      }
    });
  }

  /** Sends the request as a POST body, or as GET query parameters with the objects JSON-encoded. */
  private async sendCriteriaRequest(
    method: 'get' | 'post' = 'post',
    path: string,
    request: unknown,
    options: RequestOptions
  ): Promise<any> {
    if (method === 'post') {
      return this.sendRequest('post', path, { ...options, body: request });
    }

    const query: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(request ?? {}) as [
      string,
      unknown
    ][]) {
      if (value !== undefined && value !== null) {
        query[key] = typeof value === 'object' ? JSON.stringify(value) : value;
      }
    }

    return this.sendRequest('get', path, {
      ...options,
      params: {
        ...(options.params ?? {}),
        query: { ...(options.params?.query ?? {}), ...query }
      }
    });
  }
}
