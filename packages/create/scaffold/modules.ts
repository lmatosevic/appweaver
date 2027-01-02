import { getDatabaseAdapter, getDatabaseUrl } from './database-config';
import { packageOverrides } from './package-versions';
import {
  defaultReleasePlatform,
  releaseConfigFile,
  releaseNextSteps
} from './release-config';
import {
  moduleNames,
  ModuleName,
  ProjectContext,
  ScaffoldError
} from './types';

/** A value of a JSON file, at a dotted path such as `config.redis.url`. */
export type ConfigEntry = [path: string, value: unknown];

/** The values a module sets in a JSON file of the project other than its config file, skipped when it is missing. */
export type JsonFileEntries = {
  file: string;
  enabled: ConfigEntry[];
  disabled: ConfigEntry[];
};

/** An optional module a project is scaffolded with, or adds and removes later. */
export type ModuleDefinition = {
  name: ModuleName;
  description: string;
  /** The npm packages the module installs, marking it as enabled. */
  packages: string[];
  /** The modules it cannot run without. */
  requires: ModuleName[];
  /** The config values set while the module is enabled. */
  enabledConfig: (context: ProjectContext) => ConfigEntry[];
  /** The config values set while the module is disabled. */
  disabledConfig: ConfigEntry[];
  /** The npm packages it installs that depend on the project, i.e. the driver adapter of its database. */
  projectPackages?: (context: ProjectContext) => string[];
  /** The values of the other JSON files of the project, i.e. the scripts of package.json. */
  jsonFiles?: (context: ProjectContext) => JsonFileEntries[];
  /** The directories and generated files the module owns, deleted whatever their contents when it is removed. */
  directories?: string[];
  /** The directories among them holding the files written in the project, reported when they are deleted. */
  projectDirs?: string[];
  /** The file whose presence marks a module without packages as enabled. */
  marker?: string;
  /** The config value whose presence marks a module without packages and files as enabled. */
  configMarker?: string;
  /** What the module adds to the database, so adding it to a project calls for a migration. */
  migrates?: string;
  /** The module it adds that with, for a module working without it: the migration is called for with both only. */
  migratesWith?: ModuleName;
  /** What else is left to do by hand once the module is added to a project, printed by `weaver module add`. */
  nextSteps?: (context: ProjectContext) => string[];
};

const bunE2eScript =
  'bun test ./test/e2e --reporter=junit --reporter-outfile=./reports/e2e.xml';

