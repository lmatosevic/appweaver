import { Type } from 'typebox';
import {
  appConfig,
  defineConfig,
  Duration,
  QueryMethod
} from '@appweaver/common';

export const resourceConfig = defineConfig(
  'resource',
  {
    /** Glob pattern for resource model files. Default: `'<srcPath>/resources/"*"/*model.ts'`. */
    MODEL_PATTERN: Type.String({
      default: '<srcPath>/resources/*/*model.ts'
    }),
    /** Glob pattern for resource service files. Default: `'<srcPath>/resources/"*"/*service.ts'`. */
    SERVICE_PATTERN: Type.String({
      default: '<srcPath>/resources/*/*service.ts'
    }),
    /** Glob pattern for resource policy files. Default: `'<srcPath>/resources/"*"/*policy.ts'`. */
    POLICY_PATTERN: Type.String({
      default: '<srcPath>/resources/*/*policy.ts'
    }),
    /** Glob pattern for resource routes files. Default: `'<srcPath>/resources/"*"/*routes.ts'`. */
    ROUTES_PATTERN: Type.String({
      default: '<srcPath>/resources/*/*routes.ts'
    }),
    /** Output path for generated TypeScript types. Default: `'<srcPath>/types/generated.ts'`. */
    GENERATED_TYPES_PATH: Type.String({
      default: '<srcPath>/types/generated.ts'
    }),
    /** HTTP methods of the resource query routes. Values: `post`, `get`, `get-post`. Default: `'post'`. */
    QUERY_METHOD: Type.Enum(QueryMethod, {
      default: QueryMethod.Post
    }),
    /** HTTP methods of the resource aggregate routes. Values: `post`, `get`, `get-post`. Default: `'post'`. */
    AGGREGATE_METHOD: Type.Enum(QueryMethod, {
      default: QueryMethod.Post
    }),
    /** Maximum number of items a bulk create, update, or delete request accepts, unless its route sets `maxItems`.
     * Default: `2000`. */
    BULK_MAX_ITEMS: Type.Integer({ default: 2000, minimum: 1 }),
    /** Timeout of the transaction a bulk request runs in, milliseconds or a duration string. Default: `5000`. */
    BULK_TRANSACTION_TIMEOUT: Duration({ default: 5000 }),
    /** Respond to a bulk request with the records it applied, the same as their single routes, or only with
     * `{ success, count }` when `false`, unless its route sets `returnRecords`. Default: `true`. */
    BULK_RETURN_RECORDS: Type.Boolean({ default: true }),
    /** Maximum number of conditions (the fields and operators) a filter holds, its nested filters included. Default:
     * `100`. */
    FILTER_MAX_CONDITIONS: Type.Integer({ default: 100, minimum: 1 }),
    /** Maximum nesting depth of a filter, every nested object or list counting as a level, the geometry of a spatial
     * operator (`_within`, `_intersects`, ...) being allowed 6 levels more. Default: `5`. */
    FILTER_MAX_DEPTH: Type.Integer({ default: 5, minimum: 1 }),
    /** Maximum number of values of a list in a filter, i.e. of an `_in` list, under the 2,100 parameters of a query of
     * SQL Server, a list of the geometry of a spatial operator up to `SPATIAL_MAX_VERTICES`. Default: `1000`. */
    FILTER_MAX_LIST_VALUES: Type.Integer({ default: 1000, minimum: 1 }),
    /** Maximum number of records the total count of a query counts, beyond which it answers this number with
     * `totalCountExact: false`. Default: `10000`. */
    COUNT_LIMIT: Type.Integer({ default: 10000, minimum: 1 }),
    /** Maximum number of records an offset page (`page`) skips, a deeper page being read with the cursors. Default:
     * `10000`. */
    MAX_OFFSET: Type.Integer({ default: 10000, minimum: 0 }),
    /** Maximum number of records the full-text search of a query matches (`textSearch: { mode: 'fts' }`), the most
     * relevant ones, under the 2,100 parameters of a query of SQL Server. Default: `1000`. */
    TEXT_SEARCH_MAX_MATCHES: Type.Integer({ default: 1000, minimum: 1 }),
    /** Maximum number of periods an aggregate splits its range into by its `interval`, at most 10,000 (a filter the
     * statement cannot express aggregating each period with a query of its own). Default: `1000`. */
    AGGREGATE_MAX_PERIODS: Type.Integer({
      default: 1000,
      minimum: 1,
      maximum: 10000
    })
  },
  {
    // The path patterns are relative to the source directory of the application
    transform: (values) => {
      const withSource = (path: string) =>
        path.replace('<srcPath>', appConfig.SOURCE_PATH);
      return {
        ...values,
        MODEL_PATTERN: withSource(values.MODEL_PATTERN),
        SERVICE_PATTERN: withSource(values.SERVICE_PATTERN),
        POLICY_PATTERN: withSource(values.POLICY_PATTERN),
        ROUTES_PATTERN: withSource(values.ROUTES_PATTERN),
        GENERATED_TYPES_PATH: withSource(values.GENERATED_TYPES_PATH)
      };
    }
  }
);
