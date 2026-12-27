import { defineConfig } from 'prisma/config';
import { databaseConfig, migrationUrl } from '@appweaver/data/config';

export default defineConfig({
  schema: databaseConfig.SCHEMA_PATH,
  migrations: {
    path: databaseConfig.MIGRATIONS_DIR_PATH
  },
  datasource: {
    url: migrationUrl()
  }
});