export const modules: Record<ModuleName, ModuleDefinition> = {
  data: {
    name: 'data',
    description:
      'Prisma database with the resources, the User auth model and the seeders, otherwise no database',
    packages: [
      '@appweaver/data',
      '@appweaver/sharp',
      '@prisma/client',
      'prisma'
    ],
    requires: [],
    enabledConfig: ({ database, name }) => [
      ['config.database.url', getDatabaseUrl(database, name, 'dev')],
      [
        'environments.test.database.url',
        getDatabaseUrl(database, name, 'test')
      ],
      [
        'environments.test.database.schemaPath',
        './temp/database/schema.prisma'
      ],
      [
        'environments.test.database.migrationsDirPath',
        './temp/database/migrations'
      ],
      [
        'environments.test.database.clientOutputDirPath',
        './temp/database/client'
      ],
      ['environments.test.storage.path', './temp/storage']
    ],
    disabledConfig: [],
    projectPackages: ({ database, runtime }) => [
      getDatabaseAdapter(database, runtime)
    ],
    jsonFiles: ({ runtime, database }) => [
      {
        file: 'package.json',
        enabled: [
          // The native build of the SQLite driver adapter of Node
          ...(runtime === 'node' && database === 'sqlite'
            ? ([['allowScripts.better-sqlite3', true]] as ConfigEntry[])
            : []),
          // The patched versions of the vulnerable dependencies of Prisma, read by npm and Bun
          ...Object.entries(packageOverrides).map(
            ([name, version]): ConfigEntry => [`overrides.${name}`, version]
          ),
          ['scripts.generate', 'weaver generate'],
          ['scripts.migrate', 'weaver migrate'],
          [
            'scripts.seed',
            runtime === 'bun' ? 'weaver seed' : 'weaver seed --build-project'
          ],
          // A fresh deployment on a scratch database: every migration, then every seeder
          [
            'scripts.verify',
            runtime === 'bun'
              ? 'weaver migration verify'
              : 'weaver migration verify --build-project'
          ],
          // The test database is set up before the end-to-end tests, and torn down after them
          ...(runtime === 'bun'
            ? ([
                [
                  'scripts.e2e',
                  `${bunE2eScript} --preload ./test/e2e/support/preload.ts`
                ]
              ] as ConfigEntry[])
            : [])
        ],
        disabled: [
          // Without models, only the JSON Schema of appweaver.json is generated
          ['scripts.generate', 'weaver generate --config-schema'],
          ...(runtime === 'bun'
            ? ([['scripts.e2e', bunE2eScript]] as ConfigEntry[])
            : [])
        ]
      },
      {
        file: 'test/e2e/jest.e2e-config.json',
        enabled: [
          ['globalSetup', '<rootDir>/test/e2e/support/setup.ts'],
          ['globalTeardown', '<rootDir>/test/e2e/support/teardown.ts'],
          // One file at a time, since the reset of a file drops the database of the files running beside it
          ['maxWorkers', 1]
        ],
        disabled: []
      }
    ],
    directories: ['database', 'src/types/generated.ts'],
    projectDirs: ['database/migrations', 'database/seeders'],
    migrates: 'the table of the seeders'
  },
  web: {
    name: 'web',
    description:
      'Fastify HTTP server with the resource routes, authentication and Swagger, otherwise no server',
    packages: ['@appweaver/web'],
    requires: ['data'],
    enabledConfig: ({ host, port }) => [
      ['config.server.host', host ?? '0.0.0.0'],
      ['config.server.port', port],
      ['environments.test.server.listen', false]
    ],
    disabledConfig: [],
    migrates: 'the User model with its roles, permissions, API keys and tokens',
    nextSteps: ({ runtime }) => [
      `Run "${runtime === 'bun' ? 'bun' : 'npm'} run seed" once the database is migrated, to create the roles and the admin user.`
    ]
  },
  redis: {
    name: 'redis',
    description:
      'Redis connection (IoRedis) for the cache, rate limit and queue, otherwise in memory',
    packages: ['@appweaver/redis'],
    requires: [],
    enabledConfig: () => [
      ['config.memory.redis.url', 'redis://${REDIS_HOST:-localhost}:6379/0'],
      // The tests run without a Redis, the pub/sub of the job results and the realtime events included
      ['environments.test.memory.provider', 'memory'],
      ['environments.test.pubsub.provider', 'memory']
    ],
    disabledConfig: []
  },
  queue: {
    name: 'queue',
    description: 'BullMQ queue on Redis, otherwise the in-memory queue',
    packages: ['@appweaver/bullmq'],
    requires: ['redis'],
    enabledConfig: () => [['environments.test.queue.provider', 'memory']],
    disabledConfig: []
  },
  scheduler: {
    name: 'scheduler',
    description: 'Cron job scheduler, otherwise disabled',
    packages: ['@appweaver/cron'],
    requires: [],
    enabledConfig: () => [['environments.test.scheduler.autoStartJob', false]],
    disabledConfig: []
  },
  mailer: {
    name: 'mailer',
    description:
      'SMTP mailer (Nodemailer) of the account emails, otherwise disabled',
    packages: ['@appweaver/nodemailer'],
    requires: [],
    // Logged instead of sent while developing and testing, without an SMTP server, the json mailer still needing a
    // sender; production sets its own
    enabledConfig: () => [
      ['environments.dev.mailer.provider', 'json'],
      ['environments.dev.mailer.senderAddress', 'no-reply@example.com'],
      ['environments.test.mailer.provider', 'json'],
      ['environments.test.mailer.senderAddress', 'no-reply@example.com']
    ],
    disabledConfig: [],
    nextSteps: () => [
      'Set MAILER_SENDER_ADDRESS and the SMTP server (MAILER_SMTP_HOST, MAILER_SMTP_PORT, MAILER_SMTP_USER, MAILER_SMTP_PASSWORD) of production to send the account emails, logged in the dev and test environments.'
    ]
  },
  sms: {
    name: 'sms',
    description:
      'Twilio SMS sender of the SMS 2FA codes and the phone verification, otherwise disabled',
    packages: ['@appweaver/twilio'],
    requires: [],
    // Logged instead of sent while developing and testing, without a Twilio account
    enabledConfig: () => [
      ['environments.dev.sms.provider', 'json'],
      ['environments.test.sms.provider', 'json']
    ],
    disabledConfig: []
  },
  s3: {
    name: 's3',
    description:
      'S3 file storage in a bucket of AWS S3, Cloudflare R2, SeaweedFS or another S3-compatible service, for several servers, otherwise the local disk',
    packages: ['@appweaver/s3'],
    requires: [],
    // On the local disk while developing and testing, without a bucket
    enabledConfig: () => [
      ['environments.dev.storage.provider', 'local'],
      ['environments.test.storage.provider', 'local']
    ],
    disabledConfig: [],
    nextSteps: () => [
      'Set STORAGE_S3_BUCKET, STORAGE_S3_REGION and the keys of the bucket (STORAGE_S3_ACCESS_KEY_ID, STORAGE_S3_SECRET_ACCESS_KEY, with STORAGE_S3_ENDPOINT for a service other than AWS S3) of production to store the files there, on the local disk in the dev and test environments.',
      'On several servers, set SECURITY_JWT_SECRET from a secret of the platform instead of the key files of the storage directory.'
    ]
  },
  payments: {
    name: 'payments',
    description:
      'Online payments through Stripe: one-time and recurring payments, saved payment methods, refunds, webhooks and the payment emails, on the built-in fake gateway until the Stripe keys are set',
    packages: ['@appweaver/payments', '@appweaver/stripe'],
    requires: ['data'],
    // Never a real gateway while testing, whatever keys the environment holds
    enabledConfig: () => [
      ['environments.test.payments.defaultGateway', 'fake']
    ],
    disabledConfig: [],
    migrates: 'the models of the payments',
    nextSteps: () => [
      'Set PAYMENTS_GATEWAYS_STRIPE_SECRET_KEY, PAYMENTS_GATEWAYS_STRIPE_PUBLIC_KEY and PAYMENTS_GATEWAYS_STRIPE_WEBHOOK_SECRET in .env to take the payments with Stripe, on the built-in fake gateway until then.'
    ]
  },
  templates: {
    name: 'templates',
    description:
      'Handlebars templates in templates/, with the account email templates when the mailer is enabled',
    packages: ['@appweaver/handlebars'],
    requires: [],
    enabledConfig: () => [['environments.dev.template.cache', false]],
    disabledConfig: [],
    directories: ['templates']
  },
  locales: {
    name: 'locales',
    description:
      'Translation files in locales/, with the account email texts when the mailer is enabled, otherwise the English texts are written into the templates',
    packages: [],
    requires: [],
    enabledConfig: () => [],
    disabledConfig: [],
    directories: ['locales'],
    marker: 'locales'
  },
  timeseries: {
    name: 'timeseries',
    description:
      'Time series fields of the models (series) in the database, on TimescaleDB with PostgreSQL, otherwise none',
    packages: [],
    requires: ['data'],
    enabledConfig: ({ database }) => [
      [
        'config.timeseries.provider',
        database === 'postgresql' ? 'timescale' : 'database'
      ]
    ],
    disabledConfig: [],
    configMarker: 'config.timeseries.provider',
    // No table until a model has series fields
    nextSteps: (context) => [
      `Run "${weaver(context)} generate", then "${weaver(context)} migration new <name>" once a model declares series fields: each such model gets its <Model>Series table.`
    ]
  },
  telemetry: {
    name: 'telemetry',
    description:
      'OpenTelemetry traces, metrics and logs exported over OTLP, otherwise no telemetry is exported',
    packages: ['@appweaver/opentelemetry'],
    requires: [],
    // Neither recorded nor exported while testing
    enabledConfig: () => [
      ['config.telemetry.endpoint', 'http://${OTEL_HOST:-localhost}:4318'],
      ['environments.test.telemetry.enabled', false]
    ],
    disabledConfig: []
  },
  realtime: {
    name: 'realtime',
    description:
      'Realtime channels, resource events and actions over WebSocket and Server-Sent Events, on the Redis pub/sub with the redis module, otherwise none',
    packages: ['@appweaver/realtime'],
    requires: ['web'],
    enabledConfig: () => [],
    disabledConfig: []
  },
  ai: {
    name: 'ai',
    description:
      'AI models of OpenAI-compatible endpoints (a local Ollama, OpenRouter, OpenAI, ...) through AiService, the mock model while testing',
    packages: ['@appweaver/ai', '@appweaver/openai'],
    requires: [],
    // A local Ollama while developing, the built-in mock without a model while testing
    enabledConfig: () => [
      ['config.ai.endpoints.local.preset', 'ollama'],
      [
        'config.ai.endpoints.local.baseUrl',
        'http://${OLLAMA_HOST:-localhost}:11434/v1'
      ],
      ['config.ai.defaultModel', 'local:qwen3:0.6b'],
      ['environments.test.ai.defaultModel', 'mock:echo']
    ],
    disabledConfig: []
  },
  blockchain: {
    name: 'blockchain',
    description:
      'Blockchain networks, wallets and smart contracts of the EVM chains (viem) through BlockchainService, on the built-in mock network until a network is set',
    packages: ['@appweaver/blockchain', '@appweaver/ethereum'],
    requires: [],
    // Never a real chain while testing, whatever networks and keys the environment holds
    enabledConfig: () => [
      ['environments.test.blockchain.defaultNetwork', 'mock'],
      ['environments.test.blockchain.defaultWallet', 'mock']
    ],
    disabledConfig: [],
    migrates: 'the sent transactions and the contract events of the blockchain',
    migratesWith: 'data',
    nextSteps: () => [
      'Set BLOCKCHAIN_NETWORKS_MAINNET_RPC_URLS and BLOCKCHAIN_WALLETS_TREASURY_PRIVATE_KEY in .env to reach a chain with a wallet, on the built-in mock network until then.'
    ]
  },
  messaging: {
    name: 'messaging',
    description:
      'Messages of the mailboxes (IMAP) and other channels: read on demand through MessagingService, handed to the listeners of onMessage as they arrive, and sent on any channel through the queue, on the built-in memory channel until a channel is set',
    packages: ['@appweaver/messaging', '@appweaver/imap'],
    requires: [],
    // Never a real mailbox while testing, whatever channels the environment holds: a test reads the memory channel
    enabledConfig: () => [
      ['environments.test.messaging.receiveEnabled', false]
    ],
    disabledConfig: [],
    migrates: 'the received messages of the messaging channels',
    migratesWith: 'data',
    nextSteps: () => [
      'Set MESSAGING_CHANNELS_INBOX_DRIVER=imap with MESSAGING_CHANNELS_INBOX_HOST, _USERNAME and _PASSWORD in .env to read a mailbox, and register the listeners with onMessage, on the built-in memory channel until then.'
    ]
  },
  mcp: {
    name: 'mcp',
    description:
      'MCP server of the AI agents at /mcp: the resource actions of the mcp route config and the custom tools, otherwise none',
    packages: ['@appweaver/mcp'],
    requires: ['web'],
    enabledConfig: () => [],
    disabledConfig: []
  },
  docker: {
    name: 'docker',
    description:
      'Dockerfile, docker-compose.yml with the database and Redis services of the enabled modules, and start.sh',
    packages: [],
    requires: [],
    enabledConfig: () => [],
    disabledConfig: [],
    marker: 'Dockerfile'
  },
  kubernetes: {
    name: 'kubernetes',
    description:
      'Helm chart in chart/ deploying the Docker image to Kubernetes, with the service, the migrations, the worker instances and the volumes of the enabled modules',
    packages: [],
    requires: ['docker'],
    enabledConfig: () => [],
    disabledConfig: [],
    marker: 'chart/Chart.yaml',
    nextSteps: ({ name }) => [
      `Build the image and push it to a registry of the cluster, set image.repository, the hosts and the secrets of chart/values.yaml in a values file of the deployment, then run "helm upgrade --install ${name} ./chart -f <values-file>".`
    ]
  },
  release: {
    name: 'release',
    description:
      'Releases by semantic-release: .releaserc.yml working out the version from the conventional commits, pushing the Docker image of it and tagging the commit, with the pipeline of the release platform (GitHub Actions, GitLab CI, or none)',
    packages: [],
    requires: ['docker'],
    enabledConfig: () => [],
    disabledConfig: [],
    marker: releaseConfigFile,
    nextSteps: ({ releasePlatform }) =>
      releaseNextSteps(releasePlatform ?? defaultReleasePlatform)
  }
};

