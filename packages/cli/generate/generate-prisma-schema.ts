import path from 'node:path';
import fsp from 'node:fs/promises';
import {
  AuditFields,
  capitalize,
  config,
  DatabaseType,
  FieldDefault,
  FileField,
  FilesConfig,
  spatialColumns,
  SpatialConfig,
  SpatialFieldType,
  hasSpatialFields,
  IdField,
  idFieldGenerator,
  idFieldType,
  IndexConfig,
  IndexDefinition,
  IndexType,
  isArray,
  isBoolean,
  isNumber,
  isRelationArray,
  isRelationOwner,
  isResourceAuthModel,
  isString,
  plural,
  RelationConfig,
  RelationField,
  resolveDatabaseType,
  ResourceModel,
  ResourceModelConfig,
  Runtime,
  ScalarConfig,
  ScalarField,
  hasSeries,
  hasSoftDelete,
  seriesTableName,
  SeriesFieldType,
  softDeleteCascadeErrors,
  sqlServerForeignKeys,
  uncapitalize,
  appConfig
} from '@appweaver/common';
import { timeseriesConfig } from '@appweaver/core/config';
import { GeneratedDefaults, readGeneratedDefaults } from './generated-columns';
import {
  expressionIndexes,
  expressionIndexName,
  indexedColumn
} from './generate-index-migrations';
import { ensureDirExists, relativePathFrom, runProcess } from '../utils';

/** The Prisma names of the index types. */
const INDEX_TYPES: Record<IndexType, string> = {
  btree: 'BTree',
  hash: 'Hash',
  gin: 'Gin',
  gist: 'Gist',
  brin: 'Brin',
  spgist: 'SpGist'
};

const INDEX_SORT_PREFIXES: Record<string, string> = {
  '-': 'Desc',
  '+': 'Asc'
};

const UUID_LENGTH = 36;

/** The relation field of a model holding its time series points. */
const SERIES_RELATION_FIELD = 'seriesPoints';
/** The relation field of the points to their resource. */
const SERIES_RESOURCE_FIELD = 'resource';

const SERIES_PRISMA_TYPES: Record<SeriesFieldType, string> = {
  float: 'Float',
  int: 'Int',
  boolean: 'Boolean'
};

/** The PostGIS geometry type of each spatial field type. */
const POSTGIS_TYPES: Record<SpatialFieldType, string> = {
  point: 'Point',
  multiPoint: 'MultiPoint',
  lineString: 'LineString',
  multiLineString: 'MultiLineString',
  polygon: 'Polygon',
  multiPolygon: 'MultiPolygon',
  geometry: 'Geometry'
};

/** How the spatial fields are stored: with a PostGIS geometry column, or with their bounding box columns alone. */
export type SpatialStorage = 'postgis' | 'database';

const CUID_LENGTHS: Record<string, number> = {
  '': 25,
  '2': 24
};

const NANOID_LENGTH = 21;

const UUID_NATIVE_TYPES: Partial<Record<DatabaseType, string>> = {
  [DatabaseType.PostgreSQL]: '@db.Uuid',
  [DatabaseType.SQLServer]: '@db.UniqueIdentifier',
  [DatabaseType.MySQL]: `@db.Char(${UUID_LENGTH})`
};

// The type of a string column, its longest length in characters (utf8mb4 on
// MySQL), and the text type holding a longer value. SQL Server stores Unicode
// only in the NVARCHAR columns.
const STRING_NATIVE_TYPES: Partial<
  Record<DatabaseType, { varChar: string; maxVarChar: number; text: string }>
> = {
  [DatabaseType.PostgreSQL]: {
    varChar: 'VarChar',
    maxVarChar: 10_485_760,
    text: '@db.Text'
  },
  [DatabaseType.MySQL]: {
    varChar: 'VarChar',
    maxVarChar: 16_383,
    text: '@db.MediumText'
  },
  [DatabaseType.SQLServer]: {
    varChar: 'NVarChar',
    maxVarChar: 4_000,
    text: '@db.NVarChar(Max)'
  }
};

type PrismaSchemaField = {
  name: string;
  type: string;
  attributes?: string[];
  /** Marks a generated foreign key column rather than a relation field */
  foreignKey?: boolean;
  /** Leaves a foreign key column out of the automatic indexing */
  skipIndex?: boolean;
};

type IdColumn = {
  type: string;
  nativeType?: string;
};

type IdColumnResolver = (modelName: string) => IdColumn;

const defaultIdColumn = (): IdColumn => ({ type: 'Int' });

type PrismaSchemaModel = {
  id: PrismaSchemaField;
  scalars: PrismaSchemaField[];
  relations: PrismaSchemaField[];
  files: PrismaSchemaField[];
  audit: PrismaSchemaField[];
  index: string[];
  tableName?: string;
  extra?: Record<string, PrismaSchemaField[]>;
};

/**
 * Generates a Prisma schema file based on the provided resource models and saves it to the specified file path.
 *
 * @param {Record<string, ResourceModel>} models - An object containing resource model configurations, where each key is
 * the model name.
 * @param {string} schemaPath - The file path where the generated Prisma schema should be stored.
 * @param {string} clientPath - The file path where the Prisma client output should be generated.
 * @param {boolean} [quiet=false] - Optional flag to suppress logs. Default is false.
 * @param {boolean} [seriesTables=true] - Whether to add the time series tables of the models with series fields, left
 * out when another store than the database holds the points (see `seriesInDatabase`).
 * @param {SpatialStorage} [spatial='database'] - How the spatial fields are stored (see the `spatial.provider` config).
 * @param {boolean} [readGenerated=true] - Whether to declare the generated columns the database has, off for a new
 * database.
 * @return {Promise<number>} A promise that resolves to the number of models processed for the schema generation.
 */
