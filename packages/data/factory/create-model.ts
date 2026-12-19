import { TObject, TProperties, TSchema, Type } from 'typebox';
import {
  FieldType,
  AnyJson,
  AuditFields,
  callerSource,
  capitalize,
  Composite,
  ConfigurationError,
  countFieldName,
  createLogger,
  distanceFieldName,
  ErrorCode,
  FileField,
  GEO_FIELD_GEOMETRIES,
  hasSoftDelete,
  IdField,
  InputType,
  isNumber,
  isPlainObject,
  isRelationArray,
  isResourceAuthModel,
  ModelViewConfig,
  Nullable,
  OperationConfig,
  OutputType,
  parseDurationSeconds,
  pickProperties,
  RelationConfig,
  RelationField,
  RESOURCE_MODEL_EXTEND,
  RESOURCE_MODEL_RELINK,
  RESOURCE_MODEL_TYPE,
  RESOURCE_NAME,
  RESOURCE_SOURCE,
  RESOURCE_TYPE,
  ResourceMarks,
  ResourceModel,
  ResourceModelConfig,
  ScalarField,
  schemaNode,
  SchemaNode,
  SeriesConfig,
  softDeletePurgeAfter,
  spatialColumns,
  SpatialConfig,
  StringDate,
  StringEnum,
  VirtualConfig,
  WriteOperation,
  ResourceDefinitionOptions
} from '@appweaver/common';
import { context } from '@appweaver/core/internal';
import { define } from '@appweaver/core';
import {
  auditSchema as buildAuditFieldsSchema,
  idSchema as buildIdSchema,
  idValueSchema
} from '../resource/model-schema';
import { spatialFieldSchema } from '../spatial/spatial-schema';
import { operationIncludes } from '../utils/model-util';
import {
  hasTenant,
  TENANT_MODEL,
  TENANT_RELATION
} from '../tenancy/tenant-scope';

const logger = createLogger('resource');

/**
 * Creates a resource model from its configuration and defines it in the application context. The names of the
 * declared fields are inferred from the configuration, so the `read`, `create`, and `update` options only accept
 * existing fields.
 *
 * @param {ResourceModelConfig} config - The model configuration.
 * @param {ResourceDefinitionOptions} [options] - `override`: replace a model already defined under the same name, instead of failing.
 * @return {ResourceModel} The created resource model.
 */
export function createModel<
  S extends string,
  R extends string,
  F extends string,
  V extends string,
  G extends string
>(
  modelConfig: ResourceModelConfig<S, R, F, V, never, G>,
  options: ResourceDefinitionOptions = {}
): ResourceModel {
  let config = normalizeRelations(withTenantRelation(modelConfig));
  validateModelConfig(config);
  const resourceModel = buildModelWithViews(config);
  resourceModel[RESOURCE_SOURCE] = callerSource(createModel);

  logger.debug({ modelName: resourceModel.name }, 'Created resource model');

  define(resourceModel, undefined, options.override ? 'override' : undefined);

  // The relation inputs and audit fields reference the primary key of another
  // model, which may not be loaded yet. Loaders call this hook once every model
  // is registered, so those references resolve against their final id type.
  resourceModel[RESOURCE_MODEL_RELINK] = () => {
    Object.assign(resourceModel, buildModelWithViews(config));
  };
  // An extension of extendModel, merged into the config before the models are linked
  resourceModel[RESOURCE_MODEL_EXTEND] = (
    merge: (base: ResourceModelConfig) => ResourceModelConfig
  ) => {
    config = normalizeRelations(withTenantRelation(merge(config)));
    validateModelConfig(config);
    Object.assign(resourceModel, buildModelWithViews(config));
  };

  return resourceModel;
}

/** The model and the models of its views, the narrower schemas of each view built like those of the model. */
function buildModelWithViews(config: ResourceModelConfig): ResourceModel {
  const model = buildModel(config);
  const views = Object.entries(config.views ?? {});
  if (views.length > 0) {
    model.views = Object.fromEntries(
      views.map(([view, viewConfig]) => {
        const viewModel = buildModel(viewModelConfig(config, view, viewConfig));
        viewModel.view = view;
        return [view, viewModel];
      })
    );
  }
  return model;
}

/**
 * The config of the model of a view, `<Model><View>`: the fields the view reads picked from those the model reads,
 * the ones it writes from those the model creates and updates, its relations and files narrowed the same way.
 */
