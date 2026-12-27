import { TObject } from 'typebox';
import { MultipartFile } from './file';
import { SpatialFieldType, GeoGeometry } from './geo';
import { RegisteredModel, RegistryType } from './registry';

export type FieldType =
  | 'string'
  | 'int'
  | 'bigInt'
  | 'float'
  | 'boolean'
  | 'dateTime'
  | 'json'
  | 'enum';

export type GeneratorString =
  | 'uuid()'
  | 'uuid(7)'
  | 'cuid()'
  | 'cuid(2)'
  | 'nanoid()';

export type GeneratorInt = 'autoincrement()';

export type GeneratorDateTime = 'now()';

export type PrimitiveType = string | number | boolean | PrimitiveType[];

export type ObjectType = Record<string, any>;

export type FieldDefaultString = string;

export type FieldDefaultNumber = number;

export type FieldDefaultBoolean = boolean;

export type FieldDefaultDateTime = string | Date;

export type FieldDefaultJson = ObjectType | PrimitiveType[];

export type FieldDefault =
  | FieldDefaultString
  | FieldDefaultNumber
  | FieldDefaultBoolean
  | FieldDefaultDateTime
  | FieldDefaultJson;

export type FieldFormatString =
  | 'email'
  | 'hostname'
  | 'ipv4'
  | 'ipv6'
  | 'uri'
  | 'uuid'
  | 'regex';

export type FieldFormatDate = 'date-time' | 'time' | 'date';

export type InputType = 'all' | 'create' | 'update' | 'none';

export type OutputType = 'always' | 'single' | 'multiple' | 'none';

export type ReferentialAction =
  | 'cascade'
  | 'restrict'
  | 'noAction'
  | 'setNull'
  | 'setDefault';

export type IdFieldString = {
  /** Field type for string IDs, inferred when only a string generator is given */
  type?: 'string';
  /** ID generation strategy (default: `uuid()`) */
  generator?: GeneratorString;
};

export type IdFieldInt = {
  /** Field type for integer IDs (default) */
  type?: 'int' | 'bigInt';
  /** ID generation strategy (default: `autoincrement()`) */
  generator?: GeneratorInt;
};

export type IdField = IdFieldString | IdFieldInt;

export type AuditFields = {
  /** Auto-set timestamp on update */
  updatedAt?: boolean;
  /** Auto-set timestamp on creation */
  createdAt?: boolean;
  /** Stores the ID of the user who created the record */
  createdById?: boolean;
};

type BaseScalarField<T, G = never, IsArray extends boolean = boolean> = {
  /** Whether the field holds an array of values */
  array?: IsArray;
  /** Static default value */
  default?: IsArray extends true ? T[] : T;
  /** Default is computed by the provided generator function */
  defaultGenerator?: G;
  /** Default is computed/generated at the DB level using the expression in
   * supported database syntax. (e.g., (concat('token_', gen_random_uuid()))::TEXT) */
  defaultExpression?: string;
  /** Field must be provided on creation */
  required?: boolean;
  /** Value must be unique across records */
  unique?: boolean;
  /** Exclude field from API output */
  hidden?: boolean;
  /** Keep the value out of the audit log: a change of the field is recorded, its values replaced with `[Redacted]`.
   * The hidden fields and the fields named like a secret (`password`, `token`, ...) are redacted without it */
  redact?: boolean;
  /** Example value used in the generated OpenAPI (Swagger) schema documentation */
  example?: PrimitiveType;
};

export type ScalarFieldString = BaseScalarField<
  FieldDefaultString,
  GeneratorString
> & {
  /** Field type */
  type: 'string';
  /** Minimum string length */
  minLength?: number;
  /** Maximum string length */
  maxLength?: number;
  /** Validation format */
  format?: FieldFormatString;
  /** Regex validation pattern */
  pattern?: string;
};

export type ScalarFieldNumber = BaseScalarField<
  FieldDefaultNumber,
  GeneratorInt
> & {
  /** Field type */
  type: 'int' | 'bigInt' | 'float';
  /** Minimum allowed value */
  minimum?: number;
  /** Maximum allowed value */
  maximum?: number;
};

