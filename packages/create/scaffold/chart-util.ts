import { isMap, Pair, Scalar, YAMLMap } from 'yaml';
import type { ModuleName, ProjectContext } from './types';
import { parseYamlDocument } from './yaml-util';

/** The values file of the Helm chart of the `kubernetes` module. */
export const chartValuesFile = 'chart/values.yaml';

/** What the enabled modules put into the values file of the chart, each entry as the YAML of its keys with their
 * comments, under the first of them. */
export type ChartState = {
  /** The top-level sections of the modules, by their key. */
  sections: Record<string, string>;
  /** The environment variables of the modules, by their name. */
  env: Record<string, string>;
  /** The secret environment variables of the modules, by their name. */
  secrets: Record<string, string>;
  /** The values following the modules, at their dotted path, while they are not changed in the project. */
  values: [path: string, value: unknown][];
};

/** The order of the top-level keys of the values file, the ones of the modules among the ones of the template. */
const sectionOrder = [
  'image',
  'imagePullSecrets',
  'replicaCount',
  'env',
  'secrets',
  'existingSecret',
  'shutdown',
  'health',
  'server',
  'service',
  'ingress',
  'migrations',
  'worker',
  'persistence',
  'podSecurityContext',
  'resources',
  'podAnnotations'
];

const envOrder = [
  'NODE_ENV',
  'DB_HOST',
  'REDIS_HOST',
  'OTEL_HOST',
  'SYSTEM_ADMIN_INITIAL_EMAIL',
  'STORAGE_S3_BUCKET'
];

const secretOrder = [
  'DB_PASSWORD',
  'SECURITY_JWT_SECRET',
  'STORAGE_S3_ACCESS_KEY_ID'
];

/**
 * Returns what a set of enabled modules puts into the values file of the chart: the server, its service and ingress
 * (`web`), the migrations (`data`), the worker instances (`web` with `queue` or `scheduler`), the hosts and the
 * secrets of the services, and the volumes of the directories kept on the disk (the files without `s3`, the SQLite
 * database), with which the migrations move from the job into the instance and the worker is off. A project without the `kubernetes` module has the values of the template alone.
 *
 * @param {ReadonlySet<ModuleName>} enabled - The enabled modules.
 * @param {ProjectContext} context - The project, with the port of its server and its database.
 * @return {ChartState} The entries of the values file.
 */
export function chartState(
  enabled: ReadonlySet<ModuleName>,
  context: ProjectContext
): ChartState {
  const has = (name: ModuleName) =>
    enabled.has('kubernetes') && enabled.has(name);
  const sqlite = context.database === 'sqlite';
  const server = has('data') && !sqlite;

  const paths = [
    ...(has('data') && !has('s3') ? ['storage'] : []),
    ...(has('data') && sqlite ? ['data'] : [])
  ];
  const persistent = paths.length > 0;
  const worker = has('web') && (has('queue') || has('scheduler'));

  return {
    sections: {
      ...(has('web') && {
        server: `
# Port the server listens on (server.port)
server:
  port: ${context.port}
`,
        service: `
# Service of the instances serving requests
service:
  type: ClusterIP
  port: 80
`,
        ingress: `
# Ingress routing the requests of a host to the service
ingress:
  enabled: false
  className: ""
  annotations: {}
  host: ""
  # Name of the TLS secret of the host, none for plain HTTP
  tlsSecretName: ""
`
      }),
      ...(has('data') && {
        migrations: `
# Migrations of the database, applied before the instances of a release start: by a job before the release is
# installed or upgraded, or by an init container of the instance while the volumes are enabled, which only the
# instance mounts (the SQLite database, the files the seeders store)
migrations:
  enabled: true
  runIn: job
  # Seed the database once it is migrated
  seed: true
`
      }),
      ...(worker && {
        worker: `
# Instances running the background work instead of the ones serving requests, which then only send the jobs: the
# same image, reached by no service. Off while the volumes are enabled, which the instances of one node mount
worker:
  enabled: true
  # Keep one replica while it runs the scheduled jobs, unless each job takes a lock
  replicaCount: 1
  # What it takes over: the workers of the queues (queue.workers), the scheduled jobs (scheduler.autoStartJob)
  queue: true
  scheduler: true
  resources: {}
`
      })
    },
    env: {
      ...(server && {
        DB_HOST: '# Host of the database server\nDB_HOST: ""\n'
      }),
      ...(has('redis') && {
        REDIS_HOST: '# Host of the Redis server\nREDIS_HOST: ""\n'
      }),
      ...(has('telemetry') && {
        OTEL_HOST: '# Host of the OpenTelemetry collector\nOTEL_HOST: ""\n'
      }),
      ...(has('web') && {
        SYSTEM_ADMIN_INITIAL_EMAIL:
          '# Admin account of the first seeding, an address of your own\nSYSTEM_ADMIN_INITIAL_EMAIL: admin@example.com\n'
      }),
      ...(has('s3') && {
        STORAGE_S3_BUCKET:
          '# Bucket of the S3 file storage\nSTORAGE_S3_BUCKET: ""\nSTORAGE_S3_REGION: ""\nSTORAGE_S3_ENDPOINT: ""\n'
      })
    },
    secrets: {
      ...(server && {
        DB_PASSWORD: '# Password of the database user\nDB_PASSWORD: ""\n'
      }),
      ...(has('web') && {
        SECURITY_JWT_SECRET:
          '# Secret signing the tokens, 32 characters or more: openssl rand -base64 48\nSECURITY_JWT_SECRET: ""\n'
      }),
      ...(has('s3') && {
        STORAGE_S3_ACCESS_KEY_ID:
          '# Access key of the bucket\nSTORAGE_S3_ACCESS_KEY_ID: ""\nSTORAGE_S3_SECRET_ACCESS_KEY: ""\n'
      })
    },
    values: [
      ['persistence.enabled', persistent],
      ['persistence.paths', persistent ? paths : ['storage']],
      ...(has('data')
        ? ([['migrations.runIn', persistent ? 'initContainer' : 'job']] as [
            string,
            unknown
          ][])
        : []),
      ...(worker
        ? ([
            ['worker.enabled', !persistent],
            ['worker.queue', has('queue')],
            ['worker.scheduler', has('scheduler')]
          ] as [string, unknown][])
        : [])
    ]
  };
}

