import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import { defaultTranslations } from '../../../core/locale/default-translations';
import { disableModules, enableModules } from '../../scaffold/apply-modules';
import { createProject } from '../../scaffold/create-project';
import { loadProject } from '../../scaffold/load-project';
import { resolveModules } from '../../scaffold/modules';
import { ProjectFiles } from '../../scaffold/project-files';
import {
  DatabaseType,
  ModuleName,
  moduleNames,
  Runtime
} from '../../scaffold/types';

/**
 * The files of a project kept in memory only, like the staged changes of a project without any file on disk, so the
 * projects the tests create never touch the disk. A commit leaves the files in place.
 */
class MemoryFiles extends ProjectFiles {
  constructor(
    dir: string,
    private readonly contents = new Map<string, string>()
  ) {
    super(dir);
  }

  public override exists(file: string): boolean {
    return this.contents.has(normalize(file)) || this.list(file).length > 0;
  }

  public override read(file: string): string | undefined {
    return this.contents.get(normalize(file));
  }

  /** Kept as text, which every read returns. */
  public override write(file: string, content: string | Buffer): void {
    this.contents.set(normalize(file), content.toString());
  }

  public override remove(file: string): void {
    const rel = normalize(file);
    for (const name of [...this.contents.keys()]) {
      if (name === rel || name.startsWith(`${rel}/`)) {
        this.contents.delete(name);
      }
    }
  }

  public override list(dir: string): string[] {
    const rel = normalize(dir);
    return [...this.contents.keys()]
      .filter((name) => rel === '' || name.startsWith(`${rel}/`))
      .sort();
  }

  public override async commit(): Promise<void> {}

  /** A copy of the project, changed without changing this one. */
  public clone(): MemoryFiles {
    return new MemoryFiles(this.dir, new Map(this.contents));
  }
}

/** A project path the way {@link ProjectFiles} takes it: relative, separated by forward slashes. */
const normalize = (file: string) =>
  file
    .replace(/\\/g, '/')
    .replace(/^\.(\/|$)/, '')
    .replace(/\/$/, '');

