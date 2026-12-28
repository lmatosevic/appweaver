// Run with `weaver run` in the application: removes the products the write scenarios created, then updates the
// statistics of the database, so no run starts with the leftovers of another or an automatic vacuum.
const { injectDatabaseClient } = require('@appweaver/core');

const statistics = {
  postgresql: ['VACUUM ANALYZE'],
  mysql: ['ANALYZE TABLE `Product`'],
  sqlserver: ['UPDATE STATISTICS [Product]'],
  sqlite: ['ANALYZE']
};

module.exports = async function cleanup() {
  const db = injectDatabaseClient();
  await db.product.deleteMany({ where: { slug: { startsWith: 'bench-' } } });
  await db.auditChange?.deleteMany();
  await db.auditLog?.deleteMany();
  for (const statement of statistics[process.env.DATABASE_TYPE]) {
    await db.$executeRawUnsafe(statement);
  }
  return 0;
};
