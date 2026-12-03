import { createModel } from '../../../factory/create-model';

// The SQL migrations applied by `weaver migrate`, declared so Prisma never drops their table
export default createModel({
  name: 'SqlMigration',
  tableName: '_sql_migrations',
  generateTypes: false,
  id: {
    type: 'string',
    generator: 'uuid()'
  },
  audit: {
    updatedAt: false,
    createdAt: false,
    createdById: false
  },
  scalars: {
    // `<module>/<version>_<name>` or `views/<name>`, the database suffix left out
    name: {
      type: 'string',
      unique: true,
      maxLength: 511
    },
    checksum: {
      type: 'string',
      maxLength: 64
    },
    appliedAt: {
      type: 'dateTime'
    },
    duration: {
      type: 'int'
    }
  }
});
