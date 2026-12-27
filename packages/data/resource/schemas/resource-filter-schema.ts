import { TObject, TSchema, Type } from 'typebox';
import {
  AuditFields,
  capitalize,
  GEO_FIELD_GEOMETRIES,
  ResourceModel
} from '@appweaver/common';
import { context } from '@appweaver/core/internal';
import { createSchemaModel } from '@appweaver/core';
import {
  GeoLatLngSchema,
  GeoPositionSchema,
  geometrySchema
} from '../../spatial/spatial-schema';
import {
  readableModel,
  relatedSchemaName,
  relationFiltering,
  schemaModels
} from './view-util';

/** The schema name the shared field condition object is registered under. */
export const QUERY_CONDITION_SCHEMA_NAME = 'QueryCondition';

/** The schema name the shared spatial field condition object is registered under. */
export const GEO_CONDITION_SCHEMA_NAME = 'GeoCondition';

/**
 * Resolves the schema name the query filter of a model is registered under.
 *
 * @param {string} modelName The resource model name (i.e. `User`, `Post`).
 * @return {string} The query filter schema name (i.e. `UserQueryFilter`).
 */
export const queryFilterName = (modelName: string): string =>
  `${modelName}QueryFilter`;

/** The name of the filter schema of a relation leaving fields of the related model out of its output. */
export const relationQueryFilterName = (
  modelName: string,
  fieldName: string
): string => `${modelName}${capitalize(fieldName)}RelationQueryFilter`;

/** The filter schema of a relation: the related model's, or its own one when the relation omits fields. */
function relationFilterRef(
  model: ResourceModel,
  fieldName: string,
  relatedModel: string,
  omit?: string[],
  view?: string
): string {
  return omit?.length
    ? relationQueryFilterName(model.name, fieldName)
    : queryFilterName(relatedSchemaName(relatedModel, view));
}

// The primitive types a plain filter value can take. They are declared as a
// single JSON Schema type list rather than a union of typed branches, because
// the request validator coerces a value into the first branch of a typed
// union that accepts it (turning 10 into '10'), while a type list leaves a
// value that already matches one of its types untouched. The exact type of
// each field is enforced by the database layer instead.
const PRIMITIVE_TYPES = ['string', 'number', 'boolean', 'null'];

const PlainValue = (): TSchema => Type.Unsafe({ type: PRIMITIVE_TYPES });

const PlainValueList = (options: Record<string, any> = {}): TSchema =>
  Type.Unsafe({
    type: 'array',
    items: { type: PRIMITIVE_TYPES },
    ...options
  });

const Operator = (schema: TSchema, description: string): TSchema =>
  Type.Optional({ ...schema, description });

/**
 * The shared schema of a field condition object, holding the comparison
 * operators applicable to a single field. Operators combined inside the same
 * object are merged into a single database condition, and unknown operators
 * are rejected by the request validation.
 */
export const QueryConditionSchema: TObject = Type.Object(
  {
    _eq: Operator(PlainValue(), 'Matches values equal to the given value'),
    _ne: Operator(PlainValue(), 'Matches values not equal to the given value'),
    _gt: Operator(PlainValue(), 'Matches values greater than the given value'),
    _gte: Operator(
      PlainValue(),
      'Matches values greater than or equal to the given value'
    ),
    _lt: Operator(PlainValue(), 'Matches values lower than the given value'),
    _lte: Operator(
      PlainValue(),
      'Matches values lower than or equal to the given value'
    ),
    _in: Operator(
      PlainValueList(),
      'Matches values included in the given list'
    ),
    _nin: Operator(
      PlainValueList(),
      'Matches values not included in the given list'
    ),
    _between: Operator(
      PlainValueList({ minItems: 2, maxItems: 2 }),
      'Matches values inside the inclusive [min, max] range'
    ),
    _like: Operator(
      Type.String(),
      'Matches strings against an SQL LIKE pattern with % wildcards'
    ),
    _ilike: Operator(
      Type.String(),
      'Case-insensitive variant of the _like operator'
    ),
    _starts: Operator(
      Type.String(),
      'Matches strings starting with the given value'
    ),
    _ends: Operator(
      Type.String(),
      'Matches strings ending with the given value'
    ),
    _contains: Operator(
      Type.String(),
      'Matches strings containing the given value'
    ),
    _exists: Operator(
      Type.Boolean(),
      'Matches values that are not null (true) or null (false)'
    ),
    _has: Operator(PlainValue(), 'Matches lists containing the given value'),
    _hasSome: Operator(
      PlainValueList(),
      'Matches lists containing at least one of the given values'
    ),
    _hasEvery: Operator(
      PlainValueList(),
      'Matches lists containing all the given values'
    ),
    _isEmpty: Operator(
      Type.Boolean(),
      'Matches empty (true) or non-empty (false) lists'
    ),
    _not: Operator(
      Type.Union([PlainValue(), Type.Ref(QUERY_CONDITION_SCHEMA_NAME)]),
      'Negates the nested condition or plain value'
    )
  },
  {
    description:
      'Field condition object combining comparison operators on a single field'
  }
);