export async function generatePrismaSchema(
  models: Record<string, ResourceModel>,
  schemaPath: string,
  clientPath: string,
  quiet: boolean = false,
  seriesTables: boolean = true,
  spatial: SpatialStorage = 'database',
  readGenerated: boolean = true
): Promise<number> {
  const cwd = process.cwd();

  try {
    const relationErrors = validateRelations(models);
    if (relationErrors.length > 0) {
      for (const relationError of relationErrors) {
        console.error(relationError);
      }
      console.error(
        'Prisma schema generation failed due to inconsistent relation definitions.'
      );
      return 2;
    }

    await ensureDirExists(path.join(cwd, schemaPath));

    const schema = buildPrismaSchema(
      models,
      schemaPath,
      clientPath,
      seriesTables,
      spatial,
      // A new database has none of the generated columns its SQL migrations add
      readGenerated ? await readGeneratedDefaults(models, schemaPath) : {}
    );

    const outputPath = path.join(cwd, schemaPath);

    let oldSchema: string | undefined;
    try {
      oldSchema = await fsp.readFile(outputPath, 'utf8');
    } catch (error) {
      // Schema currently does not exist
    }

    await fsp.writeFile(outputPath, schema);

    const code = await runProcess('prisma', ['generate'], { quiet });
    if (code !== 0 && oldSchema) {
      await fsp.writeFile(outputPath, oldSchema);
      console.error(
        `Prisma schema generation failed.${quiet ? ' Start with --verbose flag to see error details.' : ''}`
      );
      return 1;
    } else {
      console.log(
        `Prisma schema generated to ${path.relative(cwd, schemaPath)}`
      );
      return 0;
    }
  } catch (error) {
    console.error('Prisma schema generation failed', error);
    return 2;
  }
}

/**
 * Builds the content of the Prisma schema of the resource models, without writing it.
 *
 * @param {Record<string, ResourceModel>} models - The resource models by their names, with consistent relations (see
 * `validateRelations`).
 * @param {string} schemaPath - The path of the schema file, which the client output is relative to.
 * @param {string} clientPath - The output path of the Prisma client.
 * @param {boolean} [seriesTables=true] - Whether to add the time series tables of the models with series fields.
 * @param {SpatialStorage} [spatial='database'] - How the spatial fields are stored (see the `spatial.provider` config).
 * @param {GeneratedDefaults} [generatedDefaults={}] - The expressions of the generated columns the database has.
 * @return {string} The content of the schema file.
 */