/**
 * The modules a new project is created with besides the ones added, a web API with its database. `--exclude data web`
 * leaves them out for the minimal application of the core module.
 */
export const defaultModules: ModuleName[] = ['data', 'web'];

/**
 * Parses module names, given one per value or separated by commas.
 *
 * @param {string[]} values - The module names.
 * @return {ModuleName[]} The modules, in the order they are applied.
 * @throws {ScaffoldError} When a name is not a module.
 */
export function parseModuleNames(values: string[]): ModuleName[] {
  const names = values
    .flatMap((value) => value.split(','))
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);

  const unknown = names.filter(
    (name) => !moduleNames.includes(name as ModuleName)
  );
  if (unknown.length > 0) {
    throw new ScaffoldError(
      `Unknown module: ${unknown.join(', ')}. Must be one of following: ${moduleNames.join(', ')}.`
    );
  }

  return sortModules(names as ModuleName[]);
}

/** Sorts the modules in the order they are applied, without duplicates. */
export function sortModules(names: Iterable<ModuleName>): ModuleName[] {
  const set = new Set(names);
  return moduleNames.filter((name) => set.has(name));
}

/**
 * Adds the modules the selected ones require, leaving out the excluded ones.
 *
 * @param {ModuleName[]} selected - The selected modules.
 * @param {ModuleName[]} [excluded=[]] - The modules to leave out of the selection.
 * @return {{ modules: ModuleName[]; required: [ModuleName, ModuleName][] }} The modules in the order they are
 * applied, and every required module the selection did not contain, paired with a module requiring it.
 * @throws {ScaffoldError} When an excluded module is required by a selected one.
 */