function viewModelConfig(
  config: ResourceModelConfig,
  view: string,
  viewConfig: ModelViewConfig
): ResourceModelConfig {
  const auditFields = [
    ...Object.entries({
      updatedAt: true,
      createdAt: true,
      createdById: true,
      ...(config.audit ?? {})
    })
      .filter(([, included]) => included)
      .map(([name]) => name),
    ...(hasTenant(config) ? ['tenantId'] : [])
  ];
  const fields = [
    'id',
    ...Object.keys(config.scalars ?? {}),
    ...Object.keys(config.relations ?? {}),
    ...Object.keys(config.files ?? {}),
    ...Object.keys(config.virtual ?? {}),
    ...Object.keys(config.spatial ?? {}),
    ...auditFields
  ];
  const narrow = (
    names: string[],
    operation: OperationConfig | undefined,
    part: string
  ) => {
    for (const name of [
      ...(operation?.pick ?? []),
      ...(operation?.omit ?? [])
    ]) {
      if (!fields.includes(name)) {
        throw new ConfigurationError(
          ErrorCode.ConfigurationInvalid,
          `The ${part} of the view '${view}' of ${config.name} names '${name}', not a field of the model`
        );
      }
    }
    return names.filter(
      (name) =>
        (!operation?.pick || operation.pick.includes(name)) &&
        !operation?.omit?.includes(name)
    );
  };

  const readable = narrow(
    narrow(fields, config.read, 'read'),
    viewConfig.read,
    'read'
  ).filter(
    (name) => viewConfig.read?.audit !== false || !auditFields.includes(name)
  );
  const creatable = narrow(
    narrow(fields, config.create, 'create'),
    viewConfig.write,
    'write'
  );
  const updatable = narrow(
    narrow(fields, config.update, 'update'),
    viewConfig.write,
    'write'
  );
  validateViewWriteOperations(
    config,
    view,
    viewConfig.write?.operations ?? {},
    updatable
  );
  const operations = {
    ...(config.update?.operations ?? {}),
    ...(viewConfig.write?.operations ?? {})
  } as Record<string, WriteOperation[]>;

  const relations = Object.fromEntries(
    Object.entries(config.relations ?? {})
      .filter(
        ([name]) =>
          readable.includes(name) ||
          creatable.includes(name) ||
          updatable.includes(name)
      )
      .map(([name, relation]) => [
        name,
        {
          ...relation,
          ...(readable.includes(name)
            ? {}
            : { output: { ...relation.output, type: 'none' as const } }),
          ...(creatable.includes(name) || updatable.includes(name)
            ? {}
            : { input: { ...relation.input, type: 'none' as const } })
        }
      ])
  );
  const files = Object.fromEntries(
    Object.entries(config.files ?? {}).filter(([name]) =>
      readable.includes(name)
    )
  );

  return {
    ...config,
    name: `${capitalize(config.name)}${capitalize(view)}`,
    views: undefined,
    relations,
    files,
    read: { pick: readable },
    create: { pick: creatable },
    update: {
      pick: updatable,
      operations: Object.fromEntries(
        Object.entries(operations).filter(([name]) => updatable.includes(name))
      )
    }
  };
}

function validateModelConfig(config: ResourceModelConfig): void {
  validateScalarTypes(config);
  validateSeries(config);
  validateGeo(config);
  validateFileVersions(config);
  validateWriteOperations(config);
  validateSoftDelete(config);
}

/**
 * Adds the relation to its tenant to a model whose records belong to one, unless the model declares a `tenant`
 * relation of its own, and removes it from a model whose records belong to none anymore (an extension).
 */
function withTenantRelation(config: ResourceModelConfig): ResourceModelConfig {
  const relations: RelationConfig = { ...config.relations };
  const declared = relations.tenant;

  if (hasTenant(config)) {
    if (declared) {
      return config;
    }
    relations.tenant = TENANT_RELATION;
    return { ...config, relations };
  }
  if (declared !== TENANT_RELATION) {
    return config;
  }
  delete relations.tenant;
  return { ...config, relations };
}

/**
 * Replaces every `manyToOne` relation with the `oneToMany` relation it stands for, owning the foreign key, so the
 * rest of the framework handles a single form.
 *
 * @throws {Error} If a `manyToOne` relation is declared with `owner: false`.
 */
function normalizeRelations(config: ResourceModelConfig): ResourceModelConfig {
  if (!config.relations) {
    return config;
  }

  const relations: RelationConfig = {};
  for (const [field, relation] of Object.entries(config.relations)) {
    if (relation.type !== 'manyToOne') {
      relations[field] = relation;
      continue;
    }

    if (relation.owner === false) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `Relation '${config.name}.${field}' of type 'manyToOne' holds the foreign key, so it cannot set 'owner: false'`
      );
    }

    relations[field] = { ...relation, type: 'oneToMany', owner: true };
  }

  return { ...config, relations };
}

const SCALAR_TYPES: FieldType[] = [
  'string',
  'int',
  'bigInt',
  'float',
  'boolean',
  'dateTime',
  'json',
  'enum'
];

/**
 * Checks the type of every scalar of a model, so a misspelled one (`integer`) fails with its name.
 *
 * @throws {ConfigurationError} For a scalar of an unknown type.
 */
function validateScalarTypes(config: ResourceModelConfig): void {
  for (const [field, scalar] of Object.entries(config.scalars ?? {})) {
    if (!SCALAR_TYPES.includes(scalar.type)) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `Scalar '${config.name}.${field}' has the unknown type '${scalar.type}', one of ${SCALAR_TYPES.join(', ')}`
      );
    }
  }
}

const SERIES_RESERVED_NAMES = ['time', 'resourceId'];
const SERIES_TYPES = ['float', 'int', 'boolean'];
const SERIES_INGESTS = ['direct', 'queue', 'auto'];

/**
 * Checks the series of a model: the types of its fields, names leaving the `time` and `resourceId` of a point free,
 * and the durations and the ingest of its options.
 *
 * @throws {ConfigurationError} For a series field with a reserved name or an unknown type, or an invalid option.
 */