export function buildPrismaSchema(
  models: Record<string, ResourceModel>,
  schemaPath: string,
  clientPath: string,
  seriesTables: boolean = true,
  spatial: SpatialStorage = 'database',
  generatedDefaults: GeneratedDefaults = {}
): string {
  const prismaModels: Record<string, PrismaSchemaModel> = {};
  const prismaEnums: Record<string, string[]> = {};

  const dbType = databaseType();
  const relativeOutputPath = relativePathFrom(schemaPath, clientPath);

  // The geometry columns of PostGIS need its extension, created by the
  // migrations of a schema declaring it
  const postgis =
    spatial === 'postgis' &&
    dbType === DatabaseType.PostgreSQL &&
    Object.values(models).some(
      (model) =>
        model.config.generateSchema !== false && hasSpatialFields(model.config)
    );
  // Declaring one extension makes Prisma compare them all, so the one the
  // timescale provider creates outside of the migrations would be a drift
  const timescale =
    postgis &&
    seriesTables &&
    timeseriesConfig.PROVIDER === 'timescale' &&
    Object.values(models).some(
      (model) =>
        model.config.generateSchema !== false && hasSeries(model.config)
    );
  const extensions = ['postgis', ...(timescale ? ['timescaledb'] : [])];

  // SQL Server keeps a single NULL in a unique constraint, so an optional
  // unique column is a partial unique index (see applySqlServerUniqueIndexes)
  const previewFeatures = [
    ...(dbType === DatabaseType.SQLServer || hasPartialIndex(models)
      ? ['partialIndexes']
      : []),
    ...(postgis ? ['postgresqlExtensions'] : [])
  ];
  const generatorEntries: [string, string | undefined][] = [
    ['provider', '"prisma-client"'],
    ['output', `"${relativeOutputPath}"`],
    ['runtime', appConfig.RUNTIME === Runtime.Bun ? '"bun"' : undefined],
    [
      'previewFeatures',
      previewFeatures.length
        ? `[${previewFeatures.map((feature) => `"${feature}"`).join(', ')}]`
        : undefined
    ]
  ];
  const generatorLines = generatorEntries.filter(([, value]) => value);
  const keyLength = Math.max(...generatorLines.map(([key]) => key.length));

  const schemaContent = [
    `// This is your Prisma schema file,`,
    `// learn more about it in the docs: https://pris.ly/d/prisma-schema`,
    ``,
    `// Generated by Appweaver. Please do not edit this file manually.`,
    ``,
    `datasource db {`,
    ...(postgis
      ? [
          `  provider   = "${dbType}"`,
          `  extensions = [${extensions.join(', ')}]`
        ]
      : [`  provider = "${dbType}"`]),
    `}`,
    ``,
    `generator client {`,
    ...generatorLines.map(
      ([key, value]) => `  ${key.padEnd(keyLength)} = ${value}`
    ),
    `}`,
    ``
  ];

  let authModel: ResourceModel | undefined;
  for (const model of Object.values(models)) {
    if (isResourceAuthModel(model)) {
      authModel = model;
      break;
    }
  }

  // A foreign key column has to match the primary key column it references,
  // native type included, or the database rejects the constraint
  const idColumnOf: IdColumnResolver = (modelName) => {
    const id = models[capitalize(modelName)]?.config?.id;
    return { type: prismaIdType(id), nativeType: idNativeType(id) };
  };

  // Create Prisma models and enums from resource model config
  for (const [name, schema] of Object.entries(models)) {
    if (schema.config.generateSchema === false) {
      continue;
    }

    prismaModels[name] = {
      id: createIdSchema(schema.config.id),
      scalars: [
        ...createScalarsSchema(name, schema.config.scalars),
        ...createGeneratedColumnsSchema(
          schema.config.generatedColumns,
          generatedDefaults[schema.config.tableName ?? name]
        )
      ],
      relations: createRelationsSchema(
        name,
        schema.config.relations,
        idColumnOf
      ),
      files: createFilesSchema(name, schema.config.files, idColumnOf('File')),
      audit: createAuditSchema(
        name,
        authModel,
        schema.config.audit,
        hasSoftDelete(schema.config)
      ),
      index: [
        ...createIndexSchema(schema.config.index),
        ...createIndexSchema(schema.config.unique, '@@unique'),
        ...declaredColumnIndexes(
          schema,
          generatedDefaults[schema.config.tableName ?? name]
        )
      ],
      tableName: schema.config.tableName
    };

    for (const [fieldName, scalar] of Object.entries(
      schema.config.scalars ?? {}
    )) {
      if (
        scalar.type === 'enum' &&
        scalar.values?.length &&
        dbType !== DatabaseType.SQLServer
      ) {
        prismaEnums[`${name}${capitalize(fieldName)}`] = scalar.values;
      }
    }
  }

  // Resolve model relations to match Prisma schema relationship convention
  const createdByAuthUser: PrismaSchemaField[] = [];
  const deletedByAuthUser: PrismaSchemaField[] = [];
  const fileFields: PrismaSchemaField[] = [];
  for (const [name, model] of Object.entries(prismaModels)) {
    const modelSchema = Object.entries(models).find(
      ([key]) => key === name
    )?.[1];

    for (const relation of model.relations) {
      if (relation.foreignKey) {
        continue;
      }

      const relationConfig = modelSchema?.config.relations?.[relation.name];
      if (!relationConfig) {
        // Skip auto-generated back reference fields added by other models
        continue;
      }

      const referencedName = relation.type
        .replaceAll('[]', '')
        .replaceAll('?', '');
      const referencedModel = prismaModels[referencedName];

      const mappedField = referencedModel.relations.find(
        (r) => r.name === relationConfig.mappedBy
      );
      if (mappedField?.foreignKey) {
        continue;
      }

      if (mappedField && mappedField.attributes?.length) {
        // Ensure that mapped fields have the same reference name. The name of
        // the relation is replaced while any foreign key configuration on the
        // owning side is preserved.
        const relationAttribute = mappedField.attributes[0];
        const relationParts = relationAttribute.split('"');
        const referenceName = relation.attributes?.[0].split('"')[1];
        relationParts.splice(1, 1, `${referenceName}`);
        mappedField.attributes[0] = relationParts.join('"');
      } else {
        // For unmapped relations add a default back reference field matching
        // the relation type, using the same reference name
        const referenceName = relation.attributes?.[0].split('"')[1];
        const owner = isRelationOwner(relationConfig);

        if (relationConfig.type === 'manyToMany' || owner) {
          // Inverse of a manyToMany relation or of an owning side: for
          // oneToOne a single optional field, otherwise a list field
          const single = relationConfig.type === 'oneToOne';
          const refName = single
            ? uncapitalize(name)
            : uncapitalize(plural(name));
          if (!referencedModel.relations.some((r) => r.name === refName)) {
            referencedModel.relations.push({
              name: refName,
              type: single ? `${name}?` : `${name}[]`,
              attributes: [`@relation("${referenceName}")`]
            });
          }
        } else {
          // A non-owning side declared alone: the referenced model holds the
          // foreign key column
          const refName = uncapitalize(name);
          const refFieldName = `${refName}Id`;
          if (!referencedModel.relations.some((r) => r.name === refName)) {
            const idColumn = idColumnOf(name);
            referencedModel.relations.push({
              name: refName,
              type: `${name}?`,
              attributes: [
                `@relation("${referenceName}", fields: [${refFieldName}], references: [id])`
              ]
            });
            referencedModel.relations.push({
              name: refFieldName,
              type: `${idColumn.type}?`,
              attributes: [
                ...(relationConfig.type === 'oneToOne' ? ['@unique'] : []),
                ...nativeTypeAttributes(idColumn.nativeType)
              ],
              foreignKey: true,
              skipIndex: relationConfig.index === false
            });
          }
        }
      }
    }

    for (const auditField of model.audit) {
      if (auditField.name === 'createdBy') {
        const referenceName = auditField.attributes?.[0].split('"')[1];
        createdByAuthUser.push({
          name: `created${plural(name)}`,
          type: `${name}[]`,
          attributes: [`@relation("${referenceName}")`]
        });
      }
      if (auditField.name === 'deletedBy') {
        const referenceName = auditField.attributes?.[0].split('"')[1];
        deletedByAuthUser.push({
          name: `deleted${plural(name)}`,
          type: `${name}[]`,
          attributes: [`@relation("${referenceName}")`]
        });
      }
    }

    for (const fileField of model.files) {
      const referenceName = fileField.attributes?.[0].split('"')[1];
      if (referenceName) {
        fileFields.push({
          name: `${fileField.name}${plural(name)}`,
          type: `${name}[]`,
          attributes: [`@relation("${referenceName}")`]
        });
      }
    }
  }

  // Index the foreign key columns, which PostgreSQL and SQLite leave
  // unindexed, so relation lookups and referential actions avoid table scans
  for (const [name, model] of Object.entries(prismaModels)) {
    const indexed = leadingIndexFields(models[name].config);
    for (const field of [...model.relations, ...model.audit]) {
      if (
        field.foreignKey &&
        !field.skipIndex &&
        !field.attributes?.includes('@unique') &&
        !indexed.has(field.name)
      ) {
        indexed.add(field.name);
        model.index.push(`@@index([${field.name}])`);
      }
    }
  }

  // Add auth model ownership relations
  const authUserModel = prismaModels[authModel?.name ?? ''];
  if (authUserModel) {
    authUserModel.extra = {
      'Ownership models referenced with createdById column': createdByAuthUser,
      'Soft deleted models referenced with deletedById column':
        deletedByAuthUser
    };
  }

  // Add file fields relations
  const fileModel = prismaModels['File'];
  if (fileModel) {
    fileModel.extra = {
      'Related models with file columns': fileFields
    };
  }

  // Add the columns of the spatial fields: the GeoJSON of each field, its
  // bounding box, and its PostGIS geometry
  for (const [name, model] of Object.entries(prismaModels)) {
    const geo = models[name].config.spatial;
    if (!hasSpatialFields(models[name].config)) {
      continue;
    }
    const { fields, index } = createSpatialSchema(
      geo!,
      dbType,
      postgis ? 'postgis' : 'database'
    );
    model.extra = { ...model.extra, 'Geo columns': fields };
    model.index.push(...index);
  }

  // Add the time series points of the models declaring series fields, kept
  // in a table of their own keyed by the resource and the time
  const seriesModels: string[] = [];
  for (const [name, model] of Object.entries(prismaModels)) {
    const config = models[name].config;
    if (!seriesTables || !hasSeries(config)) {
      continue;
    }

    model.extra = {
      ...model.extra,
      'Time series points': [
        {
          name: SERIES_RELATION_FIELD,
          type: `${name}Series[]`,
          attributes: [`@relation("${name}Series")`]
        }
      ]
    };
    seriesModels.push(...createSeriesModel(name, config, idColumnOf(name)));
  }

  if (dbType === DatabaseType.SQLServer) {
    applySqlServerActions(prismaModels, models);
    applySqlServerUniqueIndexes(prismaModels);
  }

  // Add Prisma models to the schema content
  for (const [name, model] of Object.entries(prismaModels)) {
    schemaContent.push(`model ${name} {`);

    // Group 1: id + scalars
    const initialFields = [model.id, ...model.scalars];
    const { nameLength, typeLength } = calculateMaxLengths(initialFields);
    schemaContent.push(buildPrismaField(model.id, nameLength, typeLength));
    for (const scalar of model.scalars) {
      schemaContent.push(buildPrismaField(scalar, nameLength, typeLength));
    }

    // Group 2: relations
    if (model.relations.length > 0) {
      schemaContent.push(``);
      schemaContent.push(`  /// Related columns`);
      const { nameLength, typeLength } = calculateMaxLengths(model.relations);
      for (const relation of model.relations) {
        schemaContent.push(buildPrismaField(relation, nameLength, typeLength));
      }
    }

    // Group 3: files
    if (model.files.length > 0) {
      schemaContent.push(``);
      schemaContent.push(`  /// File columns`);
      const { nameLength, typeLength } = calculateMaxLengths(model.files);
      for (const file of model.files) {
        schemaContent.push(buildPrismaField(file, nameLength, typeLength));
      }
    }

    // Group 4: extra fields
    for (const [title, extraFields] of Object.entries(model.extra ?? {})) {
      if (extraFields.length === 0) {
        continue;
      }

      schemaContent.push(``);
      schemaContent.push(`  /// ${title}`);
      const { nameLength, typeLength } = calculateMaxLengths(extraFields);
      for (const extraField of extraFields) {
        schemaContent.push(
          buildPrismaField(extraField, nameLength, typeLength)
        );
      }
    }

    // Group 5: audit
    if (model.audit.length > 0) {
      schemaContent.push(``);
      schemaContent.push(`  /// Audit columns`);
      const { nameLength, typeLength } = calculateMaxLengths(model.audit);
      for (const audit of model.audit) {
        schemaContent.push(buildPrismaField(audit, nameLength, typeLength));
      }
    }

    if (model.index.length) {
      schemaContent.push(``);
    }

    for (const index of model.index) {
      schemaContent.push(`  ${index}`);
    }

    if (model.tableName) {
      schemaContent.push(``);
      schemaContent.push(`  @@map("${model.tableName}")`);
    }

    schemaContent.push(`}`, ``);
  }

  schemaContent.push(...seriesModels);

  // Add Prisma enums to the schema content
  for (const [name, enumValues] of Object.entries(prismaEnums)) {
    schemaContent.push(`enum ${name} {`);

    for (const value of enumValues) {
      schemaContent.push(`  ${value}`);
    }

    schemaContent.push(`}`, ``);
  }

  return schemaContent.join('\n');
}