export type ScalarFieldBoolean = BaseScalarField<FieldDefaultBoolean> & {
  /** Field type */
  type: 'boolean';
};

export type ScalarFieldDateTime = BaseScalarField<
  FieldDefaultDateTime,
  GeneratorDateTime
> & {
  /** Field type */
  type: 'dateTime';
  /** Date/time serialization format */
  format?: FieldFormatDate;
};

export type ScalarFieldJson = BaseScalarField<FieldDefaultJson> & {
  /** Field type */
  type: 'json';
};

export type ScalarFieldEnum = BaseScalarField<FieldDefaultString> & {
  /** Field type */
  type: 'enum';
  /** Allowed enum values */
  values: string[];
};

export type ScalarField =
  | ScalarFieldString
  | ScalarFieldNumber
  | ScalarFieldBoolean
  | ScalarFieldDateTime
  | ScalarFieldJson
  | ScalarFieldEnum;

export type RelationInput = {
  /** Which operations accept this relation as input */
  type: InputType;
  /** Unique field used to match existing related records, so an inline create
   * becomes a connect-or-create. Requires `allowCreate`. Plain connect and
   * inline update actions always match related records by `id`. */
  uniqueKey?: string;
  /** Allow creating related records inline: the input additionally accepts the
   * related model's create data (objects without an `id`). */
  allowCreate?: boolean;
  /** Allow updating related records inline on parent update requests: the input
   * additionally accepts the related model's update data with a required `id`.
   * On parent create requests, objects carrying an `id` are connected instead,
   * since the database can only update relations within an update action. */
  allowUpdate?: boolean;
};

export type RelationOutput = {
  /** Which operations include this relation in output */
  type: OutputType;
  /** Nested relations to include */
  include?: { [key: string]: Omit<RelationOutput, 'count' | 'omit'> };
  /** Levels of a relation pointing back at its own model, counting the relation
   * itself as the first one: `maxDepth: 3` on a category `parent` carries three
   * ancestors. Default: `1`. */
  maxDepth?: number;
  /** Include count of related records */
  count?: boolean;
  /** Fields of the related model left out of this relation only, while its own routes keep them, i.e. the email of
   * the author of a public post: `omit: ['email', 'phone']` */
  omit?: string[];
  /** A view of the related model whose shape this relation reads, i.e. `public` (see `ModelViewConfig`) */
  view?: string;
};

export type RelationType =
  | 'oneToOne'
  | 'oneToMany'
  | 'manyToOne'
  | 'manyToMany';

export type RelationField = {
  /** Related resource model name */
  model: string;
  /** Relation cardinality between the two models:
   * `'oneToOne'` — both sides reference a single record, the owning side holds
   * a unique foreign key.
   * `'oneToMany'` — the owning side (`owner: true`) holds the foreign key and
   * references a single record, the inverse side holds a list.
   * `'manyToOne'` — the side holding the foreign key of a one-to-many relation,
   * the same as `'oneToMany'` with `owner: true`.
   * `'manyToMany'` — both sides hold lists, joined through an implicit table. */
  type: RelationType;
  /** Inverse relation field name on the related model */
  mappedBy?: string;
  /** Whether this side owns the foreign key column in the generated table.
   * Applies to `oneToOne` and `oneToMany` relations, and is implied by
   * `manyToOne`. */
  owner?: boolean;
  /** Input configuration for this relation */
  input?: RelationInput;
  /** Output configuration for this relation */
  output?: RelationOutput;
  /** Whether the requests filter by the fields of the related records: `true` for a relation never in the output
   * (`output: { type: 'none' }`), which otherwise matches by the id only, or `false` for no filter by the relation at
   * all. Default: `true` for a relation in the output. */
  filter?: boolean;
  /** Minimum number of related items required */
  minItems?: number;
  /** Relation must be provided on creation */
  required?: boolean;
  /** Delete orphaned related records on update */
  orphanRemoval?: boolean;
  /** Referential action on delete */
  onDelete?: ReferentialAction;
  /** Referential action on update */
  onUpdate?: ReferentialAction;
  /** Index the foreign key column of this relation (default `true`). Set to
   * `false` to leave it unindexed, i.e. for a rarely queried relation of a
   * write-heavy model. */
  index?: boolean;
};