/**
 * The shared schema of a spatial field condition object, holding the spatial
 * operators. Operators combined inside the same object must all match, and
 * the distances are in meters.
 */
export const SpatialConditionSchema: TObject = Type.Object(
  {
    _near: Operator(
      Type.Object({
        point: Type.Union([
          GeoPositionSchema(),
          GeoLatLngSchema(),
          geometrySchema('Point')
        ]),
        maxDistance: Type.Number({ minimum: 0 }),
        minDistance: Type.Optional(Type.Number({ minimum: 0 }))
      }),
      'Matches geometries within maxDistance meters of the point (and at least minDistance away)'
    ),
    _within: Operator(
      Type.Union([geometrySchema('Polygon'), geometrySchema('MultiPolygon')]),
      'Matches geometries covered by the GeoJSON polygon or multi polygon'
    ),
    _withinBox: Operator(
      Type.Tuple([
        Type.Number({ minimum: -180, maximum: 180 }),
        Type.Number({ minimum: -90, maximum: 90 }),
        Type.Number({ minimum: -180, maximum: 180 }),
        Type.Number({ minimum: -90, maximum: 90 })
      ]),
      'Matches geometries covered by the box [minLng, minLat, maxLng, maxLat]'
    ),
    _intersects: Operator(
      Type.Union(GEO_FIELD_GEOMETRIES.geometry.map(geometrySchema)),
      'Matches geometries sharing at least a point with the GeoJSON geometry'
    ),
    _exists: Operator(
      Type.Boolean(),
      'Matches records with a geometry (true) or without one (false)'
    )
  },
  {
    description:
      'Spatial field condition object combining spatial operators on a single spatial field'
  }
);

/**
 * Builds the query filter schema of a resource model, mirroring the WHERE part
 * of a database query. Every filterable field of the model is declared
 * explicitly, so the request validation rejects every other field (including
 * hidden fields). Scalar fields accept a plain
 * value, a list of values, or a condition object, relation and file fields
 * additionally accept an id shorthand or the filter of the related model (the
 * ids only for one never in the output, see {@link relationFiltering}), and the
 * `_`-prefixed logical operators combine nested conditions recursively.
 *
 * @param {ResourceModel} model The resource model to build the filter schema
 * for.
 * @param {Object} [options] The `name` of the schema, by default the model's
 * one, and the fields it leaves out (`omit`), those a relation omits from its
 * output.
 * @return {TObject} The query filter schema of the model.
 */