/**
 * Sets the referential actions SQL Server runs on every foreign key, replacing the declared ones, since SQL Server
 * rejects the actions forming a cycle or a second path between two tables (see `sqlServerForeignKeys`).
 */
function applySqlServerActions(
  prismaModels: Record<string, PrismaSchemaModel>,
  models: Record<string, ResourceModel>
): void {
  const actions = new Map(
    sqlServerForeignKeys(models).map((fk) => [
      `${fk.modelName}.${fk.foreignKey}`,
      fk
    ])
  );

  for (const [name, model] of Object.entries(prismaModels)) {
    for (const field of [...model.relations, ...model.files, ...model.audit]) {
      const attribute = field.attributes?.[0];
      const column = attribute?.match(/fields: \[(\w+)]/)?.[1];
      if (!attribute || !column) {
        continue;
      }

      const fk = actions.get(`${name}.${column}`);
      const onDelete = capitalize(fk?.dbOnDelete ?? 'noAction');
      const onUpdate = capitalize(fk?.dbOnUpdate ?? 'noAction');
      field.attributes![0] = attribute
        .replace(/, on(Delete|Update): \w+/g, '')
        .replace(/\)$/, `, onDelete: ${onDelete}, onUpdate: ${onUpdate})`);
    }
  }
}

/**
 * Turns the unique constraint of every optional column into a unique index of its values, since a unique constraint of
 * SQL Server holds a single NULL, i.e. one record without a file or a oneToOne relation.
 */
function applySqlServerUniqueIndexes(
  prismaModels: Record<string, PrismaSchemaModel>
): void {
  for (const model of Object.values(prismaModels)) {
    for (const field of [
      ...model.scalars,
      ...model.relations,
      ...model.files
    ]) {
      if (field.type.endsWith('?') && field.attributes?.includes('@unique')) {
        field.attributes = field.attributes.filter((a) => a !== '@unique');
        model.index.push(
          `@@unique([${field.name}], where: { ${field.name}: { not: null } })`
        );
      }
    }
  }
}

function buildPrismaField(
  field: PrismaSchemaField,
  nameLength = 0,
  typeLength = 0
): string {
  const paddedName = field.name.padEnd(nameLength);
  const paddedType = field.type.padEnd(typeLength);
  return `  ${paddedName} ${paddedType} ${field.attributes?.join(' ') ?? ''}`.trimEnd();
}