export type ImageFit = 'contain' | 'cover' | 'fill' | 'inside' | 'outside';

/**
 * When the uploads of a file field are processed: `'inline'` in the upload, which answers with the processed file, or
 * `'background'` by a job of the queue, the upload answering at once with the file as uploaded and its
 * `processingStatus`.
 */
export type FileProcessingMode = 'inline' | 'background';

/** What happens to the upload a file is processed from, the same for every media type. */
export type FileOriginalConfig = {
  /** Keeps the upload as a file of its own beside the processed one, i.e. to process it again later. */
  keepOriginal?: boolean;
  /** Serves the kept upload and returns it on the file: its `originalUrl`, `originalMimeType`, `originalSizeBytes`
   * and `originalChecksum`. An upload is kept with all its metadata (EXIF, GPS, tags), so it is private by default. */
  exposeOriginal?: boolean;
};

export type ImageConfig = {
  /** Compression quality (1-100). Applies to JPEG, PNG, WebP, AVIF, and TIFF. */
  quality?: number;
  /** Exact resize width in pixels. Takes precedence over maxWidth. */
  width?: number;
  /** Exact resize height in pixels. Takes precedence over maxHeight. */
  height?: number;
  /** Maximum width in pixels. Only downscales if the image exceeds this value. */
  maxWidth?: number;
  /** Maximum height in pixels. Only downscales if the image exceeds this value. */
  maxHeight?: number;
  /** How the image should be resized to fit the provided dimensions.
   * `'inside'` (default) preserves an aspect ratio within the given dimensions.
   * Other options: `'contain'`, `'cover'`, `'fill'`, `'outside'`. */
  fit?: ImageFit;
  /** The most pixels of an upload, its width times its height. A larger one is rejected before it is decoded.
   * Default: the `image.maxPixels` config. */
  maxPixels?: number;
  /** When the images are processed, `'inline'` or `'background'`. Default: the `image.processing` config. */
  processing?: FileProcessingMode;
} & FileOriginalConfig;

export type AudioConfig = {
  /** Bitrate of a lossy format (MP3, AAC, Opus, Vorbis), bits per second or a string with a unit (`'64k'`). Only
   * lowers the bitrate of an upload. */
  bitrate?: number | string;
  /** Number of channels, `1` for mono. Only downmixes an upload with more channels. */
  channels?: number;
  /** Sample rate in Hz, i.e. `44100`. Only downsamples an upload of a higher rate. */
  sampleRate?: number;
  /** Normalizes the loudness to -16 LUFS (EBU R128). */
  normalize?: boolean;
  /** The longest audio accepted, milliseconds or a duration string (`'10m'`). A longer upload is rejected. */
  maxDuration?: number | string;
  /** Keeps the tags of the upload (title, artist, album), removed by default. A cover image is always removed. */
  keepMetadata?: boolean;
  /** When the audio is transcoded, `'inline'` or `'background'`. Default: the `audio.processing` config. */
  processing?: FileProcessingMode;
} & FileOriginalConfig;

export type VideoConfig = {
  /** The format every video is stored in: `'mp4'` (H.264 and AAC, played everywhere) or `'webm'` (VP9 and Opus).
   * Default: `'mp4'`. */
  format?: 'mp4' | 'webm';
  /** Maximum width in pixels. Only scales down a wider video, keeping its aspect ratio. */
  maxWidth?: number;
  /** Maximum height in pixels. Only scales down a taller video, keeping its aspect ratio. */
  maxHeight?: number;
  /** Maximum frame rate, i.e. `30`. Only lowers the rate of an upload. */
  fps?: number;
  /** The highest bitrate of the picture, bits per second or a string with a unit (`'2500k'`, `'4m'`). The quality is
   * constant below it. */
  bitrate?: number | string;
  /** Bitrate of the sound, bits per second or a string with a unit. Default: `'128k'`. */
  audioBitrate?: number | string;
  /** Removes the sound. */
  muted?: boolean;
  /** The longest video accepted, milliseconds or a duration string (`'10m'`). A longer upload is rejected. */
  maxDuration?: number | string;
  /** Keeps the tags of the upload (title, creation time, location), removed by default. */
  keepMetadata?: boolean;
  /** When the videos are transcoded, `'inline'` or `'background'`. Default: the `video.processing` config. */
  processing?: FileProcessingMode;
} & FileOriginalConfig;