function validateSeries(config: ResourceModelConfig): void {
  for (const [field, series] of Object.entries(config.series ?? {})) {
    if (SERIES_RESERVED_NAMES.includes(field) || !/^[A-Za-z]\w*$/.test(field)) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `Series field '${config.name}.${field}' must be an identifier other than ${SERIES_RESERVED_NAMES.join(' and ')}`
      );
    }
    if (!SERIES_TYPES.includes(series.type)) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `Series field '${config.name}.${field}' has the type '${series.type}', not one of ${SERIES_TYPES.join(', ')}`
      );
    }
  }

  const options = config.seriesOptions ?? {};
  for (const option of [
    'retention',
    'chunkInterval',
    'compressAfter'
  ] as const) {
    const duration = options[option];
    if (duration === undefined) {
      continue;
    }
    const seconds = parseDurationSeconds(duration);
    if (!seconds || !Number.isInteger(seconds)) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `Series option '${config.name}.${option}' is '${duration}', not a duration of whole seconds, i.e. 30d`
      );
    }
  }
  if (options.ingest && !SERIES_INGESTS.includes(options.ingest)) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `Series option '${config.name}.ingest' is '${options.ingest}', not one of ${SERIES_INGESTS.join(', ')}`
    );
  }
}

/**
 * Checks the `purgeAfter` of the soft delete of a model, a duration.
 *
 * @throws {ConfigurationError} For a `purgeAfter` that is not a duration.
 */
function validateSoftDelete(config: ResourceModelConfig): void {
  const purgeAfter =
    typeof config.softDelete === 'object'
      ? config.softDelete.purgeAfter
      : undefined;
  if (purgeAfter !== undefined && softDeletePurgeAfter(config) === undefined) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `Soft delete of '${config.name}' has the purgeAfter '${purgeAfter}', not a duration, i.e. 30d`
    );
  }
}

/**
 * Checks the `versions` of the file fields of a model: a `maxCount` of zero or more, and a `maxAge` duration.
 *
 * @throws {ConfigurationError} For an invalid `maxCount` or `maxAge`.
 */
function validateFileVersions(config: ResourceModelConfig): void {
  for (const [field, file] of Object.entries(config.files ?? {})) {
    const { maxCount, maxAge } = file.versions || {};
    if (
      maxCount !== undefined &&
      (!Number.isInteger(maxCount) || maxCount < 0)
    ) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `File versions of '${config.name}.${field}' have the maxCount ${maxCount}, not a whole number of 0 or more`
      );
    }
    if (maxAge && !parseDurationSeconds(maxAge)) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `File versions of '${config.name}.${field}' have the maxAge '${maxAge}', not a duration, i.e. 30d`
      );
    }
  }
}

/**
 * Checks the spatial fields of a model: their types, and names taken by no other field of the model, nor by the columns
 * the field keeps beside its own (`<field>MinLng`, `<field>Geom`, ...) and its distance (`<field>Distance`).
 *
 * @throws {ConfigurationError} For a spatial field with an unknown type or a name taken by another field.
 */
function validateGeo(config: ResourceModelConfig): void {
  const taken = new Set([
    'id',
    ...Object.keys(config.scalars ?? {}),
    ...Object.keys(config.relations ?? {}),
    ...Object.keys(config.files ?? {}),
    ...Object.keys(config.virtual ?? {})
  ]);
  const geoFields = Object.keys(config.spatial ?? {});

  for (const [field, geo] of Object.entries(config.spatial ?? {})) {
    if (!GEO_FIELD_GEOMETRIES[geo?.type]) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `Spatial field '${config.name}.${field}' has the type '${geo?.type}', not one of ${Object.keys(GEO_FIELD_GEOMETRIES).join(', ')}`
      );
    }
    const names = [
      field,
      ...Object.values(spatialColumns(field)),
      distanceFieldName(field)
    ];
    const conflict = names.find(
      (name) => taken.has(name) || (name !== field && geoFields.includes(name))
    );
    if (conflict || !/^[A-Za-z]\w*$/.test(field)) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `Spatial field '${config.name}.${field}' must be an identifier taken by no other field` +
          (conflict ? `, but '${conflict}' is another field of the model` : '')
      );
    }
  }
}

/**
 * The spatial fields of a model, as their input values, or as their output ones, each field followed by its distance from
 * the point of its `_near` filter, which a query filtering by it returns.
 */
function buildSpatialSchema(
  spatial: SpatialConfig = {},
  input: boolean = false
): TObject {
  const properties: Record<string, TSchema> = {};
  for (const [name, field] of Object.entries(spatial)) {
    properties[name] = spatialFieldSchema(field, input);
    if (!input && !field.hidden) {
      properties[distanceFieldName(name)] = Type.Optional(
        Type.Number({
          minimum: 0,
          description: `Distance of ${name} in meters from the point of its _near filter`
        })
      );
    }
  }
  return Type.Object(properties);
}

/** The read restrictions of a model, the distance of a spatial field left out or picked with its field. */
function readOperationConfig(
  config: ResourceModelConfig
): OperationConfig | undefined {
  const withDistances = (fields?: string[]) =>
    fields?.flatMap((field) =>
      config.spatial?.[field] ? [field, distanceFieldName(field)] : [field]
    );
  return (
    config.read && {
      omit: withDistances(config.read.omit),
      pick: withDistances(config.read.pick)
    }
  );
}

/** The values of the series fields, each optional and nullable, a null leaving the stored value unchanged. */
function buildSeriesModel(series?: SeriesConfig): TObject {
  const properties: Record<string, TSchema> = {};

  for (const [name, field] of Object.entries(series ?? {})) {
    const options = pickProperties(field, [
      'minimum',
      'maximum',
      'description',
      'example'
    ]);
    const schema =
      field.type === 'boolean'
        ? Type.Boolean(pickProperties(field, ['description', 'example']))
        : field.type === 'int'
          ? Type.Integer(options)
          : Type.Number(options);
    properties[name] = Type.Optional(Nullable(schema));
  }

  return Type.Object(properties);
}