export function resolveModules(
  selected: ModuleName[],
  excluded: ModuleName[] = []
): { modules: ModuleName[]; required: [ModuleName, ModuleName][] } {
  const result = new Set(selected.filter((name) => !excluded.includes(name)));
  const required: [ModuleName, ModuleName][] = [];

  const pending = [...result];
  while (pending.length > 0) {
    const name = pending.shift()!;
    for (const requirement of modules[name].requires) {
      if (excluded.includes(requirement)) {
        throw new ScaffoldError(
          `Module ${name} requires ${requirement}, exclude ${name} as well.`
        );
      }
      if (!result.has(requirement)) {
        result.add(requirement);
        required.push([requirement, name]);
        pending.push(requirement);
      }
    }
  }

  return { modules: sortModules(result), required };
}

/**
 * Finds the modules that stay enabled while requiring one of the removed modules.
 *
 * @param {ModuleName[]} removed - The modules to remove.
 * @param {ModuleName[]} enabled - The enabled modules.
 * @return {[ModuleName, ModuleName][]} Every remaining module paired with a removed module it requires.
 */
export function findDependents(
  removed: ModuleName[],
  enabled: ModuleName[]
): [ModuleName, ModuleName][] {
  const dependents: [ModuleName, ModuleName][] = [];
  for (const name of enabled) {
    if (removed.includes(name)) {
      continue;
    }
    for (const requirement of modules[name].requires) {
      if (removed.includes(requirement)) {
        dependents.push([name, requirement]);
      }
    }
  }
  return dependents;
}