export type FileField<T = any> = {
  /** Allowed MIME type(s) or regex pattern */
  mimeType?: string | RegExp;
  /** Storage path pattern or factory function which accepts MultipartFile data
   * and related resource arguments */
  namePattern?: string | ((file: MultipartFile, resource: T) => string);
  /** Allow multiple file uploads */
  array?: boolean;
  /** Maximum file size (bytes or human-readable string) */
  maxSize?: number | string;
  /** Maximum number of files */
  maxCount?: number;
  /** Output configuration for the file relation */
  output?: Omit<RelationOutput, 'include' | 'maxDepth' | 'omit'>;
  /** Whether the requests filter by the metadata of the files, see the `filter` of a relation */
  filter?: boolean;
  /** Files on resource delete: `'delete'` (default) or `'keep'` unserved */
  onResourceDeleted?: 'delete' | 'keep';
  /** Files on resource soft delete: `'keep'` (default) unserved or `'delete'` */
  onResourceSoftDeleted?: 'delete' | 'keep';
  /** Image compression and resizing configuration. Only applies to image files
   * (JPEG, PNG, WebP, AVIF, TIFF). GIF files are passed through unchanged. */
  image?: ImageConfig;
  /** Audio transcoding configuration. Only applies to audio files (MP3, M4A, AAC, Ogg, Opus, WebM, WAV, FLAC), written
   * in the format they are uploaded in. */
  audio?: AudioConfig;
  /** Video transcoding configuration. Only applies to video files (MP4, MOV, M4V, 3GP, WebM, MKV, AVI, MPEG), all
   * stored in the one `format` of the config. */
  video?: VideoConfig;
  /** The previous versions of the files kept with `storage.versions.enabled`: `false` keeps none for this field, an
   * object overrides the `maxCount` and `maxAge` of the config */
  versions?: false | FileVersionsConfig;
};

/** The history of the versions of the files of a file field. */
export type FileVersionsConfig = {
  /** The most versions of a file kept, the current one included, `0` for no limit */
  maxCount?: number;
  /** How long a version is kept once replaced, a duration (`30d`), empty to keep it until `maxCount` drops it */
  maxAge?: string;
};

/** The value type of a time series field. */
export type SeriesFieldType = 'float' | 'int' | 'boolean';

export type SeriesField = {
  /** Value type: `float`, `int` or `boolean` */
  type: SeriesFieldType;
  /** Minimum allowed value of a numeric field */
  minimum?: number;
  /** Maximum allowed value of a numeric field */
  maximum?: number;
  /** Description used in the generated OpenAPI schema documentation */
  description?: string;
  /** Example value used in the generated OpenAPI schema documentation */
  example?: number | boolean;
};

/**
 * How the points of a series are written: `direct` writes them in the request, `queue` sends them to the queue and a
 * worker writes them, `auto` queues them only on a durable queue (not the in-memory one).
 */
export type SeriesIngest = 'direct' | 'queue' | 'auto';

export type SeriesOptions = {
  /** Override the name of the series table */
  tableName?: string;
  /** How the points are written (default: the `timeseries.ingest` config) */
  ingest?: SeriesIngest;
  /** How long the points are kept, i.e. `90d`, overriding the retention of the store config: the policy of the
   * TimescaleDB hypertable, or the periodic delete of the `database` store. The `memory` store keeps every point */
  retention?: string;
  /** The time range of a TimescaleDB chunk, i.e. `7d` (default: the `timeseries.timescale.chunkInterval` config) */
  chunkInterval?: string;
  /** The age from which TimescaleDB compresses the chunks, i.e. `7d` (default: the
   * `timeseries.timescale.compressAfter` config) */
  compressAfter?: string;
};