function buildModel(config: ResourceModelConfig): ResourceModel {
  const name = capitalize(config.name);

  const idSchema = buildIdSchema(config?.id);
  const auditSchema = buildAuditSchema(
    config?.audit,
    hasSoftDelete(config),
    hasTenant(config)
  );
  const scalarsSchema = buildScalarsSchema(config?.scalars);
  const virtualSchema = buildScalarsSchema(config?.virtual);
  const filesSchema = buildFilesSchema(config?.files);
  const relationsSchema = buildRelationsSchema(config?.relations);
  const geoSchema = buildSpatialSchema(config?.spatial);
  const geoInputSchema = buildSpatialSchema(config?.spatial, true);

  const readModel = Composite(
    [
      idSchema,
      scalarsSchema,
      geoSchema,
      virtualSchema,
      relationsSchema,
      filesSchema,
      auditSchema
    ],
    {
      $id: name
    }
  );

  const virtualModel = Composite([virtualSchema], {
    $id: `${name}Virtual`
  });
  const relationsModel = Composite([relationsSchema], {
    $id: `${name}Relations`
  });
  const filesModel = Composite([filesSchema], { $id: `${name}Files` });

  const baseReadModel = omitOrPickScalars(
    Composite([idSchema, scalarsSchema, geoSchema, virtualSchema, auditSchema]),
    readOperationConfig(config)
  );

  const createModel = omitOrPickScalars(
    resolveDefaultScalars(
      Composite([scalarsSchema, geoInputSchema, virtualSchema]),
      config
    ),
    config.create
  );

  const updateModel = withWriteOperations(
    omitOrPickScalars(
      resolveDefaultScalars(
        Type.Partial(Composite([scalarsSchema, geoInputSchema, virtualSchema])),
        config
      ),
      config.update
    ),
    config
  );

  // The fields of an update, its scalars required the same way as on a
  // create, since a replacement carries the whole stored state of the
  // resource. The virtual fields are no part of it, so they stay optional
  const replaceModel = withoutUnsetFields(
    omitOrPickScalars(
      resolveDefaultScalars(
        Composite([scalarsSchema, geoInputSchema, Type.Partial(virtualSchema)]),
        config
      ),
      config.update
    ),
    config
  );

  const { readOneModel, readManyModel } = buildOutputModels(
    baseReadModel,
    relationsModel,
    filesModel,
    config
  );
  const readOneNullableModel = buildNullableOutputModel(name);
  const {
    createOneModel,
    updateOneModel,
    replaceOneModel,
    relationCreateModel,
    relationUpdateModel
  } = buildInputModels(
    createModel,
    updateModel,
    replaceModel,
    relationsModel,
    idSchema,
    config
  );
  const { fileUploadModel, fileDeleteModel, fileVersionDeleteModel } =
    buildFileInputModels(config);
  const seriesModel = buildSeriesModel(config.series);

  const resourceModel: ResourceModel = {
    name,
    config: config,
    idModel: idSchema,
    readModel,
    createModel,
    updateModel,
    relationsModel,
    filesModel,
    virtualModel,
    readOneModel,
    readManyModel,
    readOneNullableModel,
    createOneModel,
    updateOneModel,
    replaceOneModel,
    relationCreateModel,
    relationUpdateModel,
    fileUploadModel,
    fileDeleteModel,
    fileVersionDeleteModel,
    seriesModel
  };

  for (const value of Object.values(resourceModel)) {
    if (isPlainObject(value)) {
      (value as ResourceMarks)[RESOURCE_NAME] = name;
    }
  }

  resourceModel[RESOURCE_NAME] = name;
  resourceModel[RESOURCE_TYPE] = RESOURCE_MODEL_TYPE;

  return resourceModel;
}

function referencedIdField(modelName?: string): IdField | undefined {
  if (!modelName) {
    return undefined;
  }
  return context.resource.models.get(capitalize(modelName))?.config?.id;
}

function authModel(): ResourceModel | undefined {
  for (const model of context.resource.models.values()) {
    if (isResourceAuthModel(model)) {
      return model;
    }
  }
}

function authIdField(): IdField | undefined {
  return authModel()?.config?.id;
}

function buildAuditSchema(
  audit: AuditFields = {},
  softDelete: boolean = false,
  tenant: boolean = false
): TObject {
  const defaultAudit: AuditFields = {
    updatedAt: true,
    createdAt: true,
    createdById: true
  };
  const mergedAudit = { ...defaultAudit, ...audit };

  const fields: string[] = [];

  for (const [name, included] of Object.entries(mergedAudit)) {
    if (included) {
      fields.push(name);
    }
  }

  const pickedSchema = Type.Pick(buildAuditFieldsSchema(authIdField()), fields);
  // The tenant of a record is read with it, so the events of a record are matched to the tenant of a subscriber
  const auditSchema = tenant
    ? Type.Object({
        ...pickedSchema.properties,
        tenantId: Nullable(idValueSchema(referencedIdField(TENANT_MODEL)))
      })
    : pickedSchema;
  if (!softDelete) {
    return auditSchema;
  }

  // The soft delete columns are typed on the model, but hidden like any hidden
  // field, so no request or response carries them
  return Type.Object({
    ...auditSchema.properties,
    deletedAt: Nullable(StringDate({ hidden: true })),
    ...(authModel()
      ? {
          deletedById: Nullable({
            ...idValueSchema(authIdField()),
            hidden: true
          })
        }
      : {})
  });
}

