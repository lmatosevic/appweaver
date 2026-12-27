/** The internals of data the CLI builds on, which can change in a minor release. */
export { pruneUnusedModels } from './resource/utils/prune-util';
export { markTenantModels } from './tenancy/tenant-scope';
export { applyModelExtensions } from './factory/extend-resources';
export { setupDatabase } from './database/setup-database';
export { prepareDatabaseReset } from './database/sqlite-adapter';
export { listFullTextTables } from './search/full-text-tables';
export type {
  SetupDatabaseParams,
  SetupDatabaseResult
} from './database/setup-database';
export {
  runSqlMigrations,
  sqlMigrationFiles
} from './sql-migration/run-sql-migrations';
export {
  droppedSqlObjects,
  sqlCreatedObjects
} from './sql-migration/sql-migrations';
export type {
  SqlMigrationFile,
  SqlMigrationResult
} from './sql-migration/sql-migrations';