function calculateMaxLengths(fields: PrismaSchemaField[]): {
  nameLength: number;
  typeLength: number;
} {
  let nameLength = 0;
  let typeLength = 0;

  for (const field of fields) {
    if (field.name.length > nameLength) {
      nameLength = field.name.length;
    }
    if (field.type.length > typeLength) {
      typeLength = field.type.length;
    }
  }

  return { nameLength, typeLength };
}

function prismaIdType(id?: IdField): string {
  switch (idFieldType(id)) {
    case 'string':
      return 'String';
    case 'bigInt':
      return 'BigInt';
    default:
      return 'Int';
  }
}

function parseGenerator(
  generator?: string
): { name: string; arg: string } | undefined {
  const match = generator?.match(/^(\w+)\(([^)]*)\)$/);
  return match ? { name: match[1], arg: match[2].trim() } : undefined;
}

function generatorNativeType(
  generator?: string,
  dbType: DatabaseType = databaseType()
): string | undefined {
  if (dbType === DatabaseType.Sqlite) {
    return undefined;
  }

  const parsed = parseGenerator(generator);
  if (!parsed) {
    return undefined;
  }

  // The argument of `uuid()` and `cuid()` selects the version, the one of
  // `nanoid()` the length of the generated value
  switch (parsed.name) {
    case 'uuid':
      return UUID_NATIVE_TYPES[dbType] ?? `@db.VarChar(${UUID_LENGTH})`;
    case 'cuid':
      return varCharType(CUID_LENGTHS[parsed.arg]);
    case 'nanoid':
      return varCharType(
        parsed.arg ? Number(parsed.arg) : NANOID_LENGTH,
        NANOID_LENGTH
      );
    default:
      return undefined;
  }
}

function varCharType(length?: number, fallback?: number): string | undefined {
  const size = Number.isFinite(length) ? length : fallback;
  return size ? `@db.VarChar(${size})` : undefined;
}

/**
 * The column type of a string holding up to the given number of characters: a
 * VARCHAR of that length, or the text type of the database for a length its
 * VARCHAR cannot hold.
 */
function stringNativeType(
  maxLength?: number,
  dbType: DatabaseType = databaseType()
): string | undefined {
  const limits = STRING_NATIVE_TYPES[dbType];
  if (maxLength !== undefined && limits && maxLength > limits.maxVarChar) {
    return limits.text;
  }

  const size = Number.isFinite(maxLength) ? maxLength : undefined;
  return size ? `@db.${limits?.varChar ?? 'VarChar'}(${size})` : undefined;
}

function idNativeType(id?: IdField): string | undefined {
  return idFieldType(id) === 'string'
    ? generatorNativeType(idFieldGenerator(id))
    : undefined;
}

function createIdSchema(id?: IdField): PrismaSchemaField {
  return {
    name: 'id',
    type: prismaIdType(id),
    attributes: [
      '@id',
      `@default(${idFieldGenerator(id)})`,
      ...nativeTypeAttributes(idNativeType(id))
    ]
  };
}

function nativeTypeAttributes(nativeType?: string): string[] {
  return nativeType ? [nativeType] : [];
}

function createScalarsSchema(
  modelName: string,
  scalars: ScalarConfig = {}
): PrismaSchemaField[] {
  const fields: PrismaSchemaField[] = [];

  for (const [name, scalar] of Object.entries(scalars)) {
    fields.push(createScalarSchema(name, modelName, scalar));
  }

  return fields;
}