function buildScalarsSchema(fields: Record<string, ScalarField> = {}): TObject {
  const properties: Record<string, TSchema> = {};

  for (const [name, field] of Object.entries(fields)) {
    properties[name] = buildScalarSchema(field);
  }

  return Type.Object(properties);
}

function buildScalarSchema(field: ScalarField): TSchema {
  let fieldType: TSchema;

  switch (field.type) {
    case 'string':
      fieldType = Type.String(
        pickProperties(field, [
          'minLength',
          'maxLength',
          'format',
          'pattern',
          'hidden',
          'example'
        ])
      );
      break;
    case 'int':
    case 'bigInt':
      fieldType = Type.Integer(
        pickProperties(field, ['minimum', 'maximum', 'hidden', 'example'])
      );
      break;
    case 'float':
      fieldType = Type.Number(
        pickProperties(field, ['minimum', 'maximum', 'hidden', 'example'])
      );
      break;
    case 'boolean':
      fieldType = Type.Boolean(pickProperties(field, ['hidden', 'example']));
      break;
    case 'dateTime':
      fieldType = StringDate(
        pickProperties(field, ['format', 'hidden', 'example'])
      );
      break;
    case 'json':
      fieldType = AnyJson(pickProperties(field, ['hidden', 'example']));
      break;
    case 'enum':
      fieldType = StringEnum(
        field.values ?? [],
        pickProperties(field, ['hidden', 'example'])
      );
      break;
  }

  if (field.array === true) {
    fieldType = Type.Array(fieldType);
  }

  if (field.required === false) {
    fieldType = Nullable(fieldType);
  }

  return fieldType;
}

const WRITE_OPERATIONS: WriteOperation[] = ['set', 'increment', 'decrement'];
const NUMERIC_TYPES = ['int', 'bigInt', 'float'];

/**
 * Checks the `update.operations` of a model: each one names a numeric scalar of the update input, with known
 * operations.
 *
 * @throws {ConfigurationError} For an operation of a field that is not a numeric scalar of the update input.
 */
function validateWriteOperations(config: ResourceModelConfig): void {
  checkWriteOperations(
    config,
    config.update?.operations ?? {},
    (name) =>
      config.update?.pick
        ? config.update.pick.includes(name)
        : !config.update?.omit?.includes(name),
    (name) => `The update operations of '${capitalize(config.name)}.${name}'`
  );
}

/**
 * Checks the `write.operations` of a view like those of the model, each one naming a field the view writes, and
 * within the operations the model allows the field, so a view never lifts one of them (`set` of a field the model
 * only increments).
 *
 * @throws {ConfigurationError} For an operation the model would refuse, or of a field the view does not write.
 */
function validateViewWriteOperations(
  config: ResourceModelConfig,
  view: string,
  operations: Record<string, WriteOperation[] | undefined>,
  updatable: string[]
): void {
  const label = (name: string) =>
    `The write operations of '${capitalize(config.name)}.${name}' in the view '${view}'`;
  checkWriteOperations(
    config,
    operations,
    (name) => updatable.includes(name),
    label
  );
  for (const [name, ops] of Object.entries(operations)) {
    const allowed = config.update?.operations?.[name];
    const lifted = allowed
      ? (ops ?? []).filter((op) => !allowed.includes(op))
      : [];
    if (lifted.length > 0) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `${label(name)} must be among the update operations of the model (${allowed!.join(', ')}), not ${lifted.join(', ')}`
      );
    }
  }
}

function checkWriteOperations(
  config: ResourceModelConfig,
  operations: Record<string, WriteOperation[] | undefined>,
  writable: (name: string) => boolean,
  label: (name: string) => string
): void {
  for (const [name, ops] of Object.entries(operations)) {
    const field = config.scalars?.[name];
    if (!field || !NUMERIC_TYPES.includes(field.type) || field.array) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `${label(name)} need a numeric scalar field (int, bigInt or float)`
      );
    }
    if (!writable(name)) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `${label(name)} need the field in the update input`
      );
    }
    const unknown = (ops ?? []).filter((op) => !WRITE_OPERATIONS.includes(op));
    if (!ops?.length || unknown.length > 0) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `${label(name)} must be a non-empty list of ${WRITE_OPERATIONS.join(', ')}`
      );
    }
  }
}

/**
 * Replaces the schema of every field with `update.operations` by the operations it accepts: its value for `set`, and
 * `{ increment: n }` or `{ decrement: n }` with a positive number, at most the range of the field (see `amountMaximum`).
 */
function withWriteOperations(
  type: TObject,
  config: ResourceModelConfig
): TObject {
  for (const [name, ops] of Object.entries(config.update?.operations ?? {}) as [
    string,
    WriteOperation[]
  ][]) {
    const field = type.properties[name];
    if (!field) {
      continue;
    }
    const scalar = config.scalars?.[name];
    const maximum = amountMaximum(scalar);
    const amount =
      scalar?.type === 'float'
        ? Type.Number({ exclusiveMinimum: 0, maximum })
        : Type.Integer({ minimum: 1, maximum });
    const variants: TSchema[] = ops.map((op) =>
      op === 'set'
        ? // The value itself, not optional inside the union
          Type.Required(Type.Object({ value: field })).properties.value
        : Type.Object({ [op]: amount }, { additionalProperties: false })
    );
    type.properties[name] = Type.Optional(
      variants.length === 1 ? variants[0] : Type.Union(variants)
    );
  }
  return type;
}

