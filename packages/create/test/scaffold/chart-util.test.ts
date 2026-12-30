import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { chartState, syncChartValues } from '../../scaffold/chart-util';
import type {
  DatabaseType,
  ModuleName,
  ProjectContext
} from '../../scaffold/types';

const template = fs
  .readFileSync(
    path.join(
      __dirname,
      '../../templates/modules/kubernetes/chart/values.yaml.tpl'
    ),
    'utf8'
  )
  .replace(/\{\{LOWER_NAME\}\}/g, 'my-app');

const chartModules: ModuleName[] = [
  'data',
  'web',
  'redis',
  'queue',
  'scheduler',
  's3',
  'telemetry'
];

function context(database: DatabaseType = 'postgresql'): ProjectContext {
  return { name: 'my-app', port: 5000, runtime: 'node', database };
}

function state(names: ModuleName[], database?: DatabaseType) {
  return chartState(new Set(names), context(database));
}

/** The values file of a project with the modules, each added after the other. */
function values(names: ModuleName[], database?: DatabaseType): string {
  const enabled: ModuleName[] = ['kubernetes'];
  let content = template;
  for (const name of names) {
    const before = state(enabled, database);
    enabled.push(name);
    content = syncChartValues(content, before, state(enabled, database));
  }
  return content;
}