/**
 * The modules whose tables a change of modules adds to or drops from the database: the changed ones, and for a module
 * adding its tables with another one (`migratesWith`), only while both are enabled, whichever of the two changes.
 */
function migratingModules(
  changed: ModuleName[],
  enabled: ModuleName[]
): ModuleName[] {
  const migrates = (name: ModuleName): boolean => {
    const { migrates, migratesWith } = modules[name];
    return !!migrates && (!migratesWith || enabled.includes(migratesWith));
  };
  return [
    ...changed.filter(migrates),
    ...sortModules(enabled).filter(
      (name) =>
        !changed.includes(name) &&
        migrates(name) &&
        changed.includes(modules[name].migratesWith!)
    )
  ];
}

/** The command running the CLI in a project, where it is no command of the shell. */
function weaver({ runtime }: ProjectContext): string {
  return runtime === 'bun' ? 'bun weaver' : 'npx weaver';
}

export type NextStepsOptions = {
  /** The modules the project has enabled once the modules are added. Default: the added ones. */
  enabled?: ModuleName[];
  /** The name of the migration. Default: `add_<modules>`. */
  migrationName?: string;
  /** Whether `weaver generate` ran already, as `create-appweaver` runs it once the dependencies are installed. */
  generated?: boolean;
};

/**
 * Lists what is left to do by hand once modules are added to a project: one migration for everything the modules
 * add to the database, then the steps of each module.
 *
 * @param {ModuleName[]} added - The added modules.
 * @param {ProjectContext} context - The project the modules were added to.
 * @param {NextStepsOptions} [options] - The enabled modules, the name of the migration, and whether the Prisma
 * schema is generated.
 * @return {string[]} The steps, the migration first.
 */