/** The largest amount of an increment or a decrement: the range of the field when it declares one, else its type. */
function amountMaximum(scalar?: ScalarField): number {
  const bound =
    scalar?.type === 'int'
      ? 2147483647
      : scalar?.type === 'bigInt'
        ? Number.MAX_SAFE_INTEGER
        : Number.MAX_VALUE;
  const { minimum, maximum } = (scalar ?? {}) as {
    minimum?: number;
    maximum?: number;
  };
  return isNumber(minimum) && isNumber(maximum)
    ? Math.min(bound, maximum - minimum)
    : bound;
}

/** Removes the fields a replacement cannot set, the ones whose `update.operations` leave `set` out. */
function withoutUnsetFields(
  type: TObject,
  config: ResourceModelConfig
): TObject {
  const unset = Object.entries(config.update?.operations ?? {})
    .filter(([, ops]) => !(ops as WriteOperation[]).includes('set'))
    .map(([name]) => name);
  return unset.length > 0 ? Composite([Type.Omit(type, unset)]) : type;
}

function omitOrPickScalars(
  type: TObject,
  operationConfig?: OperationConfig
): TObject {
  let restrictedType: TObject = type;

  if (operationConfig?.pick) {
    restrictedType = Type.Pick(type, operationConfig.pick);
  } else if (operationConfig?.omit) {
    restrictedType = Type.Omit(type, operationConfig.omit);
  }

  return Composite([restrictedType]);
}

function resolveDefaultScalars(
  type: TObject,
  config: ResourceModelConfig
): TObject {
  for (const name of Object.keys(type.properties)) {
    const field = type.properties[name];
    if (
      config?.scalars?.[name]?.default !== undefined ||
      config?.virtual?.[name]?.default !== undefined
    ) {
      type.properties[name] = Type.Optional(field);
    }
  }
  return type;
}

function buildFilesSchema(files: Record<string, FileField> = {}): TObject {
  const properties: Record<string, TSchema> = {};

  for (const [name, file] of Object.entries(files)) {
    properties[name] = buildFileSchema(file);
  }

  return Type.Object(properties);
}

function buildFileSchema(file: FileField): TSchema {
  const fileSchema = Type.Ref('FileSingle');
  return file.array ? Type.Array(fileSchema) : Nullable(fileSchema);
}

function buildRelationsSchema(
  relations: Record<string, RelationField> = {}
): TObject {
  const properties: Record<string, TSchema> = {};

  for (const [name, relation] of Object.entries(relations)) {
    properties[name] = buildRelationSchema(relation);
  }

  return Type.Object(properties);
}

function buildRelationSchema(relation: RelationField): TSchema {
  const modelName = capitalize(relation.model);
  const modelRefName = `${modelName}Single`;
  // A relation bound to a view of the related model reads its narrower shape: the output of the model without the
  // fields the view leaves out, known once the related model is loaded (the relink of the models)
  const omit = [
    ...(relation.output?.omit ?? []),
    ...(relation.output?.view
      ? viewOmittedFields(modelName, relation.output.view)
      : [])
  ];
  // Computed by the TypeBox module the models are linked with, the reference resolved
  let relationType: TSchema = omit.length
    ? Type.Omit(Type.Ref(modelRefName), omit)
    : Type.Ref(modelRefName);

  relationType = isRelationArray(relation)
    ? Type.Array(relationType, pickProperties(relation, ['minItems']))
    : relationType;

  return relation.required === false
    ? Type.Optional(relationType)
    : relationType;
}

/** The fields of the output of a model a view of it leaves out, none while the model is not loaded. */
function viewOmittedFields(modelName: string, view: string): string[] {
  const related = context.resource.models.get(modelName);
  if (!related) {
    return [];
  }
  const viewModel = related.views?.[view];
  if (!viewModel) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `A relation reads the view '${view}' of ${modelName}, which the model does not declare`
    );
  }
  const readable = viewModel.config.read?.pick ?? [];
  const output = schemaNode(related.readOneModel);
  const properties =
    output.properties ?? output.$defs?.[`${modelName}Single`]?.properties ?? {};
  return Object.keys(properties).filter(
    (field) =>
      !readable.includes(field) &&
      !readable.includes(field.replace(/Count$/, ''))
  );
}

function buildOutputModels(
  readModel: TObject,
  relationsModel: TObject,
  filesModel: TObject,
  config: ResourceModelConfig
): {
  readOneModel: TObject;
  readManyModel: TObject;
} {
  const virtualConfig = config.virtual;
  const relationsConfig = config.relations;
  const filesConfig = config.files;

  const adjustedReadModel = removeHiddenFields(readModel);

  const readOneModel = Composite(
    [
      resolveOutputVirtualFields(adjustedReadModel, virtualConfig, 'single'),
      relationOutputProperties(
        relationsModel,
        relationsConfig,
        'single',
        config.read
      ),
      relationOutputProperties(filesModel, filesConfig, 'single', config.read)
    ],
    { $id: `${config.name}Single` }
  );

  const readManyModel = Composite(
    [
      resolveOutputVirtualFields(adjustedReadModel, virtualConfig, 'multiple'),
      relationOutputProperties(
        relationsModel,
        relationsConfig,
        'multiple',
        config.read
      ),
      relationOutputProperties(filesModel, filesConfig, 'multiple', config.read)
    ],
    { $id: `${config.name}Multiple` }
  );

  return { readOneModel, readManyModel };
}