function createScalarSchema(
  name: string,
  modelName: string,
  scalar: ScalarField
): PrismaSchemaField {
  const attributes: string[] = [];

  const dbType = databaseType();
  const isSqlite = dbType === DatabaseType.Sqlite;
  const isEnum = scalar.type === 'enum' && !!scalar.values?.length;
  // SQL Server has neither enums nor JSON, so they are string columns, a JSON
  // value serialized by the data layer
  const columnType =
    dbType === DatabaseType.SQLServer && (isEnum || scalar.type === 'json')
      ? 'string'
      : scalar.type;

  const sanitize = (val: FieldDefault) => {
    if (isNumber(val) || isBoolean(val)) {
      return val;
    } else if (isString(val)) {
      return val.replace(/"/g, '\\"');
    } else {
      return JSON.stringify(val).replace(/"/g, '\\"');
    }
  };

  let typeSuffix = scalar.required === false ? '?' : '';
  if (scalar.array) {
    typeSuffix = '[]';
  }

  const type =
    isEnum && columnType === 'enum'
      ? `${modelName}${capitalize(name)}${typeSuffix}`
      : `${capitalize(columnType)}${typeSuffix}`;

  if (scalar.unique) {
    attributes.push(`@unique`);
  }

  let defaultAttribute: string | undefined;

  if (scalar.default !== undefined) {
    if (scalar.type === 'json' && isSqlite && !scalar.array) {
      // The SQLite migrations of Prisma write a JSON default unquoted, i.e.
      // `DEFAULT {}`, so it is given as the quoted SQL literal, in a Prisma
      // string escaped like a JSON one
      const json = JSON.stringify(scalar.default);
      const literal = `'${json.replace(/'/g, "''")}'`;
      defaultAttribute = `@default(dbgenerated(${JSON.stringify(literal)}))`;
    } else if (
      ['string', 'dateTime', 'json'].includes(columnType) &&
      !scalar.array
    ) {
      defaultAttribute = `@default("${sanitize(scalar.default)}")`;
    } else if (scalar.array) {
      const defaultValues = isArray(scalar.default)
        ? scalar.default
        : [scalar.default];
      const mappedValues = defaultValues
        .map((v: any) =>
          ['string', 'dateTime', 'json'].includes(columnType)
            ? `"${sanitize(v)}"`
            : `${v}`
        )
        .join(', ');
      defaultAttribute = `@default([${mappedValues}])`;
    } else {
      defaultAttribute = `@default(${sanitize(scalar.default)})`;
    }
  } else if (scalar.defaultGenerator !== undefined) {
    defaultAttribute = `@default(${scalar.defaultGenerator})`;
  } else if (scalar.defaultExpression?.length) {
    defaultAttribute = `@default(dbgenerated("${scalar.defaultExpression}"))`;
  }

  if (defaultAttribute) {
    attributes.push(defaultAttribute);
  }

  if (columnType === 'string' && !isSqlite) {
    // The generator width wins over `maxLength`, which only bounds the API input
    let nativeType: string | undefined;
    if (scalar.type === 'json') {
      nativeType = stringNativeType(Infinity, dbType);
    } else if (isEnum) {
      const longest = Math.max(...scalar.values.map((v) => v.length));
      nativeType = stringNativeType(longest, dbType);
    } else if (scalar.type === 'string') {
      nativeType =
        generatorNativeType(scalar.defaultGenerator) ??
        stringNativeType(scalar.maxLength);
    }
    if (nativeType) {
      attributes.push(nativeType);
    }
  }

  return {
    name,
    type,
    attributes
  };
}

/**
 * The columns and the indexes of the spatial fields of a model: the GeoJSON column of each field (a string on SQL Server,
 * which has no JSON type), its bounding box columns with an index on their minimums, and with PostGIS its geometry
 * column with a GiST index.
 */
function createSpatialSchema(
  spatial: SpatialConfig,
  dbType: DatabaseType,
  storage: SpatialStorage
): { fields: PrismaSchemaField[]; index: string[] } {
  const fields: PrismaSchemaField[] = [];
  const index: string[] = [];
  const sqlServer = dbType === DatabaseType.SQLServer;

  for (const [name, field] of Object.entries(spatial)) {
    const optional = field.required === false ? '?' : '';
    const columns = spatialColumns(name);
    fields.push(
      {
        name,
        type: `${sqlServer ? 'String' : 'Json'}${optional}`,
        attributes: sqlServer
          ? nativeTypeAttributes(stringNativeType(Infinity, dbType))
          : []
      },
      ...[columns.minLng, columns.minLat, columns.maxLng, columns.maxLat].map(
        (column) => ({ name: column, type: 'Float?' })
      )
    );
    if (storage === 'postgis') {
      fields.push({
        name: columns.geom,
        type: `Unsupported("geometry(${POSTGIS_TYPES[field.type] ?? 'Geometry'}, 4326)")?`
      });
    }

    if (field.index !== false) {
      index.push(`@@index([${columns.minLng}, ${columns.minLat}])`);
      if (storage === 'postgis') {
        index.push(`@@index([${columns.geom}], type: Gist)`);
      }
    }
  }

  return { fields, index };
}

/**
 * Validates the consistency of every bidirectional relation pair linked through
 * `mappedBy`. Both sides must declare the same relation type, reference each
 * other's model, and for `oneToOne` and `oneToMany` relations exactly one side
 * must be the owner. Single-sided relations (where the mapped field does not
 * exist) are left to the back reference generation and are not validated.
 *
 * @param {Record<string, ResourceModel>} models - All resource models keyed by name.
 * @return {string[]} A list of human-readable error messages, empty when all
 * relation pairs are consistent.
 */
export function validateRelations(
  models: Record<string, ResourceModel>
): string[] {
  const errors: string[] = [];
  const visited = new Set<string>();

  for (const [name, model] of Object.entries(models)) {
    const relations = model.config?.relations ?? {};

    for (const [fieldName, relation] of Object.entries(relations)) {
      if (!models[relation.model]) {
        errors.push(
          `Relation '${name}.${fieldName}' references the model '${relation.model}', which is not defined.`
        );
        continue;
      }
      if (!relation.mappedBy) {
        continue;
      }

      const mapped =
        models[relation.model]?.config?.relations?.[relation.mappedBy];
      if (!mapped) {
        continue;
      }

      const relationLabel = `${name}.${fieldName}`;
      const mappedLabel = `${relation.model}.${relation.mappedBy}`;

      // Each pair is reachable from both of its sides, so report it only once
      const pairKey = [relationLabel, mappedLabel].sort().join('|');
      if (visited.has(pairKey)) {
        continue;
      }
      visited.add(pairKey);

      if (mapped.model !== name) {
        errors.push(
          `Relation '${relationLabel}' is mapped by '${mappedLabel}', which references model '${mapped.model}' instead of '${name}'.`
        );
        continue;
      }

      if (mapped.type !== relation.type) {
        errors.push(
          `Relation type mismatch: '${relationLabel}' is declared as '${relation.type}' but '${mappedLabel}' is declared as '${mapped.type}'.`
        );
        continue;
      }

      if (relation.type !== 'manyToMany') {
        const ownerCount = [relation, mapped].filter(isRelationOwner).length;
        if (ownerCount === 0) {
          errors.push(
            `Relation owner missing: neither '${relationLabel}' nor '${mappedLabel}' declares 'owner: true' for the '${relation.type}' relation.`
          );
        } else if (ownerCount === 2) {
          errors.push(
            `Relation owner conflict: both '${relationLabel}' and '${mappedLabel}' declare 'owner: true' for the '${relation.type}' relation.`
          );
        }
      }
    }
  }

  errors.push(...softDeleteCascadeErrors(models));

  for (const [name, model] of Object.entries(models)) {
    if (!hasSeries(model.config)) {
      continue;
    }
    if (models[`${name}Series`]) {
      errors.push(
        `Model '${name}Series' conflicts with the time series model generated for the series fields of '${name}'.`
      );
    }
    if (
      model.config.scalars?.[SERIES_RELATION_FIELD] ||
      model.config.relations?.[SERIES_RELATION_FIELD]
    ) {
      errors.push(
        `Field '${name}.${SERIES_RELATION_FIELD}' conflicts with the relation of the time series points of '${name}'.`
      );
    }
    if (model.config.series?.[SERIES_RESOURCE_FIELD]) {
      errors.push(
        `Series field '${name}.${SERIES_RESOURCE_FIELD}' conflicts with the relation of '${name}Series' to its resource.`
      );
    }
  }

  return errors;
}

/**
 * The Prisma model of the time series points of a model: the resource id and the time as the primary key, which a
 * TimescaleDB hypertable requires to include the time, a nullable column per series field, and the relation to the
 * resource, deleting its points with it.
 */
function createSeriesModel(
  name: string,
  config: ResourceModelConfig,
  idColumn: IdColumn
): string[] {
  const fields: PrismaSchemaField[] = [
    {
      name: 'resourceId',
      type: idColumn.type,
      attributes: nativeTypeAttributes(idColumn.nativeType)
    },
    { name: 'time', type: 'DateTime' },
    ...Object.entries(config.series ?? {}).map(([field, series]) => ({
      name: field,
      type: `${SERIES_PRISMA_TYPES[series.type]}?`
    }))
  ];
  const relation: PrismaSchemaField = {
    name: SERIES_RESOURCE_FIELD,
    type: name,
    attributes: [
      `@relation("${name}Series", fields: [resourceId], references: [id], onDelete: Cascade)`
    ]
  };

  const { nameLength, typeLength } = calculateMaxLengths(fields);
  const table = seriesTableName(config);

  return [
    `model ${name}Series {`,
    ...fields.map((field) => buildPrismaField(field, nameLength, typeLength)),
    ``,
    `  /// Related columns`,
    buildPrismaField(relation),
    ``,
    `  @@id([resourceId, time])`,
    ...(table !== `${name}Series` ? [``, `  @@map("${table}")`] : []),
    `}`,
    ``
  ];
}

function createRelationsSchema(
  modelName: string,
  relations: RelationConfig = {},
  idColumnOf: IdColumnResolver = defaultIdColumn
): PrismaSchemaField[] {
  const fields: PrismaSchemaField[] = [];

  for (const [name, relation] of Object.entries(relations)) {
    fields.push(
      ...createRelationSchema(
        name,
        modelName,
        relation,
        idColumnOf(relation.model)
      )
    );
  }

  return fields;
}

function createRelationSchema(
  name: string,
  modelName: string,
  relation: RelationField,
  relationIdColumn: IdColumn = defaultIdColumn()
): PrismaSchemaField[] {
  const attributes: string[] = [];
  const relationName = `${modelName}${capitalize(name)}${relation.model}`;
  const relationFieldName = `${name}Id`;
  const relationSuffix = relation.required === false ? '?' : '';
  const array = isRelationArray(relation);
  const owner = isRelationOwner(relation);

  let type: string;
  if (array) {
    type = `${relation.model}[]`;
  } else if (owner) {
    type = `${relation.model}${relationSuffix}`;
  } else {
    // The inverse side of a oneToOne relation must be optional in Prisma
    type = `${relation.model}?`;
  }

  if (owner) {
    const referentialActions: string[] = [];
    if (relation.onDelete) {
      referentialActions.push(`onDelete: ${capitalize(relation.onDelete)}`);
    }
    if (relation.onUpdate) {
      referentialActions.push(`onUpdate: ${capitalize(relation.onUpdate)}`);
    }
    const referentialConfig =
      referentialActions.length > 0 ? `, ${referentialActions.join(', ')}` : '';
    attributes.push(
      `@relation("${relationName}", fields: [${relationFieldName}], references: [id]${referentialConfig})`
    );
  } else {
    attributes.push(`@relation("${relationName}")`);
  }

  const relationFields: PrismaSchemaField[] = [
    {
      name,
      type,
      attributes
    }
  ];

  if (owner) {
    relationFields.push({
      name: relationFieldName,
      type: `${relationIdColumn.type}${relationSuffix}`,
      attributes: [
        ...(relation.type === 'oneToOne' ? ['@unique'] : []),
        ...nativeTypeAttributes(relationIdColumn.nativeType)
      ],
      foreignKey: true,
      skipIndex: relation.index === false
    });
  }

  return relationFields;
}

function createFilesSchema(
  modelName: string,
  files: FilesConfig = {},
  fileIdColumn: IdColumn = defaultIdColumn()
): PrismaSchemaField[] {
  const fields: PrismaSchemaField[] = [];

  for (const [name, file] of Object.entries(files)) {
    fields.push(...createFileSchema(name, modelName, file, fileIdColumn));
  }

  return fields;
}

function createFileSchema(
  name: string,
  modelName: string,
  file: FileField,
  fileIdColumn: IdColumn = defaultIdColumn()
): PrismaSchemaField[] {
  const attributes: string[] = [];
  const type = file.array ? 'File[]' : 'File?';
  const fileRelationName = `${modelName}${capitalize(name)}File`;
  const fileRelationFieldName = `${name}Id`;

  if (file.array) {
    attributes.push(`@relation("${fileRelationName}")`);
  } else {
    attributes.push(
      `@relation("${fileRelationName}", fields: [${fileRelationFieldName}], references: [id])`
    );
  }

  const fileFields: PrismaSchemaField[] = [
    {
      name,
      type,
      attributes
    }
  ];

  if (!file.array) {
    fileFields.push({
      name: fileRelationFieldName,
      type: `${fileIdColumn.type}?`,
      attributes: ['@unique', ...nativeTypeAttributes(fileIdColumn.nativeType)],
      foreignKey: true
    });
  }

  return fileFields;
}

function createAuditSchema(
  modelName: string,
  authModel?: ResourceModel,
  audit: AuditFields = {},
  softDelete: boolean = false
): PrismaSchemaField[] {
  const defaultAudit: AuditFields = {
    updatedAt: true,
    createdAt: true,
    createdById: true
  };
  const mergedAudit = { ...defaultAudit, ...audit };

  const fields: PrismaSchemaField[] = [];

  const authModelName = authModel?.name;

  if (mergedAudit.updatedAt) {
    fields.push({
      name: 'updatedAt',
      type: 'DateTime',
      attributes: ['@updatedAt']
    });
  }

  if (mergedAudit.createdAt) {
    fields.push({
      name: 'createdAt',
      type: 'DateTime',
      attributes: ['@default(now())']
    });
  }

  if (mergedAudit.createdById && authModelName) {
    fields.push({
      name: 'createdBy',
      type: `${authModelName}?`,
      attributes: [
        `@relation("${modelName}CreatedBy${authModelName}", fields: [createdById], references: [id])`
      ]
    });
    fields.push({
      name: 'createdById',
      type: `${prismaIdType(authModel?.config.id)}?`,
      attributes: nativeTypeAttributes(idNativeType(authModel?.config.id)),
      foreignKey: true
    });
  }

  if (softDelete) {
    fields.push({
      name: 'deletedAt',
      type: 'DateTime?'
    });

    if (authModelName) {
      fields.push({
        name: 'deletedBy',
        type: `${authModelName}?`,
        attributes: [
          `@relation("${modelName}DeletedBy${authModelName}", fields: [deletedById], references: [id])`
        ]
      });
      fields.push({
        name: 'deletedById',
        type: `${prismaIdType(authModel?.config.id)}?`,
        attributes: nativeTypeAttributes(idNativeType(authModel?.config.id)),
        foreignKey: true
      });
    }
  }

  return fields;
}

/**
 * The generated columns of a model the database has, with the expression it renders, so Prisma never alters or drops
 * them; the SQL migration of `weaver generate` adds the others.
 */
function createGeneratedColumnsSchema(
  columns: ResourceModelConfig['generatedColumns'],
  defaults: Record<string, string> = {}
): PrismaSchemaField[] {
  return Object.entries(columns ?? {}).flatMap(([name, column]) =>
    defaults[name] === undefined
      ? []
      : [
          {
            name,
            type: `Unsupported("${column.dbType}")?`,
            attributes: [`@default(dbgenerated("${defaults[name]}"))`]
          }
        ]
  );
}

/**
 * The expression indexes of a declared generated column (`expression: '"search"'`), which the SQL migration creates and
 * the schema declares by their name, so Prisma, seeing an index of a column it knows, neither drops nor creates them.
 */
function declaredColumnIndexes(
  model: ResourceModel,
  defaults: Record<string, string> = {}
): string[] {
  const table = model.config.tableName ?? model.name;
  return expressionIndexes(model).flatMap((index) => {
    const column = indexedColumn(index);
    if (!column || defaults[column] === undefined) {
      return [];
    }
    const options = [
      `[${column}]`,
      ...(index.type ? [`type: ${INDEX_TYPES[index.type]}`] : []),
      `map: ${JSON.stringify(expressionIndexName(table, index))}`
    ];
    return [`${index.unique ? '@@unique' : '@@index'}(${options.join(', ')})`];
  });
}

function createIndexSchema(
  index?: IndexConfig,
  attribute: '@@index' | '@@unique' = '@@index'
): string[] {
  const indexes: string[] = [];

  for (const idx of index ?? []) {
    // An expression index is created by a SQL migration (see generateIndexMigrations)
    if (isIndexDefinition(idx) && idx.expression) {
      continue;
    }
    const indexExpression = isIndexDefinition(idx)
      ? indexDefinitionSchema(idx, attribute)
      : `${attribute}(${
          isArray(idx)
            ? `[${idx.map((field) => indexFieldSchema(field)).join(', ')}]`
            : indexFieldSchema(idx)
        })`;
    if (!indexes.includes(indexExpression)) {
      indexes.push(indexExpression);
    }
  }

  return indexes;
}

/** Whether an entry of `index` or `unique` is a definition with options. */
function isIndexDefinition(
  entry: IndexConfig[number]
): entry is IndexDefinition {
  return typeof entry === 'object' && !isArray(entry);
}

/** The Prisma attribute of an index definition: its fields with their operator class, type, condition and name. */
function indexDefinitionSchema(
  definition: IndexDefinition,
  attribute: '@@index' | '@@unique'
): string {
  const fields = definition.fields ?? [];
  if (fields.length === 0) {
    throw new Error('An index definition takes its fields or an expression');
  }
  const options = [
    `[${fields.map((field) => indexFieldSchema(field, definition.ops)).join(', ')}]`,
    ...(definition.type ? [`type: ${INDEX_TYPES[definition.type]}`] : []),
    ...(definition.where
      ? [`where: raw(${JSON.stringify(definition.where)})`]
      : []),
    ...(definition.name ? [`map: ${JSON.stringify(definition.name)}`] : [])
  ];
  return `${attribute}(${options.join(', ')})`;
}

/** Whether a model has a partial index, which the `partialIndexes` preview feature of Prisma allows. */
function hasPartialIndex(models: Record<string, ResourceModel>): boolean {
  return Object.values(models).some((model) =>
    [...(model.config.index ?? []), ...(model.config.unique ?? [])].some(
      (entry) => isIndexDefinition(entry) && !!entry.where && !entry.expression
    )
  );
}

function leadingIndexFields(config: ResourceModelConfig): Set<string> {
  const fields = new Set<string>();
  for (const idx of [...(config.index ?? []), ...(config.unique ?? [])]) {
    const field = isIndexDefinition(idx)
      ? idx.where || idx.expression
        ? undefined
        : idx.fields?.[0]
      : isArray(idx)
        ? idx[0]
        : idx;
    if (field) {
      fields.add(INDEX_SORT_PREFIXES[field.charAt(0)] ? field.slice(1) : field);
    }
  }
  return fields;
}

function indexFieldSchema(field: string, ops?: string): string {
  const sort = INDEX_SORT_PREFIXES[field.charAt(0)];
  const name = sort && field.length > 1 ? field.slice(1) : field;
  const args = [
    ...(ops ? [`ops: raw(${JSON.stringify(ops)})`] : []),
    ...(sort && field.length > 1 ? [`sort: ${sort}`] : [])
  ];
  return args.length ? `${name}(${args.join(', ')})` : name;
}

function databaseType(): DatabaseType {
  // Read by the flattened keys, so the generator needs no import of @appweaver/data
  return resolveDatabaseType(
    (config.str('DATABASE_TYPE', '') || undefined) as DatabaseType | undefined,
    config.str('DATABASE_URL', '')
  );
}