export function buildQueryFilterSchema(
  model: ResourceModel,
  options: { name?: string; omit?: string[] } = {}
): TObject {
  const name = options.name ?? queryFilterName(model.name);
  // The fields a relation leaves out of its output cannot be filtered on through it, or their values could be
  // guessed one condition at a time
  const omitted = new Set(options.omit ?? []);

  const self = () => Type.Ref(name);

  const logical = (description: string) =>
    Type.Optional(Type.Union([self(), Type.Array(self())], { description }));

  const scalarValue = (description: string) =>
    Type.Optional(
      Type.Union(
        [PlainValue(), PlainValueList(), Type.Ref(QUERY_CONDITION_SCHEMA_NAME)],
        { description }
      )
    );

  // A list of related filters is declared as its own branch, so the validator
  // still rejects the unknown properties of the filters nested inside it
  const relationValue = (refName: string, description: string) =>
    Type.Optional(
      Type.Union(
        [
          PlainValue(),
          PlainValueList(),
          Type.Ref(refName),
          Type.Array(Type.Ref(refName))
        ],
        { description }
      )
    );

  const idValue = (fieldName: string) =>
    Type.Optional(
      Type.Union([PlainValue(), PlainValueList()], {
        description: `Filter by the ${fieldName} relation, matching an id or a list of ids`
      })
    );

  const properties: Record<string, TSchema> = {
    id: scalarValue('Filter by the record id')
  };

  const auditFields: AuditFields = {
    updatedAt: true,
    createdAt: true,
    createdById: true,
    ...(model.config.audit ?? {})
  };
  for (const [fieldName, included] of Object.entries(auditFields)) {
    if (included && !omitted.has(fieldName)) {
      properties[fieldName] = scalarValue(`Filter by the ${fieldName} field`);
    }
  }

  for (const [fieldName, scalar] of Object.entries(
    model.config.scalars ?? {}
  )) {
    if (scalar.hidden || omitted.has(fieldName)) {
      continue;
    }
    // JSON fields hold arbitrary nested structures, so their conditions are
    // passed through without validation
    properties[fieldName] =
      scalar.type === 'json'
        ? Type.Optional(
            Type.Any({ description: `Filter by the ${fieldName} field` })
          )
        : scalarValue(`Filter by the ${fieldName} field`);
  }

  for (const [fieldName, geo] of Object.entries(model.config.spatial ?? {})) {
    if (geo.hidden || omitted.has(fieldName)) {
      continue;
    }
    properties[fieldName] = Type.Optional(
      Type.Union([Type.Null(), Type.Ref(GEO_CONDITION_SCHEMA_NAME)], {
        description: `Filter by the ${fieldName} spatial field with the spatial operators, or null for no value`
      })
    );
  }

  for (const [fieldName, relation] of Object.entries(
    model.config.relations ?? {}
  )) {
    const filtering = relationFiltering(relation);
    if (omitted.has(fieldName) || filtering === 'none') {
      continue;
    }
    if (filtering === 'id') {
      properties[fieldName] = idValue(fieldName);
      continue;
    }
    properties[fieldName] = relationValue(
      relationFilterRef(
        model,
        fieldName,
        relation.model,
        relation.output?.omit,
        relation.output?.view
      ),
      `Filter by the ${fieldName} relation, matching an id, a list of ids, ` +
        `or a nested ${capitalize(relation.model)} filter`
    );
  }

  for (const [fieldName, file] of Object.entries(model.config.files ?? {})) {
    const filtering = relationFiltering(file);
    if (omitted.has(fieldName) || filtering === 'none') {
      continue;
    }
    if (filtering === 'id') {
      properties[fieldName] = idValue(fieldName);
      continue;
    }
    properties[fieldName] = relationValue(
      queryFilterName('File'),
      `Filter by the ${fieldName} file field, matching an id, a list of ids, ` +
        'or a nested File filter'
    );
  }

  return Type.Object(
    {
      _and: logical('Matches records satisfying all the nested conditions'),
      _or: logical('Matches records satisfying at least one nested condition'),
      _not: logical('Matches records satisfying none of the nested conditions'),
      _nor: logical(
        'Matches records satisfying none of the nested conditions (alias of _not)'
      ),
      _some: Operator(
        self(),
        'Matches records where at least one related record matches the filter'
      ),
      _every: Operator(
        self(),
        'Matches records where every related record matches the filter'
      ),
      _none: Operator(
        self(),
        'Matches records where no related record matches the filter'
      ),
      _exists: Operator(
        Type.Boolean(),
        'Matches records with a related record (true) or without one (false)'
      ),
      searchText: Operator(
        Type.String(),
        'Full-text search input resolved by the resource service'
      ),
      ...properties
    },
    {
      description: `Query filter for the ${model.name} resource`
    }
  );
}

/**
 * Registers the shared field condition schema and the query filter schema of
 * every loaded resource model on the server, so route schemas can reference
 * them by name (i.e. `UserQueryFilter`), and the filter schema of every relation
 * omitting fields of its related model (i.e. `PostAuthorRelationQueryFilter`).
 * Schemas already registered under the same name are skipped, which makes
 * repeated calls cheap.
 */
export function registerQueryFilterSchemas(): void {
  createSchemaModel(QueryConditionSchema, {
    name: QUERY_CONDITION_SCHEMA_NAME
  });
  createSchemaModel(SpatialConditionSchema, {
    name: GEO_CONDITION_SCHEMA_NAME
  });

  for (const model of schemaModels()) {
    createSchemaModel(buildQueryFilterSchema(model), {
      name: queryFilterName(model.name)
    });

    for (const [fieldName, relation] of Object.entries(
      model.config.relations ?? {}
    )) {
      const related = context.resource.models.get(capitalize(relation.model));
      const relatedModel =
        related && relation.output?.view
          ? related.views?.[relation.output.view] &&
            readableModel(related.views[relation.output.view])
          : related;
      const omit = relation.output?.omit;
      if (!relatedModel || !omit?.length) {
        continue;
      }
      const name = relationQueryFilterName(model.name, fieldName);
      createSchemaModel(buildQueryFilterSchema(relatedModel, { name, omit }), {
        name
      });
    }
  }
}