describe('chart-util', () => {
  describe('chartState', () => {
    test('is empty without the kubernetes module', () => {
      expect(state(chartModules)).toMatchObject({
        sections: {},
        env: {},
        secrets: {}
      });
    });

    test('has the server, the service and the ingress of the web module', () => {
      const { sections, env, secrets } = state(['kubernetes', 'web']);

      expect(Object.keys(sections)).toEqual(['server', 'service', 'ingress']);
      expect(sections.server).toContain('port: 5000');
      expect(Object.keys(env)).toEqual(['SYSTEM_ADMIN_INITIAL_EMAIL']);
      expect(Object.keys(secrets)).toEqual(['SECURITY_JWT_SECRET']);
    });

    test('runs the migrations in a job while the instances hold no volume', () => {
      const { sections, env, secrets, values } = state([
        'kubernetes',
        'data',
        's3'
      ]);

      expect(sections).toHaveProperty('migrations');
      expect(values).toContainEqual(['migrations.runIn', 'job']);
      expect(Object.keys(env)).toEqual(['DB_HOST', 'STORAGE_S3_BUCKET']);
      expect(Object.keys(secrets)).toEqual([
        'DB_PASSWORD',
        'STORAGE_S3_ACCESS_KEY_ID'
      ]);
    });

    test('runs the migrations of SQLite in the instance, without a database server', () => {
      const { sections, env, secrets, values } = state(
        ['kubernetes', 'data'],
        'sqlite'
      );

      expect(sections).toHaveProperty('migrations');
      expect(env).toEqual({});
      expect(secrets).toEqual({});
      expect(values).toEqual([
        ['persistence.enabled', true],
        ['persistence.paths', ['storage', 'data']],
        ['migrations.runIn', 'initContainer']
      ]);
    });

    test('keeps the files on a volume unless they are in a bucket', () => {
      expect(state(['kubernetes', 'data']).values).toContainEqual([
        'persistence.enabled',
        true
      ]);
      expect(state(['kubernetes', 'data']).values).toContainEqual([
        'migrations.runIn',
        'initContainer'
      ]);
      expect(state(['kubernetes', 'data', 's3']).values).toEqual([
        ['persistence.enabled', false],
        ['persistence.paths', ['storage']],
        ['migrations.runIn', 'job']
      ]);
      expect(state(['kubernetes', 'data', 's3'], 'sqlite').values).toEqual([
        ['persistence.enabled', true],
        ['persistence.paths', ['data']],
        ['migrations.runIn', 'initContainer']
      ]);
    });

    test.each<[ModuleName[], boolean, boolean]>([
      [['queue'], true, false],
      [['scheduler'], false, true],
      [['queue', 'scheduler'], true, true]
    ])('has the worker of a server with %s', (modules, queue, scheduler) => {
      const { sections, values } = state([
        'kubernetes',
        'web',
        's3',
        ...modules
      ]);

      expect(sections).toHaveProperty('worker');
      expect(values).toEqual(
        expect.arrayContaining([
          ['worker.enabled', true],
          ['worker.queue', queue],
          ['worker.scheduler', scheduler]
        ])
      );
    });

    test('has no worker without a server or without background work', () => {
      expect(state(['kubernetes', 'queue', 'scheduler']).sections).toEqual({});
      expect(state(['kubernetes', 'web']).sections).not.toHaveProperty(
        'worker'
      );
    });

    test('turns the worker off while the instances share a volume', () => {
      expect(
        state(['kubernetes', 'web', 'data', 'queue']).values
      ).toContainEqual(['worker.enabled', false]);
    });
  });

  describe('syncChartValues', () => {
    test('keeps the template of a project without the modules', () => {
      expect(values([])).toBe(template);
    });

    test('writes the values of every module', () => {
      expect(parse(values(chartModules))).toMatchObject({
        env: {
          NODE_ENV: 'prod',
          DB_HOST: '',
          REDIS_HOST: '',
          OTEL_HOST: '',
          SYSTEM_ADMIN_INITIAL_EMAIL: 'admin@example.com',
          STORAGE_S3_BUCKET: '',
          STORAGE_S3_REGION: '',
          STORAGE_S3_ENDPOINT: ''
        },
        secrets: {
          DB_PASSWORD: '',
          SECURITY_JWT_SECRET: '',
          STORAGE_S3_ACCESS_KEY_ID: '',
          STORAGE_S3_SECRET_ACCESS_KEY: ''
        },
        server: { port: 5000 },
        service: { type: 'ClusterIP', port: 80 },
        ingress: { enabled: false },
        migrations: { enabled: true, runIn: 'job', seed: true },
        worker: { enabled: true, queue: true, scheduler: true },
        persistence: { enabled: false, paths: ['storage'] }
      });
    });

    test('keeps the sections and the variables in one order, whatever the order of the modules', () => {
      const content = values(chartModules);

      expect(values([...chartModules].reverse())).toBe(content);
      expect(Object.keys(parse(content))).toEqual([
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
      ]);
      // Every entry keeps its comment above it
      expect(content).toContain(
        'secrets:\n  # Password of the database user\n  DB_PASSWORD: ""\n  # Secret signing the tokens'
      );
    });

    test.each<DatabaseType>(['postgresql', 'sqlite'])(
      'restores the template once the modules of a %s project are removed',
      (database) => {
        let content = values(chartModules, database);
        const enabled: ModuleName[] = ['kubernetes', ...chartModules];
        for (const name of chartModules) {
          const before = state(enabled, database);
          enabled.splice(enabled.indexOf(name), 1);
          content = syncChartValues(content, before, state(enabled, database));
        }

        expect(content).toBe(template);
      }
    );

    test('keeps the values changed in the project', () => {
      const changed = values(['web', 'data'])
        .replace('enabled: true\n  size', 'enabled: false\n  size')
        .replace('repository: my-app', 'repository: registry.test/my-app');

      const content = syncChartValues(
        changed,
        state(['kubernetes', 'web', 'data']),
        state(['kubernetes', 'web', 'data', 's3', 'queue'])
      );

      expect(parse(content)).toMatchObject({
        image: { repository: 'registry.test/my-app' },
        persistence: { enabled: false },
        worker: { enabled: true }
      });
    });

    test('follows the modules with the values not changed in the project', () => {
      const content = syncChartValues(
        values(['web', 'data', 'queue']),
        state(['kubernetes', 'web', 'data', 'queue']),
        state(['kubernetes', 'web', 'data', 'queue', 's3'])
      );

      expect(parse(content)).toMatchObject({
        persistence: { enabled: false },
        worker: { enabled: true, queue: true, scheduler: false }
      });
    });

    test('leaves a file that is not a YAML mapping as it is', () => {
      const after = state(['kubernetes', 'web']);

      expect(syncChartValues('- one\n', state(['kubernetes']), after)).toBe(
        '- one\n'
      );
      expect(syncChartValues('a: [', state(['kubernetes']), after)).toBe(
        'a: ['
      );
    });

    test('skips the values of a section removed from the project', () => {
      const content = syncChartValues(
        'image:\n  tag: latest\n',
        state(['kubernetes']),
        state(['kubernetes', 'data'])
      );

      expect(parse(content)).toEqual({
        image: { tag: 'latest' },
        migrations: { enabled: true, runIn: 'initContainer', seed: true }
      });
    });
  });
});