describe('apply-modules', () => {
  let tempDir: string;
  let count = 0;
  const createdSnapshots = new Map<string, Record<string, unknown>>();
  /** The database of each project, which the data module is added with. */
  const databases = new Map<string, DatabaseType>();

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-modules-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  /** A project on disk by its directory, or one staged in memory. */
  type Project = string | ProjectFiles;

  /** Creates a project in a new directory of the temporary one. */
  const create = async (
    modules: ModuleName[],
    options: { database?: DatabaseType; runtime?: Runtime } = {}
  ): Promise<string> => {
    const dir = path.join(tempDir, `project-${count++}`);
    await createProject(projectOptions(dir, modules, options));
    databases.set(dir, options.database ?? 'postgresql');
    return dir;
  };

  /**
   * Creates a project kept in memory, since writing it to disk takes most of the time of a test. Its directory holds
   * only the reports directory every created project has, so the projects share it.
   */
  const stage = async (modules: ModuleName[]): Promise<MemoryFiles> => {
    const files = new MemoryFiles(path.join(tempDir, 'staged'));
    await createProject(projectOptions(files.dir, modules), files);
    return files;
  };

  const projectOptions = (
    dir: string,
    modules: ModuleName[],
    options: { database?: DatabaseType; runtime?: Runtime } = {}
  ) => ({
    dir,
    name: 'MyApp',
    packageName: 'my-app',
    description: 'My description',
    host: '0.0.0.0',
    port: 5000,
    database: options.database ?? 'postgresql',
    runtime: options.runtime ?? 'node',
    modules
  });

  /** Loads a project, with the database the data module is added with, like `weaver module add --database`. */
  const load = (project: Project) => {
    const loaded =
      typeof project === 'string'
        ? loadProject(project)
        : loadProject(project.dir, project);
    const dir = typeof project === 'string' ? project : project.dir;
    if (!loaded.enabled.includes('data')) {
      loaded.context.database = databases.get(dir) ?? 'postgresql';
    }
    return loaded;
  };

  /** Adds the modules one at a time, the way `weaver module add` does. */
  const add = async (project: Project, ...modules: ModuleName[]) => {
    for (const name of modules) {
      const { files, context, enabled } = load(project);
      const result = enableModules(files, context, enabled, [name]);
      await files.commit();
      expect([name, result.warnings]).toEqual([name, []]);
    }
  };

  /** Removes the modules one at a time, the way `weaver module remove` does. */
  const remove = async (project: Project, ...modules: ModuleName[]) => {
    for (const name of modules) {
      const { files, context, enabled } = load(project);
      const result = disableModules(files, context, enabled, [name]);
      await files.commit();
      expect([name, result.warnings]).toEqual([name, []]);
    }
  };

  /** Reads every file of a project, parsing the JSON files so their key order does not matter. */
  const snapshot = (project: Project): Record<string, unknown> => {
    const files =
      typeof project === 'string' ? new ProjectFiles(project) : project;
    return Object.fromEntries(
      files.list('').map((file) => {
        const content = files.read(file)!;
        return [file, file.endsWith('.json') ? JSON.parse(content) : content];
      })
    );
  };

  /** The snapshot of a created project, shared by the tests comparing the combinations of modules. */
  const createdSnapshot = async (
    modules: ModuleName[]
  ): Promise<Record<string, unknown>> => {
    const key = modules.join();
    if (!createdSnapshots.has(key)) {
      createdSnapshots.set(key, snapshot(await stage(modules)));
    }
    return createdSnapshots.get(key)!;
  };

  const read = (dir: string, file: string) =>
    fs.readFileSync(path.join(dir, file), 'utf8');

  /** The modules with the ones they require, in the order they are applied. */
  const withRequired = (...names: ModuleName[]) =>
    resolveModules(names).modules;

  /**
   * The combinations of modules compared with a created project: a fixed list of the ones that matter, since every
   * combination doubles with each module. A new module is covered alone and with every other one, a new integration
   * of two modules by listing them here.
   */
  const combinations = new Map(
    [
      // The base project, and the default one
      [],
      withRequired('web'),
      // Each module alone
      ...moduleNames.map((name) => withRequired(name)),
      // The two modules of each integration
      withRequired('data', 'docker'),
      withRequired('web', 'docker'),
      withRequired('redis', 'docker'),
      withRequired('timeseries', 'docker'),
      withRequired('templates', 'docker'),
      withRequired('locales', 'docker'),
      withRequired('templates', 'locales'),
      withRequired('web', 'templates'),
      withRequired('web', 'locales'),
      withRequired('mailer', 'templates'),
      withRequired('mailer', 'locales'),
      withRequired('sms', 'templates'),
      withRequired('sms', 'locales'),
      withRequired('mcp', 'locales'),
      // The account emails and messages, their texts in the templates or in the translations
      withRequired('web', 'mailer', 'sms', 'mcp', 'templates'),
      withRequired('web', 'mailer', 'sms', 'mcp', 'templates', 'locales'),
      // The services and files of Docker
      withRequired(
        'web',
        'queue',
        'timeseries',
        'templates',
        'locales',
        'docker'
      ),
      // The accounts and keys of .env
      withRequired('web', 'sms', 's3', 'payments', 'blockchain', 'messaging'),
      // The part of the Helm chart of each module
      withRequired('data', 'kubernetes'),
      withRequired('web', 'kubernetes'),
      withRequired('redis', 'kubernetes'),
      withRequired('queue', 'kubernetes'),
      withRequired('scheduler', 'kubernetes'),
      withRequired('s3', 'kubernetes'),
      withRequired('telemetry', 'kubernetes'),
      // The worker instances and the volumes of the chart
      withRequired('web', 'queue', 'kubernetes'),
      withRequired('web', 'scheduler', 's3', 'kubernetes'),
      // Every module
      [...moduleNames]
    ].map((modules): [string, ModuleName[]] => [
      modules.join(', ') || 'no module',
      modules
    ])
  );

  describe('enableModules', () => {
    test.each([...combinations])(
      'adds %s like a created project',
      async (_, modules) => {
        const added = await stage([]);

        // Added in the reverse order they are applied, to cover every integration
        await add(added, ...[...modules].reverse());

        expect(snapshot(added)).toEqual(await createdSnapshot(modules));
      }
    );

    test.each([
      ['sqlite', 'node'],
      ['mysql', 'node'],
      ['sqlserver', 'node'],
      ['sqlite', 'bun']
    ] as [DatabaseType, Runtime][])(
      'adds the modules to a %s %s project like a created one',
      async (database, runtime) => {
        const created = await create([...moduleNames], { database, runtime });
        const added = await create([], { database, runtime });
        await add(
          added,
          'docker',
          'kubernetes',
          'locales',
          'redis',
          'templates',
          'mailer',
          'sms',
          's3'
        );
        await add(added, 'data', 'scheduler', 'queue', 'web');
        await add(
          added,
          'timeseries',
          'telemetry',
          'realtime',
          'messaging',
          'blockchain',
          'ai',
          'mcp',
          'payments'
        );

        expect(snapshot(added)).toEqual(snapshot(created));
      }
    );

    test('skips the existing files that differ, unless forced', async () => {
      const dir = await create([]);
      fs.writeFileSync(path.join(dir, 'Dockerfile'), 'FROM scratch\n');

      const { files, context, enabled } = loadProject(dir);
      expect(enabled).toEqual(['docker']);

      const skipped = enableModules(files, context, [], ['docker']);
      expect(skipped.warnings).toEqual([
        'Skipped the existing file Dockerfile'
      ]);
      expect(files.read('Dockerfile')).toBe('FROM scratch\n');

      const forced = enableModules(files, context, [], ['docker'], {
        force: true
      });
      expect(forced.warnings).toEqual([]);
      expect(files.read('Dockerfile')).toContain('FROM node:');
    });

    test('restores the translation calls of the unchanged templates only', async () => {
      const dir = await create(['mailer', 'templates']);
      const edited = 'templates/emails/verify-email.subject.hbs';
      fs.writeFileSync(path.join(dir, edited), 'Welcome!\n');

      await add(dir, 'locales');

      expect(read(dir, edited)).toBe('Welcome!\n');
      expect(
        read(dir, 'templates/emails/password-reset.subject.hbs')
      ).toContain('{{t "emails.passwordReset.subject"}}');
    });

    test('keeps no placeholder beside the email templates', async () => {
      const dir = await create(['templates']);

      await add(dir, 'mailer');

      expect(fs.existsSync(path.join(dir, 'templates', '.gitkeep'))).toBe(
        false
      );
      expect(fs.existsSync(path.join(dir, 'templates', 'emails'))).toBe(true);
    });

    test('adds the email translations with the mailer only', async () => {
      const dir = await create(['locales']);
      expect(JSON.parse(read(dir, 'locales/en.json'))).toEqual({});

      await add(dir, 'mailer');

      expect(JSON.parse(read(dir, 'locales/en.json'))).toEqual({
        emails: defaultTranslations.emails
      });
    });

    test('keeps the existing translations, unless forced', async () => {
      const dir = await create(['locales']);
      fs.writeFileSync(
        path.join(dir, 'locales', 'en.json'),
        JSON.stringify({ emails: { greeting: 'Hi,' }, page: { title: 'Home' } })
      );

      await add(dir, 'mailer');

      const translations = JSON.parse(read(dir, 'locales/en.json'));
      expect(translations.emails.greeting).toBe('Hi,');
      expect(translations.emails.footer).toBe(
        'This email was sent by {appName}.'
      );
      expect(translations.page).toEqual({ title: 'Home' });

      await remove(dir, 'mailer');
      const { files, context, enabled } = loadProject(dir);
      enableModules(files, context, enabled, ['mailer'], { force: true });
      await files.commit();

      expect(JSON.parse(read(dir, 'locales/en.json'))).toEqual({
        emails: defaultTranslations.emails,
        page: { title: 'Home' }
      });
    });

    test('replaces the end-to-end test of the base project with the one of the server', async () => {
      const dir = await create(['data']);
      const base = read(dir, 'test/e2e/main.test.ts');
      expect(base).toContain('HealthService');

      await add(dir, 'web');
      expect(read(dir, 'test/e2e/main.test.ts')).toContain("url: '/api'");

      await remove(dir, 'web');
      expect(read(dir, 'test/e2e/main.test.ts')).toBe(base);
    });

    test('adds the database password of the server databases only', async () => {
      const dir = await create([]);
      await add(dir, 'data');
      expect(read(dir, '.env')).toContain('DB_PASSWORD=my-app\n');
      expect(read(dir, '.env.example')).toContain('DB_PASSWORD=my-app\n');
      expect(read(dir, '.gitignore')).not.toContain('/data/*.db');

      const sqlite = await create([], { database: 'sqlite' });
      await add(sqlite, 'data');
      expect(read(sqlite, '.env')).toBe('NODE_ENV=dev\n');
      expect(read(sqlite, '.gitignore')).toContain('/data/*.db\n');
      expect(fs.existsSync(path.join(sqlite, 'data', '.gitkeep'))).toBe(true);
    });

    test('reports whether the dependencies changed', async () => {
      const dir = await create([]);
      const { files, context } = loadProject(dir);

      expect(
        enableModules(files, context, [], ['locales']).packagesChanged
      ).toBe(false);
      expect(
        enableModules(files, context, ['locales'], ['mailer']).packagesChanged
      ).toBe(true);
    });
  });

  describe('time series', () => {
    const config = (dir: string) => JSON.parse(read(dir, 'appweaver.json'));

    test('runs the time series of PostgreSQL in TimescaleDB', async () => {
      const dir = await create(['data', 'docker', 'timeseries']);

      expect(config(dir).config.timeseries).toEqual({ provider: 'timescale' });
      expect(read(dir, 'docker-compose.yml')).toContain(
        'image: timescale/timescaledb:'
      );

      await remove(dir, 'timeseries');
      expect(config(dir).config.timeseries).toBeUndefined();
      expect(read(dir, 'docker-compose.yml')).toContain('image: postgres:');
    });

    test('keeps the time series of another database in the database', async () => {
      const dir = await create(['data', 'timeseries'], { database: 'sqlite' });

      expect(config(dir).config.timeseries).toEqual({ provider: 'database' });
      expect(loadProject(dir).enabled).toEqual(['data', 'timeseries']);
    });
  });

  describe('disableModules', () => {
    test.each([...combinations])(
      'removes the other modules, leaving %s like a created project',
      async (_, modules) => {
        const removed = await stage([...moduleNames]);

        await remove(
          removed,
          ...moduleNames.filter((name) => !modules.includes(name)).reverse()
        );

        expect(snapshot(removed)).toEqual(await createdSnapshot(modules));
      }
    );

    test('deletes the template, translation and Docker files', async () => {
      const dir = await create([...moduleNames]);
      fs.writeFileSync(path.join(dir, 'templates', 'page.html.hbs'), '<p/>');
      fs.writeFileSync(path.join(dir, 'locales', 'de.json'), '{}');

      await remove(dir, 'templates', 'locales', 'docker');

      for (const file of [
        'templates',
        'locales',
        'Dockerfile',
        '.dockerignore',
        'docker-compose.yml',
        'start.sh'
      ]) {
        expect(fs.existsSync(path.join(dir, file))).toBe(false);
      }
      expect(fs.existsSync(path.join(dir, 'database', 'schema.prisma'))).toBe(
        true
      );
    });

    test('deletes the email templates with the mailer, keeping the others', async () => {
      const dir = await create(['mailer', 'templates', 'locales']);
      fs.writeFileSync(path.join(dir, 'templates', 'page.html.hbs'), '<p/>');

      await remove(dir, 'mailer');

      expect(fs.readdirSync(path.join(dir, 'templates'))).toEqual([
        'page.html.hbs'
      ]);
    });

    test('deletes the unchanged email translations with the mailer, keeping the others', async () => {
      const dir = await create(['mailer', 'locales']);
      const translations = JSON.parse(read(dir, 'locales/en.json'));
      translations.emails.greeting = 'Hi,';
      translations.page = { title: 'Home' };
      fs.writeFileSync(
        path.join(dir, 'locales', 'en.json'),
        JSON.stringify(translations)
      );

      await remove(dir, 'mailer');

      expect(JSON.parse(read(dir, 'locales/en.json'))).toEqual({
        emails: { greeting: 'Hi,' },
        page: { title: 'Home' }
      });
    });

    test('drops the overrides of Prisma with the data module, keeping the ones of the project', async () => {
      const { overrides } = JSON.parse(
        fs.readFileSync(
          path.join(__dirname, '..', '..', '..', '..', 'package.json'),
          'utf8'
        )
      ).scaffoldDependencies;
      const dir = await create(['data']);
      const pkg = JSON.parse(read(dir, 'package.json'));
      expect(pkg.overrides).toEqual(overrides);
      expect(Object.keys(overrides).length).toBeGreaterThan(0);

      await remove(dir, 'data');
      expect(JSON.parse(read(dir, 'package.json'))).not.toHaveProperty(
        'overrides'
      );

      await add(dir, 'data');
      const changed = JSON.parse(read(dir, 'package.json'));
      changed.overrides.lodash = '4.17.21';
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(changed));
      await remove(dir, 'data');
      expect(JSON.parse(read(dir, 'package.json')).overrides).toEqual({
        lodash: '4.17.21'
      });
    });

    test('restores the placeholder of the emptied template directory', async () => {
      const dir = await create(['mailer', 'templates']);

      await remove(dir, 'mailer');

      expect(fs.readdirSync(path.join(dir, 'templates'))).toEqual(['.gitkeep']);
    });

    test('writes the English texts of the translation file into the templates', async () => {
      const dir = await create(['templates', 'locales']);
      fs.writeFileSync(
        path.join(dir, 'templates', 'page.html.hbs'),
        '<h1>{{t "page.title" name=user}}</h1>'
      );
      const translations = JSON.parse(read(dir, 'locales/en.json'));
      fs.writeFileSync(
        path.join(dir, 'locales', 'en.json'),
        JSON.stringify({ ...translations, page: { title: 'Hi {name}' } })
      );

      await remove(dir, 'locales');

      expect(read(dir, 'templates/page.html.hbs')).toBe('<h1>Hi {{user}}</h1>');
    });

    test('reports a template whose translation is missing', async () => {
      const dir = await create(['templates', 'locales']);
      const page = '<h1>{{t "page.title"}}</h1>';
      fs.writeFileSync(path.join(dir, 'templates', 'page.html.hbs'), page);

      const { files, context, enabled } = loadProject(dir);
      const { warnings } = disableModules(files, context, enabled, ['locales']);

      expect(warnings).toEqual([
        expect.stringContaining(
          'Unable to write the English texts into templates/page.html.hbs'
        )
      ]);
      expect(files.read('templates/page.html.hbs')).toBe(page);
    });

    test('keeps the changed source files and seeders', async () => {
      const dir = await create(['data', 'web']);
      const model = path.join(dir, 'src', 'resources', 'user', 'model.ts');
      const seeder = path.join(
        dir,
        'database',
        'seeders',
        '001-create-roles-and-admin-user.ts'
      );
      fs.writeFileSync(model, 'export default {};\n');
      fs.appendFileSync(seeder, '// Changed\n');

      const { files, context, enabled } = loadProject(dir);
      const { warnings } = disableModules(files, context, enabled, ['web']);
      await files.commit();

      expect(warnings).toEqual([
        'Kept the changed file database/seeders/001-create-roles-and-admin-user.ts',
        'Kept the changed file src/resources/user/model.ts'
      ]);
      expect(fs.readFileSync(model, 'utf8')).toBe('export default {};\n');
      expect(fs.existsSync(seeder)).toBe(true);
      expect(
        fs.existsSync(path.join(dir, 'src', 'resources', 'user', 'service.ts'))
      ).toBe(false);
    });

    test('keeps a changed base file the module replaced', async () => {
      const dir = await create(['data', 'web']);
      fs.appendFileSync(
        path.join(dir, 'test', 'e2e', 'main.test.ts'),
        '// Changed\n'
      );

      const { files, context, enabled } = loadProject(dir);
      const { warnings } = disableModules(files, context, enabled, ['web']);

      expect(warnings).toEqual(['Kept the changed file test/e2e/main.test.ts']);
      expect(files.read('test/e2e/main.test.ts')).toContain('// Changed');
    });

    test('deletes the database directory and the generated types with the data module', async () => {
      const dir = await create(['data']);
      fs.writeFileSync(path.join(dir, 'src', 'types', 'generated.ts'), '');
      fs.mkdirSync(path.join(dir, 'database', 'migrations', '1_init'), {
        recursive: true
      });
      fs.writeFileSync(
        path.join(dir, 'database', 'migrations', '1_init', 'migration.sql'),
        ''
      );
      fs.writeFileSync(
        path.join(dir, 'database', 'seeders', '001-mine.ts'),
        ''
      );

      const { files, context, enabled } = loadProject(dir);
      const { warnings } = disableModules(files, context, enabled, ['data']);
      await files.commit();

      expect(warnings).toEqual([
        'Deleted the files written in database/migrations: database/migrations/1_init/migration.sql',
        'Deleted the files written in database/seeders: database/seeders/001-mine.ts'
      ]);
      for (const file of ['database', 'src/types', 'prisma.config.ts']) {
        expect(fs.existsSync(path.join(dir, file))).toBe(false);
      }
      expect(read(dir, 'test/e2e/main.test.ts')).toContain('HealthService');
    });

    test('switches the generate script to the config schema without the data module', async () => {
      const project = await stage([]);
      const generateScript = () =>
        JSON.parse(project.read('package.json')!).scripts.generate;
      expect(generateScript()).toBe('weaver generate --config-schema');

      await add(project, 'data');
      expect(generateScript()).toBe('weaver generate');

      await remove(project, 'data');
      expect(generateScript()).toBe('weaver generate --config-schema');
    });

    test('reports the changed seeder of web as deleted with the data module', async () => {
      const dir = await create(['data', 'web']);
      fs.appendFileSync(
        path.join(
          dir,
          'database',
          'seeders',
          '001-create-roles-and-admin-user.ts'
        ),
        '// Changed\n'
      );

      const { files, context, enabled } = loadProject(dir);
      const { warnings } = disableModules(files, context, enabled, [
        'web',
        'data'
      ]);
      await files.commit();

      expect(warnings).toEqual([
        'Deleted the files written in database/seeders: database/seeders/001-create-roles-and-admin-user.ts'
      ]);
      expect(fs.existsSync(path.join(dir, 'database'))).toBe(false);
    });

    test('removes the modules from a Bun project like a created one', async () => {
      const options = { database: 'sqlite', runtime: 'bun' } as const;
      const removed = await create(['data', 'web'], options);

      await remove(removed, 'web', 'data');

      expect(snapshot(removed)).toEqual(snapshot(await create([], options)));
    });

    test('keeps the configuration values changed in the project', async () => {
      const dir = await create(['scheduler']);
      const configFile = path.join(dir, 'appweaver.json');
      const appConfig = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      appConfig.environments.test.scheduler.autoStartJob = true;
      fs.writeFileSync(configFile, JSON.stringify(appConfig));

      await remove(dir, 'scheduler');

      const { config, environments } = JSON.parse(
        fs.readFileSync(configFile, 'utf8')
      );
      expect(config).not.toHaveProperty('scheduler');
      expect(environments.test.scheduler).toEqual({ autoStartJob: true });
    });
  });

  describe('YAML config', () => {
    /** The snapshot of a project, with its YAML config parsed, so its key order does not matter. */
    const yamlSnapshot = (project: Project): Record<string, unknown> => {
      const files = snapshot(project);
      return {
        ...files,
        'appweaver.yml': parse(files['appweaver.yml'] as string)
      };
    };

    const stageYaml = async (modules: ModuleName[]) => {
      const files = new MemoryFiles(path.join(tempDir, 'staged'));
      await createProject(
        { ...projectOptions(files.dir, modules), yaml: true },
        files
      );
      return files;
    };

    test('creates the same config as the JSON one', async () => {
      const { 'appweaver.yml': config, ...yamlFiles } = yamlSnapshot(
        await stageYaml([...moduleNames])
      );
      const { 'appweaver.json': jsonConfig, ...jsonFiles } = snapshot(
        await stage([...moduleNames])
      );
      const { $schema, ...expected } = jsonConfig as Record<string, unknown>;

      expect($schema).toBe('./appweaver.schema.json');
      expect(config).toEqual(expected);
      expect(Object.keys(yamlFiles)).toEqual(Object.keys(jsonFiles));
      expect(yamlFiles['.env']).toContain('of the appweaver.yml files');
    });

    test('adds the modules one at a time like a created project', async () => {
      const added = await stageYaml([]);

      await add(added, ...moduleNames);

      expect(yamlSnapshot(added)).toEqual(
        yamlSnapshot(await stageYaml([...moduleNames]))
      );
      expect(added.exists('appweaver.json')).toBe(false);
    });

    test('removes the modules one at a time like a created project', async () => {
      const removed = await stageYaml([...moduleNames]);

      await remove(removed, ...[...moduleNames].reverse());

      expect(snapshot(removed)).toEqual(snapshot(await stageYaml([])));
    });

    test('restores the file of the project, keeping its comments', async () => {
      const files = await stageYaml(['data', 'web']);
      const content = files
        .read('appweaver.yml')!
        .replace('  server:\n', '  # The API server\n  server:\n')
        .replace('port: 5000', 'port: 5000 # behind the proxy');
      files.write('appweaver.yml', content);

      await add(files, 'redis', 'ai');
      expect(files.read('appweaver.yml')).toContain('# behind the proxy');
      expect(files.read('appweaver.yml')).toContain('  redis:\n');

      await remove(files, 'ai', 'redis');
      expect(files.read('appweaver.yml')).toBe(content);
    });
  });
});