/**
 * Brings the values file of the chart from the state of one set of modules to the state of another: the entries the
 * change adds are inserted at their place among the other ones, the entries it removes are deleted, and a value
 * following the modules is set unless it was changed in the project. Everything else keeps its values and comments.
 *
 * @param {string} content - The content of the values file.
 * @param {ChartState} before - The state of the modules enabled before the change.
 * @param {ChartState} after - The state of the modules enabled after it.
 * @return {string} The content of the values file after the change.
 */
export function syncChartValues(
  content: string,
  before: ChartState,
  after: ChartState
): string {
  const doc = parseYamlDocument(content);
  const root = doc.contents;
  if (doc.errors.length > 0 || !isMap(root)) {
    return content;
  }

  syncEntries(root, before.sections, after.sections, sectionOrder);
  for (const [key, order] of [
    ['env', envOrder],
    ['secrets', secretOrder]
  ] as const) {
    const map = root.get(key);
    if (isMap(map)) {
      syncEntries(map, before[key], after[key], order);
    }
  }

  const previous = new Map(before.values);
  for (const [key, value] of after.values) {
    const path = key.split('.');
    if (!doc.hasIn(path.slice(0, -1))) {
      continue;
    }
    const current = toJs(doc.getIn(path));
    const unchanged = !previous.has(key) || isEqual(current, previous.get(key));
    if (unchanged && !isEqual(current, value)) {
      doc.setIn(path, doc.createNode(value));
    }
  }

  return doc.toString({ lineWidth: 0 });
}

/** Inserts the entries a change adds to a map, and deletes the ones it removes. */
function syncEntries(
  map: YAMLMap,
  before: Record<string, string>,
  after: Record<string, string>,
  order: string[]
): void {
  // The comment of the first entry is read as the one of the map, and would stay above an entry inserted before it
  const first = map.items[0]?.key;
  if (map.commentBefore && first instanceof Scalar && !first.commentBefore) {
    first.commentBefore = map.commentBefore;
    map.commentBefore = undefined;
  }

  for (const [key, yaml] of Object.entries(before)) {
    if (!(key in after)) {
      for (const entry of parseEntries(yaml)) {
        map.delete(keyOf(entry));
      }
    }
  }
  for (const [key, yaml] of Object.entries(after)) {
    if (!(key in before) && !map.has(key)) {
      insertOrdered(map, key, parseEntries(yaml), order);
    }
  }
  // An empty map is written as `{}`, one with entries as a block
  map.flow = map.items.length === 0;
}

/** Inserts the keys of an entry before the first one coming after it in the order, or at the end. */
function insertOrdered(
  map: YAMLMap,
  key: string,
  entries: Pair[],
  order: string[]
): void {
  const position = order.indexOf(key);
  const index = map.items.findIndex(
    (item) => order.indexOf(keyOf(item)) > position
  );
  map.items.splice(index < 0 ? map.items.length : index, 0, ...entries);
}

/** Parses the keys of an entry with their comments and the empty line before them, which the first key of a
 * document loses. */
function parseEntries(yaml: string): Pair[] {
  const map = parseYamlDocument(`first: 0\n${yaml}`).contents as YAMLMap;
  return map.items.slice(1);
}

function keyOf(pair: Pair): string {
  return String(pair.key instanceof Scalar ? pair.key.value : pair.key);
}

/** The plain value of a node of the document. */
function toJs(node: unknown): unknown {
  return node !== null && typeof node === 'object' && 'toJSON' in node
    ? (node as { toJSON(): unknown }).toJSON()
    : node;
}

function isEqual(first: unknown, second: unknown): boolean {
  return JSON.stringify(first) === JSON.stringify(second);
}
