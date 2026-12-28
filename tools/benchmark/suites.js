// What is measured. A suite is a list of configurations, each a server started again in every round, with the scenarios
// loaded on it (tools/benchmark/app/test/load/load.js) at each count of connections, or at the fixed `rates` (requests a second) of the scenarios.
//
// Every configuration runs with the response cache, the rate limit, the audit log and the telemetry off (`baseEnv` of
// run.js), so a suite turning one on measures it alone.
const reads = [
  'find',
  'query',
  'query-count',
  'query-deep-page',
  'query-filter-sort',
  'query-relation-filter',
  'query-text-search',
  'aggregate-year'
];
const basics = ['find', 'query', 'create'];
const redis = { MEMORY_PROVIDER: 'redis' };

const suites = {
  overhead: {
    title: 'Framework overhead',
    description:
      'The same routes on a bare Fastify answering static JSON, on Fastify with Prisma written by hand, and on Appweaver, running the same SQL.',
    configs: [
      { target: 'fastify', scenarios: ['find'], connections: [1, 16] },
      { target: 'fastify-prisma', scenarios: ['find', 'query'], connections: [1, 16] },
      { target: 'appweaver', scenarios: ['find', 'query'], connections: [1, 16] }
    ]
  },
  reads: {
    title: 'Reads',
    description: 'Every kind of read on PostgreSQL with 100k products.',
    configs: [
      { scenarios: reads, connections: [16] },
      { scenarios: ['find', 'query'], connections: [1, 64] }
    ]
  },
  writes: {
    title: 'Writes',
    description: 'Authenticated writes on PostgreSQL with 100k products.',
    configs: [
      { scenarios: ['create', 'update'], connections: [1, 16] },
      { scenarios: ['bulk-create'], connections: [1] }
    ]
  },
  latency: {
    title: 'Latency at a fixed load',
    description: 'The latency below saturation: requests on a fixed schedule, counted from their scheduled time.',
    configs: [{ scenarios: ['find', 'query', 'create'], rates: [300, 100, 100] }]
  },
  scaling: {
    title: 'Dataset size',
    description: 'The same queries on 10k, 100k and 1m products in PostgreSQL.',
    configs: ['10k', '100k', '1m'].map((size) => ({
      size,
      scenarios: ['find', 'query', 'query-count', 'query-deep-page', 'query-filter-sort'],
      connections: [16]
    }))
  },
  cache: {
    title: 'Response cache',
    description:
      'The same query repeated without the cache, with it in memory and in Redis, and the cost of a miss (`query`, a new filter every request).',
    configs: [
      { variant: 'off', env: {} },
      { variant: 'memory', env: { BENCHMARK_ROUTE_CACHE: 'true' } },
      { variant: 'redis', env: { BENCHMARK_ROUTE_CACHE: 'true', ...redis }, services: ['redis'] }
    ].map((config) => ({ ...config, scenarios: ['query-cached', 'query-cached-gzip', 'query'], connections: [16] }))
  },
  databases: {
    title: 'Databases',
    description: 'The same application and rows on each supported database, with the default settings of its image.',
    configs: [
      { database: 'postgresql' },
      { database: 'mysql' },
      { database: 'sqlserver' },
      // The file keeps its journal mode, so the default is set back for the next round
      { database: 'sqlite', env: { DATABASE_SQLITE_JOURNAL_MODE: 'delete' } },
      { database: 'sqlite', variant: 'wal', env: { DATABASE_SQLITE_JOURNAL_MODE: 'wal' } }
    ].map((config) => ({ ...config, scenarios: basics, connections: [16] }))
  },
  features: {
    title: 'Cost of a feature',
    description: 'One feature turned on at a time.',
    configs: [
      { variant: 'default', scenarios: basics },
      { variant: 'auth-jwt', auth: 'login', scenarios: ['find'] },
      { variant: 'auth-basic', auth: 'basic', scenarios: ['find'] },
      { variant: 'auth-api-key', auth: 'api-key', scenarios: ['find'] },
      { variant: 'rate-limit-memory', env: { RATE_LIMIT_ENABLED: 'true' }, scenarios: ['find'] },
      {
        variant: 'rate-limit-redis',
        env: { RATE_LIMIT_ENABLED: 'true', ...redis },
        services: ['redis'],
        scenarios: ['find']
      },
      { variant: 'compression', headers: { 'accept-encoding': 'gzip' }, scenarios: ['query'] },
      { variant: 'audit', env: { AUDIT_ENABLED: 'true' }, scenarios: ['create'] },
      { variant: 'telemetry', env: { TELEMETRY_ENABLED: 'true' }, scenarios: basics }
    ].map((config) => ({ ...config, connections: [16] }))
  },
  runtimes: {
    title: 'Node.js and Bun',
    description: 'The same application on each runtime, with PostgreSQL.',
    configs: ['node', 'bun'].map((runtime) => ({ runtime, scenarios: ['find', 'query'], connections: [16] }))
  }
};

/** The scenarios the soak runs in turn. */
const soakScenarios = ['find', 'query', 'query-count', 'query-filter-sort', 'create', 'update'];

module.exports = { suites, soakScenarios };