function buildNullableOutputModel(name: string): TSchema {
  // Builds the nullable variant of the single read model, registered under its own
  // name so a nullable relation can reference it instead of inlining the union.
  // The response serializer cannot compile an inline `anyOf` union that cycles
  // back to a model it is already writing, since it expands every union branch
  // into a fresh schema. A union behind a name is expanded once and reused, which
  // keeps a self-referencing relation (a category and its parent) serializable.
  return Type.Union([Type.Ref(`${name}Single`), Type.Null()], {
    $id: `${name}SingleNullable`
  });
}

function buildInputModels(
  createModel: TObject,
  updateModel: TObject,
  replaceModel: TObject,
  relationsModel: TObject,
  idSchema: TObject,
  config: ResourceModelConfig
): {
  createOneModel: TObject;
  updateOneModel: TObject;
  replaceOneModel: TObject;
  relationCreateModel: TObject;
  relationUpdateModel: TObject;
} {
  const virtualConfig = config.virtual;
  const relationsConfig = config.relations;

  const adjustedCreateModel = resolveInputVirtualFields(
    removeHiddenFields(createModel),
    virtualConfig,
    'create'
  );
  const adjustedUpdateModel = resolveInputVirtualFields(
    removeHiddenFields(updateModel),
    virtualConfig,
    'update'
  );
  const adjustedReplaceModel = resolveInputVirtualFields(
    removeHiddenFields(replaceModel),
    virtualConfig,
    'update'
  );

  // Data models accepted when this model is written inline through another
  // model's relation input: created without an id, or updated by its id.
  // Relations and files are excluded, so nested writes stay limited to the
  // model's own columns.
  const relationCreateModel = Composite([adjustedCreateModel], {
    $id: `${config.name}RelationCreate`
  });
  const relationUpdateModel = Composite([idSchema, adjustedUpdateModel], {
    $id: `${config.name}RelationUpdate`
  });

  if (Object.keys(relationsConfig ?? {}).length === 0) {
    return {
      createOneModel: adjustedCreateModel,
      updateOneModel: adjustedUpdateModel,
      replaceOneModel: adjustedReplaceModel,
      relationCreateModel,
      relationUpdateModel
    };
  }

  const relationCreateInputs = relationInputProperties(
    relationsModel,
    relationsConfig,
    'create',
    config.create
  );
  const createOneModel = Composite(
    [adjustedCreateModel, relationCreateInputs],
    {
      $id: `${config.name}Create`
    }
  );

  const relationUpdateInputs = relationInputProperties(
    relationsModel,
    relationsConfig,
    'update',
    config.update
  );
  const updateOneModel = Composite(
    [adjustedUpdateModel, Type.Partial(relationUpdateInputs)],
    { $id: `${config.name}Update` }
  );

  // The required relations are required, while the optional ones a
  // replacement leaves out stay untouched
  const replaceOneModel = Composite(
    [adjustedReplaceModel, relationUpdateInputs],
    { $id: `${config.name}Replace` }
  );

  return {
    createOneModel,
    updateOneModel,
    replaceOneModel,
    relationCreateModel,
    relationUpdateModel
  };
}

function buildFileInputModels(config: ResourceModelConfig): {
  fileUploadModel: TObject;
  fileDeleteModel: TObject;
  fileVersionDeleteModel: TObject;
} {
  const fileConfig = config.files ?? {};
  const FileUpload = Type.Unsafe<string>({
    type: 'string',
    format: 'binary'
  });
  const FileDelete = Type.String({ example: 'image_123.png' });

  const fileUploadModel = Type.Object(
    Object.fromEntries(
      Object.entries(fileConfig).map(([key, conf]) => [
        key,
        Type.Optional(conf.array ? Type.Array(FileUpload) : FileUpload)
      ])
    ),
    { $id: `${config.name}FileUpload` }
  );

  const fileDeleteModel = Type.Object(
    Object.fromEntries(
      Object.entries(fileConfig).map(([key, conf]) => [
        key,
        Type.Optional(conf.array ? Type.Array(FileDelete) : FileDelete)
      ])
    ),
    { $id: `${config.name}FileDelete` }
  );

  const FileVersionDelete = Type.Object({
    name: Type.String({ example: 'image_123.png' }),
    version: Type.Union([Type.Integer({ minimum: 1 }), Type.Literal('latest')])
  });

  // Every field that may keep versions, whether `storage.versions` is enabled
  // or not, since the routes deleting them are registered only once it is
  const fileVersionDeleteModel = Type.Object(
    Object.fromEntries(
      Object.entries(fileConfig)
        .filter(([, conf]) => conf.versions !== false)
        .map(([key]) => [
          key,
          Type.Optional(
            Type.Union([FileVersionDelete, Type.Array(FileVersionDelete)])
          )
        ])
    ),
    { $id: `${config.name}FileVersionDelete` }
  );

  return { fileUploadModel, fileDeleteModel, fileVersionDeleteModel };
}