export type SpatialField = {
  /** Geometry type: `point`, `multiPoint`, `lineString`, `multiLineString`, `polygon`, `multiPolygon`, or
   * `geometry` for any of them */
  type: SpatialFieldType;
  /** Field must be provided on creation, `false` to make it nullable (default: `true`) */
  required?: boolean;
  /** Exclude field from API output */
  hidden?: boolean;
  /** Index the field for the spatial queries (default: `true`) */
  index?: boolean;
  /** Description used in the generated OpenAPI schema documentation */
  description?: string;
  /** Example value used in the generated OpenAPI schema documentation */
  example?: GeoGeometry;
};

/** The name of a model field: one of the fields the model declares, its id, or one of its audit fields. */
export type ModelFieldName<F extends string = string> =
  | F
  | 'id'
  | keyof AuditFields
  | 'deletedAt'
  | 'deletedById';

export type OperationConfig<F extends string = string> = {
  /** Fields to exclude from the operation */
  omit?: ModelFieldName<F>[];
  /** Fields to include exclusively */
  pick?: ModelFieldName<F>[];
};

/** A way an update writes a field: `set` its value, or `increment` or `decrement` it atomically by a number. */
export type WriteOperation = 'set' | 'increment' | 'decrement';

/** The fields of an update and the operations each one accepts. */
export type UpdateOperationConfig<F extends string = string> =
  OperationConfig<F> & {
    /** The operations a numeric field accepts, i.e. `{ viewCount: ['increment'] }`, written in an update as
     * `{ viewCount: { increment: 1 } }`; a field left out accepts `set` only, its value */
    operations?: Partial<Record<F, WriteOperation[]>>;
  };

/**
 * A named view of a model: a static projection reading and writing fewer fields, for one audience. Its schemas are
 * those of the model narrowed (`PostPublic`, `PostPublicSingle`, ...), and the routes, policies, relations, MCP tools
 * and resource events bind to it by its name. A view only removes fields, never adds them.
 *
 * @example
 * views: {
 *   public: { read: { omit: ['status'], audit: false }, write: { pick: ['viewCount'], operations: { viewCount: ['increment'] } } }
 * }
 */
export type ModelViewConfig<F extends string = string> = {
  /** The fields it reads, within the `read` of the model; `audit: false` leaves the audit fields out */
  read?: OperationConfig<F> & { audit?: boolean };
  /** The fields it writes, within the `create` and `update` of the model, and their write operations */
  write?: UpdateOperationConfig<F>;
};

export type VirtualInput<T = any> = {
  /** Which operations accept this virtual field */
  type?: InputType;
  /** Static value or factory function */
  value?:
    | PrimitiveType
    | ObjectType
    | ((resource: T) => PrimitiveType | ObjectType);
};

export type VirtualOutput<T = any> = {
  /** Which operations expose this virtual field */
  type?: OutputType;
  /** Static value or factory function */
  value?:
    | PrimitiveType
    | ObjectType
    | ((resource: T) => PrimitiveType | ObjectType);
};

export type VirtualField<T = any> = ScalarField & {
  /** Input behavior for this virtual field */
  input?: VirtualInput<T>;
  /** Output behavior for this virtual field */
  output?: VirtualOutput<T>;
};

export type ExportField<T = any> = {
  /** Column header in the exported file */
  headerName?: string;
  /** Exclude this field from exports */
  exclude?: boolean;
  /** Transform the value for export output */
  mapValue?: string | ((value: T) => string);
};

export type ExportRelations = {
  [key: string]: ExportField;
};

type Disallow<K extends PropertyKey> = {
  [P in K]?: never;
};

type FieldConfig<T, K extends string = string> = {
  [key in K]: T;
} & Disallow<keyof AuditFields | 'id'>;