export function moduleNextSteps(
  added: ModuleName[],
  context: ProjectContext,
  options: NextStepsOptions = {}
): string[] {
  const migrated = migratingModules(added, options.enabled ?? added);
  const name = options.migrationName ?? `add_${migrated.join('_')}`;
  const migration =
    migrated.length > 0
      ? [
          `Run ${options.generated ? '' : `"${weaver(context)} generate", then `}"${weaver(context)} migration new ` +
            `${name}" to add to the database: ${migrated.map((module) => modules[module].migrates).join(', ')}.`
        ]
      : [];
  return [
    ...migration,
    ...added.flatMap((module) => modules[module].nextSteps?.(context) ?? [])
  ];
}

/**
 * Lists what is left to do by hand once modules are removed from a project: the migration dropping what they added
 * to the database, which the removal of the `data` module leaves without its migrations.
 *
 * @param {ModuleName[]} removed - The removed modules.
 * @param {ProjectContext} context - The project the modules were removed from.
 * @param {ModuleName[]} [enabled] - The modules the project had enabled. Default: the removed ones.
 * @return {string[]} The steps.
 */
export function moduleRemovalSteps(
  removed: ModuleName[],
  context: ProjectContext,
  enabled: ModuleName[] = removed
): string[] {
  const migrated = migratingModules(removed, enabled);
  if (removed.includes('data')) {
    return [
      'The database of the project keeps its tables: drop it by hand once its data is no longer needed.'
    ];
  }
  return migrated.length > 0
    ? [
        `Run "${weaver(context)} generate", then "${weaver(context)} migration new remove_${migrated.join('_')}" ` +
          `to drop from the database: ${migrated.map((name) => modules[name].migrates).join(', ')}. Their data is ` +
          'deleted with their tables.'
      ]
    : [];
}