function relationInputProperties<T extends TObject>(
  object: T,
  relationConfig?: Record<string, RelationField>,
  inputType?: InputType,
  operationConfig?: OperationConfig
): TObject {
  const relationInputType = (key: string) => {
    const {
      type,
      items: _items,
      ...options
    } = object.properties[key] as SchemaNode;

    const config = relationConfig?.[key];
    if (config && shouldSkipInputField(config.input?.type, inputType)) {
      return undefined;
    }
    // The `pick` and `omit` of the `create` and `update` options name the relations too
    if (!operationIncludes(operationConfig, key)) {
      return undefined;
    }

    // Inline updates carry the related record id, so only parent update
    // requests accept them, since the database updates relations only within
    // an update action
    const acceptsUpdate = config?.input?.allowUpdate && inputType === 'update';

    // Existing records are connected by an id object or a bare id value, both
    // typed after the primary key of the related model. An item with an id is
    // an inline update when the relation accepts them (a lone id still
    // connects), and an item without one is an inline create
    const relatedIdField = referencedIdField(config?.model);
    const itemSchemas: TSchema[] = [
      acceptsUpdate
        ? Type.Ref(`${config.model}RelationUpdate`)
        : buildIdSchema(relatedIdField),
      ...(config?.input?.allowCreate
        ? [Type.Ref(`${config.model}RelationCreate`)]
        : []),
      idValueSchema(relatedIdField)
    ];

    const isArrayType = type === 'array';
    const isOptional = config?.required === false;

    let inputSchema: TSchema;
    if (isArrayType) {
      // One array of union items, so connect, create, and update inputs mix
      const arraySchema = Type.Array(Type.Union(itemSchemas), options);
      inputSchema = isOptional ? Nullable(arraySchema) : arraySchema;
    } else {
      inputSchema = Type.Union(
        itemSchemas.map((itemSchema) =>
          isOptional ? Nullable(itemSchema) : itemSchema
        )
      );
    }

    return isOptional ? Type.Optional(inputSchema) : inputSchema;
  };

  return Type.Object({
    ...Object.keys(object.properties).reduce((acc, key) => {
      const type = relationInputType(key);
      if (type) {
        acc[key] = type;
      }

      return acc;
    }, {} as TProperties)
  });
}

function relationOutputProperties<T extends TObject>(
  object: T,
  relationConfig?: Record<
    string,
    Pick<RelationField, 'required' | 'input' | 'output'>
  >,
  outputType?: OutputType,
  readConfig?: OperationConfig
): TObject {
  const relationOutputType = (key: string) => {
    let schema = object.properties[key] as SchemaNode;

    // The `pick` and `omit` of the `read` option name the relations and files too
    if (!operationIncludes(readConfig, key)) {
      return undefined;
    }

    const config = relationConfig?.[key];
    if (config) {
      if (shouldSkipOutputField(config.output?.type, outputType)) {
        return undefined;
      }

      if (config.required === false && schema.type !== 'array') {
        schema = nullableOutputSchema(schema);
      }
    }

    return schema;
  };

  const relationCountType = (key: string) => {
    const config = relationConfig?.[key];
    if (!config?.output?.count) {
      return undefined;
    }

    return Type.Integer({ minimum: 0 });
  };

  // Relation, file, and count fields are optional in the output models: their
  // presence depends on the inclusion depth of the query. The same schema
  // describes a record nested in another model's output, without relations.
  return Type.Object({
    ...Object.keys(object.properties).reduce((acc, key) => {
      const type = relationOutputType(key);
      if (type) {
        acc[key] = Type.Optional(type);
      }

      const countType = relationCountType(key);
      if (countType) {
        acc[countFieldName(key)] = Type.Optional(countType);
      }

      return acc;
    }, {} as TProperties)
  });
}

function nullableOutputSchema(schema: SchemaNode): TSchema {
  const modelRef = schema.$ref;
  return modelRef ? Type.Ref(`${modelRef}Nullable`) : Nullable(schema);
}

function removeHiddenFields(schema: TObject): TObject {
  const properties: Record<string, TSchema> = {};

  for (const [name, field] of Object.entries(
    schema.properties as Record<string, SchemaNode>
  )) {
    if (!field.hidden) {
      properties[name] = field;
    }
  }

  return Type.Object(properties);
}

function resolveInputVirtualFields(
  schema: TObject,
  virtualConfig?: VirtualConfig,
  inputType?: InputType
): TObject {
  const excludeFields: string[] = [];

  for (const [name, virtual] of Object.entries(virtualConfig ?? {})) {
    if (shouldSkipInputField(virtual.input?.type, inputType)) {
      excludeFields.push(name);
    }
  }

  return Type.Omit(schema, excludeFields);
}

function resolveOutputVirtualFields(
  schema: TObject,
  virtualConfig?: VirtualConfig,
  outputType?: OutputType
): TObject {
  const excludeFields: string[] = [];

  for (const [name, virtual] of Object.entries(virtualConfig ?? {})) {
    if (shouldSkipOutputField(virtual.output?.type, outputType)) {
      excludeFields.push(name);
    }
  }

  return Type.Omit(schema, excludeFields);
}

function shouldSkipInputField(
  fieldInputType?: InputType,
  methodInputType?: InputType
): boolean {
  return (
    fieldInputType === 'none' ||
    (methodInputType === 'create' && fieldInputType === 'update') ||
    (methodInputType === 'update' && fieldInputType === 'create')
  );
}

function shouldSkipOutputField(
  fieldOutputType?: OutputType,
  methodOutputType?: OutputType
): boolean {
  return (
    fieldOutputType === 'none' ||
    (methodOutputType === 'single' && fieldOutputType === 'multiple') ||
    (methodOutputType === 'multiple' && fieldOutputType === 'single')
  );
}