/** A relation to a registered model, suggesting the relations of that model as its inverse field. Any other name is
 * accepted too, naming the inverse field generated for a single-sided relation. */
type RegisteredRelationField = {
  [N in RegisteredModel]: Omit<RelationField, 'model' | 'mappedBy'> & {
    model: N;
    mappedBy?:
      | RegistryType<N, 'relations', string>
      | (string & Record<never, never>);
  };
}[RegisteredModel];

/** A relation field, typed by the registered models once the types are generated. */
export type ModelRelationField = [RegisteredModel] extends [never]
  ? RelationField
  : RegisteredRelationField;

export type ScalarConfig<K extends string = string> = FieldConfig<
  ScalarField,
  K
>;

export type RelationConfig<K extends string = string> = FieldConfig<
  ModelRelationField,
  K
>;

export type FilesConfig<K extends string = string> = FieldConfig<FileField, K>;

export type VirtualConfig<K extends string = string> = FieldConfig<
  VirtualField,
  K
>;

export type ExportConfig = FieldConfig<ExportField | ExportRelations>;

/** The spatial fields of a model, keyed by their names. */
export type SpatialConfig<K extends string = string> = FieldConfig<
  SpatialField,
  K
>;

/** The series fields of a model, keyed by their names. The point time and the resource id are named `time` and
 * `resourceId`, so no field takes these names. */
export type SeriesConfig<K extends string = string> = {
  [key in K]: SeriesField;
} & Disallow<'time' | 'resourceId'>;

/** Indexed field name, optionally prefixed with `-` for descending or `+` for
 * ascending sort order (e.g. `-createdAt`). Without a prefix, the database
 * default order is used. */
export type IndexField = string;

/** The access method of a PostgreSQL index. */
export type IndexType = 'btree' | 'hash' | 'gin' | 'gist' | 'brin' | 'spgist';

/**
 * An index with options: the fields or a SQL expression it indexes, its type and operator class (PostgreSQL), and the
 * condition of a partial index (PostgreSQL, SQLite, SQL Server).
 *
 * @example
 * index: [
 *   { fields: ['title'], type: 'gin', ops: 'gin_trgm_ops' },
 *   { fields: ['publishedAt'], where: `"status" = 'Published'` },
 *   { expression: 'lower("email")', name: 'User_email_lower_idx' }
 * ]
 */
export type IndexDefinition = {
  /** The indexed fields, prefixed with `-` or `+` for their order */
  fields?: IndexField[];
  /** A SQL expression indexed instead of the fields, created by a generated SQL migration (PostgreSQL, SQLite) */
  expression?: string;
  /** The access method, PostgreSQL only (default: `btree`) */
  type?: IndexType;
  /** The operator class of every field, PostgreSQL only, i.e. `gin_trgm_ops` */
  ops?: string;
  /** The SQL condition of a partial index, i.e. `"deletedAt" IS NULL` */
  where?: string;
  /** The name of the index in the database */
  name?: string;
};

export type IndexConfig = (IndexField | IndexField[] | IndexDefinition)[];

/**
 * A column the database computes from the other columns of the record (`GENERATED ALWAYS AS (...) STORED`), i.e. the
 * `tsvector` of a full-text search, PostgreSQL only. It never reaches the API, its filters or its types: raw SQL and
 * the indexes read it. A SQL migration of `weaver generate` adds it, and the Prisma schema declares it with the
 * expression as the database renders it, read back by `weaver generate`, so Prisma never drops it.
 */
export type GeneratedColumn = {
  /** The type of the column, i.e. `tsvector` */
  dbType: string;
  /** The SQL expression computing it, i.e. `to_tsvector('simple', coalesce("title", ''))` */
  expression: string;
};

export type Model = {
  /** Custom model name */
  name: string;
  /** custom model schema */
  schema: TObject;
};

/**
 * The configuration of a resource model. The type parameters are the names of its scalar, relation, file, virtual and
 * spatial fields, inferred from the configuration, along with the names of the fields a factory adds to them (`E`), which
 * type the field names of the `read`, `create`, and `update` options.
 */
export type ResourceModelConfig<
  S extends string = string,
  R extends string = string,
  F extends string = string,
  V extends string = string,
  E extends string = never,
  G extends string = string
> = {
  /** Resource model name used for code generation, routing, and security policy
   * rules. Should be in PascalCase (e.g., MyModel) */
  name: string;
  /** Override the database table name */
  tableName?: string;
  /** Emit generated TypeScript types for this model */
  generateTypes?: boolean;
  /** Emit generated Prisma schema for this model */
  generateSchema?: boolean;
  /** Primary key configuration */
  id?: IdField;
  /** Audit timestamp/author fields to enable */
  audit?: AuditFields;
  /** Scalar field definitions */
  scalars?: ScalarConfig<S>;
  /** Relation field definitions */
  relations?: RelationConfig<R>;
  /** File field definitions */
  files?: FilesConfig<F>;
  /** Spatial field definitions, holding GeoJSON geometries queried with the spatial filter operators (see `spatial`) */
  spatial?: SpatialConfig<G>;
  /** Time series field definitions, their points stored apart from the records of the model (see `timeseries`) */
  series?: SeriesConfig;
  /** Options of the time series of the model */
  seriesOptions?: SeriesOptions;
  /** Field restrictions for read operations */
  read?: OperationConfig<NoInfer<S | R | F | V | G | E>>;
  /** Field restrictions for create operations */
  create?: OperationConfig<NoInfer<S | R | F | V | G | E>>;
  /** Field restrictions for update operations, and the operations of the numeric fields (`increment`, `decrement`) */
  update?: UpdateOperationConfig<NoInfer<S | R | F | V | G | E>>;
  /** Virtual (computed) field definitions */
  virtual?: VirtualConfig<V>;
  /** Export field definitions */
  export?: ExportConfig;
  /** Database index definitions. Foreign key columns are indexed
   * automatically unless an index or unique constraint already leads with
   * them. */
  index?: IndexConfig;
  /** Named views of the model, each a narrower projection for one audience (see `ModelViewConfig`) */
  views?: Record<string, ModelViewConfig<NoInfer<S | R | F | V | G | E>>>;
  /** Columns computed by the database, never part of the API (see `GeneratedColumn`) */
  generatedColumns?: Record<string, GeneratedColumn>;
  /** Unique constraint definitions, in the same shape as `index`. Use the
   * `unique` option of a scalar for a single-field constraint. */
  unique?: IndexConfig;
  /** Mark deleted records with the `deletedAt` and `deletedById` columns
   * instead of removing them. Soft deleted records are hidden from every read,
   * and the relations cascading on delete are soft deleted with them. Their
   * files follow the `onResourceSoftDeleted` option of each file field. With
   * `purgeAfter`, the `softDeletePurge` maintenance job removes the records
   * deleted longer ago */
  softDelete?: boolean | SoftDeleteConfig;
  /** Whether the records belong to a tenant, with `tenancy.enabled`: the model gets the `tenantId` column, set from the
   * user creating a record, and every request reads and writes the records of the tenant of its user only. Default:
   * `true` for a model of the application, `false` for one of a module. Ignored while the tenancy is off */
  tenant?: boolean;
};

/** The soft delete of a model, its records removed for good once deleted for `purgeAfter`. */
export type SoftDeleteConfig = {
  /** How long a soft deleted record is kept before the `softDeletePurge` maintenance job removes it, milliseconds or a
   * duration string (`'30d'`). Default: kept */
  purgeAfter?: number | string;
};

/** What `extendModel` adds to or changes on a model defined elsewhere, i.e. a framework or module model: new fields
 * (optional or with a default) and the options of existing ones, indexes, the operation and export configs, and
 * whether its records belong to a tenant. */
export type ModelExtensionConfig = Pick<
  ResourceModelConfig,
  | 'scalars'
  | 'relations'
  | 'files'
  | 'virtual'
  | 'spatial'
  | 'series'
  | 'index'
  | 'unique'
  | 'read'
  | 'create'
  | 'update'
  | 'export'
  | 'tenant'
>;
