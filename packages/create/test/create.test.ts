import childProcess, { type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultTranslations } from '../../core/locale/default-translations';
import { cliConventionViolations } from '@appweaver/testing';

// The CLI is loaded again for every run, while its dependencies are loaded
// once, as evaluating them again takes most of the time of a run. So is the
// template module, whose cache then serves the templates to every run
const mockYaml = jest.requireActual('yaml');
const mockCommander = jest.requireActual('commander');
const mockTemplateFiles = jest.requireActual('../scaffold/template-files');
jest.mock('yaml', () => mockYaml);
jest.mock('commander', () => mockCommander);
jest.mock('../scaffold/template-files', () => mockTemplateFiles);

const packageRoot = path.join(__dirname, '..');
const cliVersion = JSON.parse(
  fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')
).version;
const rootPkg = JSON.parse(
  fs.readFileSync(path.join(packageRoot, '..', '..', 'package.json'), 'utf8')
);

describe('scaffoldDependencies', () => {
  test('match the versions the monorepo is built with', () => {
    const rootVersions = {
      ...rootPkg.dependencies,
      ...rootPkg.devDependencies
    };
    const { companion, tooling } = rootPkg.scaffoldDependencies;
    const shared = Object.entries({ ...companion, ...tooling }).filter(
      ([name]) => rootVersions[name]
    );

    expect(shared).toEqual(shared.map(([name]) => [name, rootVersions[name]]));
  });

  test('override the versions the monorepo overrides', () => {
    // The nested ones only lift the TypeScript peer range of tools a project does not depend on
    const versions = Object.entries(rootPkg.overrides).filter(
      ([, version]) => typeof version === 'string'
    );

    expect(rootPkg.scaffoldDependencies.overrides).toEqual(
      Object.fromEntries(versions)
    );
  });

  test('match the versions of the packages and the samples', () => {
    const repoRoot = path.join(packageRoot, '..', '..');
    const rootVersions: Record<string, string> = {
      ...rootPkg.dependencies,
      ...rootPkg.devDependencies
    };
    const manifests = ['packages', 'samples'].flatMap((dir) =>
      fs
        .readdirSync(path.join(repoRoot, dir))
        .map((name) => path.join(dir, name, 'package.json'))
        .filter((file) => fs.existsSync(path.join(repoRoot, file)))
    );

    const mismatches = manifests.flatMap((file) => {
      const pkg = JSON.parse(
        fs.readFileSync(path.join(repoRoot, file), 'utf8')
      );
      const expected = (name: string) => rootVersions[name];
      return [
        'dependencies',
        'devDependencies',
        'optionalDependencies'
      ].flatMap((field) =>
        Object.entries<string>(pkg[field] ?? {})
          .filter(
            ([name, version]) =>
              !name.startsWith('@appweaver/') &&
              rootVersions[name] &&
              version !== expected(name)
          )
          .map(
            ([name, version]) =>
              `${file} ${field} ${name}@${version}, root ${expected(name)}`
          )
      );
    });

    expect(mismatches).toEqual([]);
  });
});

/** The user agents npm and Bun give the binary they run, the one of Bun also to `bun create` and `bunx`. */
const NPM_USER_AGENT = 'npm/11.6.2 node/v24.11.0 linux x64 workspaces/false';
const BUN_USER_AGENT = 'bun/1.3.2 npm/? node/v24.11.0 linux x64';

describe('create', () => {
  let tempDir: string;
  /** The directory the projects are read from, the temporary one of the test unless shared by several. */
  let root: string;
  let originalCwd: string;
  let originalArgv: string[];
  let originalUserAgent: string | undefined;

  beforeEach(() => {
    originalCwd = process.cwd();
    originalArgv = process.argv;
    // The runtime is detected from it, and the tests may be run by any package manager
    originalUserAgent = process.env.npm_config_user_agent;
    process.env.npm_config_user_agent = NPM_USER_AGENT;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-create-'));
    root = tempDir;
    process.chdir(tempDir);
    jest.resetModules();
  });

  afterEach(() => {
    process.chdir(originalCwd);
    process.argv = originalArgv;
    if (originalUserAgent === undefined) {
      delete process.env.npm_config_user_agent;
    } else {
      process.env.npm_config_user_agent = originalUserAgent;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  /** Runs the CLI with the given arguments and waits until it is done. */
  const run = (...args: string[]): Promise<string[]> =>
    new Promise((resolve, reject) => {
      const logs: string[] = [];
      jest.spyOn(console, 'log').mockImplementation((...parts: any[]) => {
        const line = parts.join(' ');
        logs.push(line);
        if (line.includes('created successfully')) {
          resolve(logs);
        }
      });
      jest.spyOn(console, 'error').mockImplementation((...parts: any[]) => {
        reject(new Error(parts.join(' ')));
      });
      // A run for the Bun runtime checks that Bun is installed, which it may not be (CI)
      const spawn = childProcess.spawn;
      jest
        .spyOn(childProcess, 'spawn')
        .mockImplementation((command: string, options: object) =>
          command === 'bun --version' ? bunVersion() : spawn(command, options)
        );

      process.argv = ['node', 'create', ...args];
      jest.isolateModules(() => {
        // The CLI runs on import, so it must be loaded synchronously here
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require('../create');
      });
    });

  /** A `bun --version` process exiting successfully. */
  const bunVersion = (): ChildProcess => {
    const child = new EventEmitter();
    process.nextTick(() => child.emit('close', 0));
    return child as ChildProcess;
  };

  const readJson = (...segments: string[]) =>
    JSON.parse(fs.readFileSync(path.join(root, ...segments), 'utf8'));

  const read = (...segments: string[]) =>
    fs.readFileSync(path.join(root, ...segments), 'utf8');

  const exists = (...segments: string[]) =>
    fs.existsSync(path.join(root, ...segments));

  describe('config file', () => {
    test('writes the config as YAML with the yaml flag', async () => {
      await run('MyApp', '--yaml', '--no-install', '--agent', 'none');

      expect(exists('my-app', 'appweaver.json')).toBe(false);
      const content = read('my-app', 'appweaver.yml');
      expect(content).toMatch(
        /^# yaml-language-server: \$schema=\.\/appweaver\.schema\.json\n/
      );
      expect(mockYaml.parse(content)).toMatchObject({
        config: { app: { name: 'MyApp' }, server: { port: 5000 } },
        environments: { test: { log: { level: 'silent' } } }
      });
    });

    test.each([
      [['--yaml'], 'appweaver.yml', 'appweaver.json'],
      [[], 'appweaver.json', 'appweaver.yaml']
    ])(
      'replaces the config file of another format with the force flag and %p',
      async (flags, created, replaced) => {
        fs.mkdirSync(path.join(tempDir, 'my-app'));
        fs.writeFileSync(path.join(tempDir, 'my-app', replaced), '');

        await run(
          'MyApp',
          '--no-install',
          '--agent',
          'none',
          '--force',
          ...flags
        );

        expect(exists('my-app', created)).toBe(true);
        expect(exists('my-app', replaced)).toBe(false);
      }
    );
  });

  describe('project directory', () => {
    test('creates a directory from the sanitized project name', async () => {
      await run(
        'MyCoolApp',
        'My description',
        '--no-install',
        '--agent',
        'none'
      );

      expect(exists('my-cool-app')).toBe(true);
      expect(exists('my-cool-app', 'package.json')).toBe(true);
    });

    test('replaces whitespace in the project name', async () => {
      await run('My App', '--no-install', '--agent', 'none');

      expect(exists('my-app')).toBe(true);
    });

    test('uses an explicit output directory', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--output-dir',
        'custom-dir'
      );

      expect(exists('custom-dir', 'package.json')).toBe(true);
      expect(exists('my-app')).toBe(false);
    });

    test('reuses an existing directory', async () => {
      fs.mkdirSync(path.join(tempDir, 'my-app'));

      const logs = await run('MyApp', '--no-install', '--agent', 'none');

      expect(logs.join('\n')).toContain('Using existing directory');
      expect(exists('my-app', 'package.json')).toBe(true);
    });

    test('uses an absolute output directory as it is', async () => {
      const dir = path.join(tempDir, 'nested', 'absolute');

      await run('MyApp', '--no-install', '--agent', 'none', '-o', dir);

      expect(fs.existsSync(path.join(dir, 'package.json'))).toBe(true);
      expect(exists(dir.slice(1), 'package.json')).toBe(false);
    });

    test('overwrites a directory that is not empty with the force flag', async () => {
      fs.mkdirSync(path.join(tempDir, 'my-app'));
      fs.writeFileSync(path.join(tempDir, 'my-app', 'notes.txt'), 'mine');

      await run('MyApp', '--no-install', '--agent', 'none', '--force');

      expect(exists('my-app', 'package.json')).toBe(true);
      expect(read('my-app', 'notes.txt')).toBe('mine');
    });

    test('keeps the JSON files valid with quotes in the description', async () => {
      await run(
        'MyApp',
        'A "quoted" \\ app',
        '--no-install',
        '--agent',
        'none'
      );

      expect(readJson('my-app', 'package.json').description).toBe(
        'A "quoted" \\ app'
      );
      expect(readJson('my-app', 'appweaver.json').config.app.description).toBe(
        'A "quoted" \\ app'
      );
    });

    test('exits with the status of a failed installation', async () => {
      const exit = jest
        .spyOn(process, 'exit')
        .mockImplementation(() => undefined as never);
      jest.spyOn(childProcess, 'spawn').mockImplementation(() => {
        const child = new EventEmitter();
        process.nextTick(() => child.emit('close', 2));
        return child as ChildProcess;
      });
      const errors: string[] = [];
      jest
        .spyOn(console, 'error')
        .mockImplementation((...parts: any[]) => errors.push(parts.join(' ')));
      jest.spyOn(console, 'log').mockImplementation(() => undefined);

      process.argv = ['node', 'create', 'MyApp', '--agent', 'none'];
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require('../create');
      });
      await new Promise<void>((resolve) => {
        const check = () =>
          exit.mock.calls.length > 0 ? resolve() : setTimeout(check, 10);
        check();
      });

      expect(exit).toHaveBeenCalledWith(2);
      expect(errors[0]).toBe(
        'Installing the dependencies failed, run "npm install" in the my-app directory to retry.'
      );
    });
  });

  describe('template processing', () => {
    // Only read by the tests, so it is created once for all of them
    let projectDir: string;

    beforeAll(async () => {
      projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-create-'));
      const cwd = process.cwd();
      const argv = process.argv;
      process.chdir(projectDir);
      try {
        await run(
          'MyApp',
          'My description',
          '--no-install',
          '--agent',
          'none',
          '--all'
        );
      } finally {
        process.chdir(cwd);
        process.argv = argv;
        jest.restoreAllMocks();
      }
    });

    afterAll(() => {
      fs.rmSync(projectDir, { recursive: true, force: true });
    });

    beforeEach(() => {
      root = projectDir;
    });

    test('replaces the template variables', () => {
      const pkg = readJson('my-app', 'package.json');
      expect(pkg.name).toBe('my-app');
      expect(pkg.description).toBe('My description');

      const config = readJson('my-app', 'appweaver.json');
      expect(config.config.app.name).toBe('MyApp');
      expect(config.config.app.description).toBe('My description');
    });

    test('keeps the environment configs in a single config file', () => {
      const config = readJson('my-app', 'appweaver.json');
      expect(config.environments.dev.log.level).toBe('debug');
      expect(config.environments.test.log.level).toBe('silent');

      expect(exists('my-app', 'appweaver.dev.json')).toBe(false);
      expect(exists('my-app', 'appweaver.test.json')).toBe(false);
    });

    test('uses the current package version for the framework dependencies', () => {
      const pkg = readJson('my-app', 'package.json');

      expect(pkg.dependencies['@appweaver/core']).toBe(cliVersion);
      expect(pkg.dependencies['@appweaver/cli']).toBe(cliVersion);
      expect(pkg.dependencies['@appweaver/common']).toBe(cliVersion);
    });

    test('uses the scaffold dependency versions for the other dependencies', () => {
      const pkg = readJson('my-app', 'package.json');
      const versions = {
        ...rootPkg.scaffoldDependencies.companion,
        ...rootPkg.scaffoldDependencies.tooling
      };

      const thirdParty = Object.entries({
        ...pkg.dependencies,
        ...pkg.devDependencies
      }).filter(([name]) => !name.startsWith('@appweaver/'));

      expect(thirdParty.length).toBeGreaterThan(0);
      expect(thirdParty).toEqual(
        thirdParty.map(([name]) => [name, versions[name]])
      );
    });

    test('removes every template file', () => {
      const remaining = fs
        .readdirSync(path.join(root, 'my-app'), { recursive: true })
        .map(String)
        .filter((file) => /\.(tpl|node|bun)$/.test(file));

      // The helpers of the Helm chart keep the extension Helm gives them
      expect(remaining).toEqual([
        path.join('chart', 'templates', '_helpers.tpl')
      ]);
    });

    test('keeps the files of the selected runtime', () => {
      expect(readJson('my-app', 'jest.config.json').preset).toBe(
        '@appweaver/tooling'
      );
      expect(exists('my-app', 'swc.config.json')).toBe(false);
      expect(exists('my-app', 'test', 'e2e', 'jest.e2e-config.json')).toBe(
        true
      );
    });

    test('maps every TypeScript path alias in both Jest configs', () => {
      const aliases = Object.keys(
        readJson('my-app', 'tsconfig.json').compilerOptions.paths
      ).map((alias) => `^${alias.replace('*', '(.*)')}$`);

      for (const jestConfig of [
        readJson('my-app', 'jest.config.json'),
        readJson('my-app', 'test', 'e2e', 'jest.e2e-config.json')
      ]) {
        expect(Object.keys(jestConfig.moduleNameMapper).sort()).toEqual(
          aliases.sort()
        );
      }
    });

    test('generates the project sources and the dotfiles', () => {
      expect(exists('my-app', 'src', 'main.ts')).toBe(true);
      expect(exists('my-app', 'src', 'resources', 'user', 'model.ts')).toBe(
        true
      );
      expect(exists('my-app', 'database', 'schema.prisma')).toBe(true);
      expect(exists('my-app', '.env')).toBe(true);
      expect(exists('my-app', '.env.example')).toBe(true);
      expect(exists('my-app', '.gitignore')).toBe(true);
    });

    test('generates the account email templates and translations', () => {
      for (const email of [
        'verify-email',
        'password-reset',
        'two-factor-code'
      ]) {
        for (const format of ['subject', 'html']) {
          expect(
            exists('my-app', 'templates', 'emails', `${email}.${format}.hbs`)
          ).toBe(true);
        }
      }
      expect(exists('my-app', 'templates', 'layouts', 'email.html.hbs')).toBe(
        true
      );
      expect(readJson('my-app', 'locales', 'en.json')).toEqual(
        defaultTranslations
      );
    });

    test('generates the account SMS templates', () => {
      for (const sms of ['two-factor-code', 'verify-phone']) {
        expect(read('my-app', 'templates', 'sms', `${sms}.txt.hbs`)).toContain(
          '{{t "sms.'
        );
      }
    });

    test('creates the reports directory', () => {
      expect(exists('my-app', 'reports')).toBe(true);
    });
  });

  describe('server options', () => {
    test('uses the default host and port', async () => {
      await run('MyApp', '--no-install', '--agent', 'none', '--add', 'web');

      const config = readJson('my-app', 'appweaver.json');
      expect(config.config.server.host).toBe('0.0.0.0');
      expect(config.config.server.port).toBe(5000);
    });

    test('applies a custom host and port', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--host',
        '127.0.0.1',
        '--port',
        '8080',
        '--add',
        'web'
      );

      const config = readJson('my-app', 'appweaver.json');
      expect(config.config.server.host).toBe('127.0.0.1');
      expect(config.config.server.port).toBe(8080);
    });
  });

  describe('database options', () => {
    test('configures SQLite by default', async () => {
      await run('MyApp', '--no-install', '--agent', 'none', '--add', 'data');

      const config = readJson('my-app', 'appweaver.json');
      expect(config.config.database.url).toBe('file:./data/my-app.db');
      expect(read('my-app', '.env')).toBe(
        'NODE_ENV=dev\n\n# The secret signing the tokens, required in production: 32 characters or more, i.e. openssl rand -base64 48\nSECURITY_JWT_SECRET=\n\n# Admin account of the first seeding, an address of your own: its password resets are sent there\nSYSTEM_ADMIN_INITIAL_EMAIL=admin@example.com\n'
      );

      const pkg = readJson('my-app', 'package.json');
      expect(pkg.dependencies).toHaveProperty('@prisma/adapter-better-sqlite3');
      expect(exists('my-app', 'data', '.gitkeep')).toBe(true);
      expect(read('my-app', '.gitignore')).toContain(
        '# Local SQLite database files\n/data/*.db\n/data/*.db-*\n\n# OS'
      );
    });

    test('uses a separate test database url', async () => {
      await run('MyApp', '--no-install', '--agent', 'none', '--add', 'data');

      expect(
        readJson('my-app', 'appweaver.json').environments.test.database.url
      ).toBe('file:./temp/my-app-test.db');
    });

    test('keeps a copy of the .env file as an example', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--database',
        'postgresql',
        '--add',
        'data'
      );

      expect(read('my-app', '.env.example')).toBe(read('my-app', '.env'));
    });

    test('configures PostgreSQL', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--database',
        'postgresql',
        '--add',
        'data',
        'docker'
      );

      const config = readJson('my-app', 'appweaver.json');
      expect(config.config.database.url).toBe(
        'postgresql://${DB_USER:-my-app}:${DB_PASSWORD}@${DB_HOST:-localhost}:5432/${DB_NAME:-my-app}'
      );
      expect(
        readJson('my-app', 'appweaver.json').environments.test.database.url
      ).toBe(
        'postgresql://${DB_USER:-my-app}:${DB_PASSWORD}@${DB_HOST:-localhost}:5432/${DB_NAME:-my-app}-test'
      );
      expect(read('my-app', '.env')).toBe(
        'NODE_ENV=dev\n\n# Secrets referenced by the ${VAR} placeholders of the appweaver.json files\n' +
          'DB_PASSWORD=my-app\n\n# The secret signing the tokens, required in production: 32 characters or more, i.e. openssl rand -base64 48\nSECURITY_JWT_SECRET=\n\n# Admin account of the first seeding, an address of your own: its password resets are sent there\nSYSTEM_ADMIN_INITIAL_EMAIL=admin@example.com\n'
      );

      const pkg = readJson('my-app', 'package.json');
      expect(pkg.dependencies).toHaveProperty('@prisma/adapter-pg');
      expect(pkg.dependencies).not.toHaveProperty(
        '@prisma/adapter-better-sqlite3'
      );
      expect(exists('my-app', 'data')).toBe(false);
      expect(read('my-app', '.gitignore')).not.toContain('/data/');

      const compose = read('my-app', 'docker-compose.yml');
      expect(compose).toContain('postgres:18.4');
      expect(compose).toContain('"127.0.0.1:5432:5432"');
      expect(compose).toContain('container_name: my-app-postgres');
      expect(compose).toContain('condition: service_healthy');
      expect(compose).toContain('      POSTGRES_DB: "${DB_NAME:-my-app}"\n');
      expect(compose).toContain('      POSTGRES_USER: "${DB_USER:-my-app}"\n');
      expect(compose).toContain('      DB_HOST: "postgres"\n');
      expect(compose).not.toContain('DATABASE_URL');
      // Escaped from docker-compose, so the container reads its own variables
      expect(compose).toContain(
        'PGPASSWORD=$$POSTGRES_PASSWORD psql -U $$POSTGRES_USER -d $$POSTGRES_DB'
      );
    });

    test('configures MySQL', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--database',
        'mysql',
        '--add',
        'data',
        'docker'
      );

      const config = readJson('my-app', 'appweaver.json');
      expect(config.config.database.url).toBe(
        'mysql://${DB_USER:-my-app}:${DB_PASSWORD}@${DB_HOST:-localhost}:3306/${DB_NAME:-my-app}'
      );
      expect(readJson('my-app', 'package.json').dependencies).toHaveProperty(
        '@prisma/adapter-mariadb'
      );

      const compose = read('my-app', 'docker-compose.yml');
      expect(compose).toContain('mariadb:11.4');
      expect(compose).toContain(
        '      MARIADB_DATABASE: "${DB_NAME:-my-app}"\n'
      );
      expect(compose).toContain('      MARIADB_USER: "${DB_USER:-my-app}"\n');
      expect(compose).toContain(
        '      - ./database/mariadb-init.sh:/docker-entrypoint-initdb.d/mariadb-init.sh:ro\n'
      );
      expect(compose).toContain('      DB_HOST: "mysql"\n');
      expect(read('my-app', '.env')).toContain('DB_PASSWORD=my-app\n');
      // Lets the user create the shadow and the test databases
      expect(read('my-app', 'database', 'mariadb-init.sh')).toContain(
        "GRANT ALL PRIVILEGES ON *.* TO '$MARIADB_USER'@'%';"
      );
    });

    test('keeps the MariaDB init script for MySQL only', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--database',
        'postgresql',
        '--add',
        'data',
        'docker'
      );

      expect(exists('my-app', 'database', 'mariadb-init.sh')).toBe(false);
    });

    test('configures SQL Server', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--database',
        'sqlserver',
        '--add',
        'data',
        'docker'
      );

      const config = readJson('my-app', 'appweaver.json');
      expect(config.config.database.url).toBe(
        'sqlserver://${DB_HOST:-localhost}:1433;database=${DB_NAME:-my-app};user=${DB_USER:-sa};password=${DB_PASSWORD};trustServerCertificate=true'
      );
      expect(read('my-app', '.env')).toContain('DB_PASSWORD=my-app-Passw0rd\n');
      expect(read('my-app', 'docker-compose.yml')).toContain(
        '      DB_HOST: "sqlserver"\n'
      );
    });

    test('overrides the vulnerable dependencies of Prisma for npm and Bun', async () => {
      await run('Npm', '--no-install', '--agent', 'none', '--add', 'data');
      await run(
        'Bun',
        '--no-install',
        '--agent',
        'none',
        '--runtime',
        'bun',
        '--add',
        'data'
      );

      for (const dir of ['npm', 'bun']) {
        expect(readJson(dir, 'package.json').overrides).toEqual(
          rootPkg.scaffoldDependencies.overrides
        );
      }
    });

    test('builds the SQLite driver adapter and keeps its data directory on SQLite only', async () => {
      await run('Lite', '--no-install', '--agent', 'none', '--add', 'docker');
      await run(
        'Server',
        '--no-install',
        '--agent',
        'none',
        '--database',
        'postgresql',
        '--add',
        'docker'
      );

      const allowScripts = readJson('lite', 'package.json').allowScripts;
      expect(allowScripts['better-sqlite3']).toBe(true);
      expect(Object.keys(allowScripts)).toEqual(
        [...Object.keys(allowScripts)].sort()
      );
      expect(read('lite', 'Dockerfile')).toContain(
        'RUN mkdir data && chown node:node data\n'
      );

      expect(
        readJson('server', 'package.json').allowScripts['better-sqlite3']
      ).toBeUndefined();
      expect(read('server', 'Dockerfile')).not.toContain('mkdir data');
    });

    test('keeps the data directory of the SQLite database of Bun', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--runtime',
        'bun',
        '--add',
        'docker'
      );

      expect(read('my-app', 'Dockerfile')).toContain(
        'RUN mkdir data && chown bun:bun data\n'
      );
      expect(
        readJson('my-app', 'package.json').trustedDependencies
      ).not.toContain('better-sqlite3');
    });

    test('configures the database connection without Docker', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--database',
        'postgresql',
        '--add',
        'data'
      );

      expect(exists('my-app', 'docker-compose.yml')).toBe(false);
      expect(readJson('my-app', 'appweaver.json').config.database.url).toBe(
        'postgresql://${DB_USER:-my-app}:${DB_PASSWORD}@${DB_HOST:-localhost}:5432/${DB_NAME:-my-app}'
      );
      expect(read('my-app', '.env')).toContain('DB_PASSWORD=my-app\n');
    });

    test('adds a named volume for the embedded SQLite database', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--add',
        'data',
        'docker'
      );

      const compose = read('my-app', 'docker-compose.yml');
      expect(compose).toContain('sqlite-data:/usr/app/data');
      expect(compose).not.toContain('image: postgres');
      expect(compose).not.toContain('DB_HOST');
    });
  });

  describe('modules', () => {
    const modulePackages = [
      '@appweaver/bullmq',
      '@appweaver/cron',
      '@appweaver/handlebars',
      '@appweaver/nodemailer',
      '@appweaver/opentelemetry',
      '@appweaver/redis'
    ];

    test('creates the core application alone without the default modules', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--exclude',
        'data',
        'web'
      );

      const { dependencies, scripts } = readJson('my-app', 'package.json');
      expect(Object.keys(dependencies)).toEqual([
        '@appweaver/cli',
        '@appweaver/common',
        '@appweaver/core',
        'typebox'
      ]);
      expect(scripts.generate).toBe('weaver generate --config-schema');
      expect(scripts).not.toHaveProperty('migrate');
      expect(scripts).not.toHaveProperty('seed');
      expect(scripts).not.toHaveProperty('verify');
      expect(
        readJson('my-app', 'test', 'e2e', 'jest.e2e-config.json')
      ).not.toHaveProperty('globalSetup');
      expect(
        readJson('my-app', 'test', 'e2e', 'jest.e2e-config.json')
      ).not.toHaveProperty('maxWorkers');
      expect(read('my-app', 'test', 'e2e', 'main.test.ts')).toContain(
        'HealthService'
      );
      expect(read('my-app', '.env')).toBe('NODE_ENV=dev\n');

      for (const file of [
        'database',
        'prisma.config.ts',
        'data',
        'public',
        'src/resources',
        'src/types',
        'test/e2e/support',
        'templates',
        'locales',
        'Dockerfile',
        '.dockerignore',
        'docker-compose.yml',
        'start.sh'
      ]) {
        expect(exists('my-app', file)).toBe(false);
      }
    });

    test('leaves the providers of the missing modules to auto', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--exclude',
        'data,web'
      );

      const appConfig = readJson('my-app', 'appweaver.json');
      expect(appConfig.config).toEqual({ app: expect.any(Object) });
      expect(appConfig.environments.dev).not.toHaveProperty('template');
      expect(Object.keys(appConfig.environments.test)).toEqual(['log']);
    });

    test('ends with the next steps of the modules: the first migration and the seeders', async () => {
      const logs = await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--add',
        'payments'
      );

      expect(logs.at(-1)!.split('\n')).toEqual([
        'MyApp created successfully!',
        '',
        'Next steps:',
        '  - Run "npm install" in the my-app directory.',
        '  - Run "npx weaver generate", then "npx weaver migration new init" to add to the database: ' +
          'the table of the seeders, the User model with its roles, permissions, API keys and tokens, ' +
          'the models of the payments.',
        '  - Run "npm run seed" once the database is migrated, to create the roles and the admin user.',
        expect.stringContaining('  - Set PAYMENTS_GATEWAYS_STRIPE_SECRET_KEY')
      ]);
    });

    test('ends with the installation alone for a project without a database', async () => {
      const logs = await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--exclude',
        'data',
        'web'
      );

      expect(logs.at(-1)!.split('\n')).toEqual([
        'MyApp created successfully!',
        '',
        'Next steps:',
        '  - Run "npm install" in the my-app directory.'
      ]);
    });

    test('creates the database without a server when web is excluded', async () => {
      await run('MyApp', '--no-install', '--agent', 'none', '--exclude', 'web');

      const { dependencies, scripts } = readJson('my-app', 'package.json');
      for (const name of [
        '@appweaver/data',
        '@appweaver/sharp',
        '@prisma/client',
        'prisma'
      ]) {
        expect(dependencies).toHaveProperty(name);
      }
      expect(dependencies).not.toHaveProperty('@appweaver/web');
      expect(scripts.generate).toBe('weaver generate');
      expect(scripts.seed).toBe('weaver seed --build-project');
      expect(scripts.verify).toBe('weaver migration verify --build-project');
      expect(
        readJson('my-app', 'test', 'e2e', 'jest.e2e-config.json')
      ).toMatchObject({
        globalSetup: '<rootDir>/test/e2e/support/setup.ts',
        globalTeardown: '<rootDir>/test/e2e/support/teardown.ts',
        // The reset of a file drops the database under the files running beside it
        maxWorkers: 1
      });
      // The User auth model comes with the authentication of the web module
      expect(exists('my-app', 'src', 'resources')).toBe(false);
      expect(
        fs.readdirSync(path.join(tempDir, 'my-app', 'database', 'seeders'))
      ).toEqual(['.gitkeep']);
      expect(read('my-app', 'src', 'types', 'generated.ts')).toContain(
        'export {};'
      );
      expect(exists('my-app', 'public')).toBe(false);
      expect(readJson('my-app', 'appweaver.json').config).not.toHaveProperty(
        'server'
      );
    });

    test('creates a web API with its database by default', async () => {
      const logs = await run('MyApp', '--no-install', '--agent', 'none');

      expect(logs).toContain(
        'Generating application files with modules: data, web...'
      );
      const { dependencies } = readJson('my-app', 'package.json');
      expect(dependencies).toHaveProperty('@appweaver/web');
      expect(dependencies).toHaveProperty('@appweaver/data');
      for (const file of ['model', 'policy', 'service', 'routes']) {
        expect(exists('my-app', 'src', 'resources', 'user', `${file}.ts`)).toBe(
          true
        );
      }
      expect(
        exists(
          'my-app',
          'database',
          'seeders',
          '001-create-roles-and-admin-user.ts'
        )
      ).toBe(true);
      expect(exists('my-app', 'public', 'robots.txt')).toBe(true);
      expect(read('my-app', 'test', 'e2e', 'main.test.ts')).toContain(
        "url: '/api'"
      );
      expect(
        readJson('my-app', 'appweaver.json').environments.test.server
      ).toEqual({ listen: false });
    });

    test('ignores the options of the modules that are not added', async () => {
      const logs = await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--database',
        'mysql',
        '--port',
        '8080',
        '--exclude',
        'data',
        'web'
      );

      expect(logs).toContain(
        'Ignoring --database, the data module it configures is left out.'
      );
      expect(logs).toContain(
        'Ignoring --port, the web module it configures is left out.'
      );
      expect(
        readJson('my-app', 'package.json').dependencies
      ).not.toHaveProperty('@prisma/adapter-mariadb');
    });

    test('adds every module with the all flag', async () => {
      await run('MyApp', '--no-install', '--agent', 'none', '--all');

      const { dependencies } = readJson('my-app', 'package.json');
      for (const name of modulePackages) {
        expect(dependencies).toHaveProperty(name);
      }

      const appConfig = readJson('my-app', 'appweaver.json');
      expect(Object.keys(appConfig.config)).toEqual([
        'app',
        'database',
        'server',
        'memory',
        'timeseries',
        'telemetry',
        'ai'
      ]);
      expect(appConfig.config.ai).toEqual({
        endpoints: {
          local: {
            preset: 'ollama',
            baseUrl: 'http://${OLLAMA_HOST:-localhost}:11434/v1'
          }
        },
        defaultModel: 'local:qwen3:0.6b'
      });
      expect(appConfig.config.memory).toEqual({
        redis: { url: 'redis://${REDIS_HOST:-localhost}:6379/0' }
      });
      expect(appConfig.config.timeseries).toEqual({ provider: 'database' });
      expect(appConfig.environments.dev.template).toEqual({ cache: false });
      expect(appConfig.environments.test).toMatchObject({
        memory: { provider: 'memory' },
        queue: { provider: 'memory' },
        scheduler: { autoStartJob: false },
        mailer: { provider: 'json', senderAddress: 'no-reply@example.com' },
        telemetry: { enabled: false },
        ai: { defaultModel: 'mock:echo' }
      });
      expect(appConfig.config.telemetry).toEqual({
        endpoint: 'http://${OTEL_HOST:-localhost}:4318'
      });
      expect(exists('my-app', 'Dockerfile')).toBe(true);
      expect(exists('my-app', 'locales', 'en.json')).toBe(true);
    });

    test('adds the modules separated by spaces or commas', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--add',
        'mailer,scheduler',
        'templates'
      );

      const { dependencies } = readJson('my-app', 'package.json');
      expect(dependencies).toHaveProperty('@appweaver/nodemailer');
      expect(dependencies).toHaveProperty('@appweaver/cron');
      expect(dependencies).toHaveProperty('@appweaver/handlebars');
      expect(dependencies).not.toHaveProperty('@appweaver/redis');

      const { config } = readJson('my-app', 'appweaver.json');
      expect(config).not.toHaveProperty('mailer');
      expect(config).not.toHaveProperty('scheduler');
      expect(config).not.toHaveProperty('template');
      expect(config).not.toHaveProperty('queue');
    });

    test('adds the Twilio SMS sender, logging the messages in dev and test', async () => {
      await run('MyApp', '--no-install', '--agent', 'none', '--add', 'sms');

      const { dependencies } = readJson('my-app', 'package.json');
      expect(dependencies).toHaveProperty('@appweaver/twilio');

      const { config, environments } = readJson('my-app', 'appweaver.json');
      expect(config).not.toHaveProperty('sms');
      expect(environments.dev.sms).toEqual({ provider: 'json' });
      expect(environments.test.sms).toEqual({ provider: 'json' });
      expect(read('my-app', '.env')).toContain(
        'SMS_TWILIO_ACCOUNT_SID=\nSMS_TWILIO_AUTH_TOKEN=\nSMS_SENDER=\n'
      );
    });

    test('adds the S3 file storage, on the local disk in dev and test', async () => {
      await run('MyApp', '--no-install', '--agent', 'none', '--add', 's3');

      const { dependencies } = readJson('my-app', 'package.json');
      expect(dependencies).toHaveProperty('@appweaver/s3');

      const { config, environments } = readJson('my-app', 'appweaver.json');
      expect(config.storage?.s3).toBeUndefined();
      expect(environments.dev.storage.provider).toBe('local');
      expect(environments.test.storage.provider).toBe('local');
      expect(read('my-app', '.env')).toContain(
        'STORAGE_S3_BUCKET=\nSTORAGE_S3_REGION=\nSTORAGE_S3_ENDPOINT=\nSTORAGE_S3_ACCESS_KEY_ID=\nSTORAGE_S3_SECRET_ACCESS_KEY=\n'
      );
    });

    test('adds the SMTP mailer, logging the emails from a sender in dev and test', async () => {
      await run('MyApp', '--no-install', '--agent', 'none', '--add', 'mailer');

      const { config, environments } = readJson('my-app', 'appweaver.json');
      expect(config).not.toHaveProperty('mailer');
      for (const env of ['dev', 'test']) {
        expect(environments[env].mailer).toEqual({
          provider: 'json',
          senderAddress: 'no-reply@example.com'
        });
      }
    });

    test('adds the payments with the Stripe driver, on the fake gateway in test', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--add',
        'payments,sms'
      );

      const { dependencies } = readJson('my-app', 'package.json');
      expect(dependencies).toHaveProperty('@appweaver/payments');
      expect(dependencies).toHaveProperty('@appweaver/stripe');
      expect(dependencies).not.toHaveProperty('stripe');

      const { config, environments } = readJson('my-app', 'appweaver.json');
      expect(config).not.toHaveProperty('payments');
      expect(environments.dev).not.toHaveProperty('payments');
      expect(environments.test.payments).toEqual({ defaultGateway: 'fake' });
      // After the Twilio account, whichever module is added first
      expect(read('my-app', '.env')).toMatch(
        /SMS_SENDER=\n\n# Stripe account[^\n]*\nPAYMENTS_GATEWAYS_STRIPE_SECRET_KEY=\nPAYMENTS_GATEWAYS_STRIPE_PUBLIC_KEY=\nPAYMENTS_GATEWAYS_STRIPE_WEBHOOK_SECRET=\n$/
      );
      expect(read('my-app', '.env.example')).toBe(read('my-app', '.env'));
    });

    test('adds the blockchain with the Ethereum driver, on the mock network in test', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--add',
        'blockchain,payments'
      );

      const { dependencies } = readJson('my-app', 'package.json');
      expect(dependencies).toHaveProperty('@appweaver/blockchain');
      expect(dependencies).toHaveProperty('@appweaver/ethereum');
      expect(dependencies).not.toHaveProperty('viem');

      const { config, environments } = readJson('my-app', 'appweaver.json');
      expect(config).not.toHaveProperty('blockchain');
      expect(environments.dev).not.toHaveProperty('blockchain');
      expect(environments.test.blockchain).toEqual({
        defaultNetwork: 'mock',
        defaultWallet: 'mock'
      });
      // After the Stripe account, whichever module is added first
      expect(read('my-app', '.env')).toMatch(
        /PAYMENTS_GATEWAYS_STRIPE_WEBHOOK_SECRET=\n\n# Blockchain network[^\n]*\nBLOCKCHAIN_NETWORKS_MAINNET_RPC_URLS=\nBLOCKCHAIN_WALLETS_TREASURY_PRIVATE_KEY=\n$/
      );
      expect(read('my-app', '.env.example')).toBe(read('my-app', '.env'));
    });

    test('adds the messaging with the IMAP driver, receiving nothing by itself in test', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--add',
        'messaging,blockchain'
      );

      const { dependencies } = readJson('my-app', 'package.json');
      expect(dependencies).toHaveProperty('@appweaver/messaging');
      expect(dependencies).toHaveProperty('@appweaver/imap');
      expect(dependencies).not.toHaveProperty('imapflow');

      const { config, environments } = readJson('my-app', 'appweaver.json');
      expect(config).not.toHaveProperty('messaging');
      expect(environments.dev).not.toHaveProperty('messaging');
      expect(environments.test.messaging).toEqual({ receiveEnabled: false });
      // After the blockchain keys, whichever module is added first
      expect(read('my-app', '.env')).toMatch(
        /BLOCKCHAIN_WALLETS_TREASURY_PRIVATE_KEY=\n\n# Mailbox of the received emails[^\n]*\nMESSAGING_CHANNELS_INBOX_DRIVER=\nMESSAGING_CHANNELS_INBOX_HOST=\nMESSAGING_CHANNELS_INBOX_USERNAME=\nMESSAGING_CHANNELS_INBOX_PASSWORD=\n$/
      );
      expect(read('my-app', '.env.example')).toBe(read('my-app', '.env'));
    });

    test('adds the modules a module requires', async () => {
      const logs = await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--add',
        'queue'
      );

      expect(logs).toContain('Adding module redis, required by queue.');
      const { dependencies } = readJson('my-app', 'package.json');
      expect(dependencies).toHaveProperty('@appweaver/bullmq');
      expect(dependencies).toHaveProperty('@appweaver/redis');

      const { config } = readJson('my-app', 'appweaver.json');
      expect(config).not.toHaveProperty('queue');
      expect(config).not.toHaveProperty('cache');
    });

    test('leaves out the excluded modules of all', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--all',
        '--exclude',
        'docker,kubernetes,release,scheduler'
      );

      expect(exists('my-app', 'Dockerfile')).toBe(false);
      expect(exists('my-app', 'docker-compose.yml')).toBe(false);
      expect(exists('my-app', 'templates')).toBe(true);

      const { dependencies } = readJson('my-app', 'package.json');
      expect(dependencies).not.toHaveProperty('@appweaver/cron');
      expect(dependencies).toHaveProperty('@appweaver/bullmq');
      expect(readJson('my-app', 'appweaver.json').config).not.toHaveProperty(
        'scheduler'
      );
    });

    test('writes the account email templates with the mailer and templates', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--add',
        'mailer',
        'templates',
        'locales'
      );

      expect(
        read('my-app', 'templates', 'emails', 'password-reset.subject.hbs')
      ).toContain('{{t "emails.passwordReset.subject"}}');
      expect(exists('my-app', 'templates', 'layouts', 'email.html.hbs')).toBe(
        true
      );
      expect(readJson('my-app', 'locales', 'en.json')).toEqual({
        auth: defaultTranslations.auth,
        emails: defaultTranslations.emails
      });
    });

    test('writes the authentication pages with the templates', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--add',
        'templates'
      );

      expect(
        fs.readdirSync(path.join(tempDir, 'my-app', 'templates', 'auth'))
      ).toEqual([
        'forgot-password.html.hbs',
        'message.html.hbs',
        'password.html.hbs',
        'reset-password.html.hbs',
        'sign-in.html.hbs',
        'two-factor.html.hbs'
      ]);
      expect(read('my-app', 'templates', 'auth', 'sign-in.html.hbs')).toContain(
        'Forgot your password?'
      );
    });

    test('writes no email templates without the mailer', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--add',
        'templates'
      );

      expect(fs.readdirSync(path.join(tempDir, 'my-app', 'templates'))).toEqual(
        ['auth', 'layouts']
      );
    });

    test('writes no email translations without the mailer', async () => {
      await run('MyApp', '--no-install', '--agent', 'none', '--add', 'locales');

      expect(readJson('my-app', 'locales', 'en.json')).toEqual({
        auth: defaultTranslations.auth
      });
    });

    test('writes the English texts into the templates without the locales', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--add',
        'mailer',
        'templates'
      );

      expect(exists('my-app', 'locales')).toBe(false);
      const subject = read(
        'my-app',
        'templates',
        'emails',
        'password-reset.subject.hbs'
      );
      expect(subject.trim()).toBe('Password reset request');
      const html = read(
        'my-app',
        'templates',
        'emails',
        'two-factor-code.html.hbs'
      );
      expect(html).toContain('{{#if (eq expiresInMinutes 1)}}');
      expect(html).not.toMatch(/[{(]t "/);
      expect(
        read('my-app', 'templates', 'layouts', 'email.html.hbs')
      ).toContain('This email was sent by {{@app.name}}.');
    });

    test('copies the templates and translations in the Docker image', async () => {
      await run('MyApp', '--no-install', '--agent', 'none', '--all');

      expect(read('my-app', 'Dockerfile')).toContain(
        '# Copy public static files\nCOPY --from=build /usr/app/public /usr/app/public\n\n' +
          '# Copy templates\nCOPY --from=build /usr/app/templates /usr/app/templates\n\n' +
          '# Copy translation files\nCOPY --from=build /usr/app/locales /usr/app/locales\n\n' +
          '# Copy Prisma'
      );
    });

    test('copies only the translation files without the templates', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--add',
        'docker',
        'locales'
      );

      const dockerfile = read('my-app', 'Dockerfile');
      expect(dockerfile).not.toContain('templates');
      expect(dockerfile).toContain(
        '# Copy translation files\nCOPY --from=build /usr/app/locales /usr/app/locales\n'
      );
    });

    test('copies neither the templates nor the translations without them', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--add',
        'web',
        'docker'
      );

      const dockerfile = read('my-app', 'Dockerfile');
      expect(dockerfile).not.toMatch(/templates|locales|# Copy translation/);
      expect(dockerfile).toContain(
        '# Copy public static files\nCOPY --from=build /usr/app/public /usr/app/public\n\n# Copy Prisma'
      );
    });

    test('copies only the build of the core application', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--add',
        'docker',
        '--exclude',
        'data',
        'web'
      );

      expect(read('my-app', 'Dockerfile')).toContain(
        '# Copy build files\nCOPY --from=build /usr/app/dist /usr/app/dist\n\n# Copy config file/s'
      );
      const compose = read('my-app', 'docker-compose.yml');
      expect(compose).not.toMatch(
        /migrations|seed|ports|healthcheck|^volumes:/m
      );
      expect(read('my-app', 'start.sh')).not.toContain('migrations');
    });

    test('adds the Redis service to docker-compose.yml', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--add',
        'redis',
        'docker'
      );

      const compose = read('my-app', 'docker-compose.yml');
      expect(compose).toContain('image: redis:7.4.9');
      expect(compose).toContain('"127.0.0.1:6379:6379"');
      expect(compose).toContain(
        '      redis:\n        condition: service_healthy'
      );
      expect(compose).toContain('  redis-data:');
      expect(compose).toContain(
        '    environment:\n      REDIS_HOST: "redis"\n'
      );
      expect(compose).not.toContain('REDIS_URL');
      expect(read('my-app', '.env')).not.toContain('REDIS');
    });

    test('adds the Helm chart of the project with the Docker files it deploys', async () => {
      const logs = await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--database',
        'postgresql',
        '--port',
        '8080',
        '--add',
        'kubernetes'
      );

      expect(logs).toContain('Adding module docker, required by kubernetes.');
      expect(exists('my-app', 'Dockerfile')).toBe(true);
      expect(read('my-app', 'chart', 'Chart.yaml')).toContain('name: my-app\n');
      // The templates of Helm are copied as they are
      expect(read('my-app', 'chart', 'templates', 'deployment.yaml')).toContain(
        'name: {{ .Release.Name }}'
      );
      expect(exists('my-app', 'chart', 'templates', 'service.yaml')).toBe(true);
      expect(
        exists('my-app', 'chart', 'templates', 'migrations-job.yaml')
      ).toBe(true);

      const values = read('my-app', 'chart', 'values.yaml');
      expect(values).toContain('  repository: my-app\n');
      expect(values).toContain('server:\n  port: 8080\n');
      expect(values).toContain('  runIn: initContainer\n');
      expect(values).toContain('persistence:\n  enabled: true\n');
      expect(values).toContain('  DB_HOST: ""\n');
      expect(values).not.toContain('worker:');
    });

    test('adds a chart without a service to a project without a server', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--add',
        'kubernetes',
        '--exclude',
        'data',
        'web'
      );

      expect(exists('my-app', 'chart', 'templates', 'deployment.yaml')).toBe(
        true
      );
      expect(exists('my-app', 'chart', 'templates', 'service.yaml')).toBe(
        false
      );
      expect(
        exists('my-app', 'chart', 'templates', 'migrations-job.yaml')
      ).toBe(false);
      expect(read('my-app', 'chart', 'values.yaml')).not.toMatch(
        /^(server|migrations):/m
      );
    });

    test('generates docker-compose.yml without Redis', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--add',
        'data',
        'docker'
      );

      const compose = read('my-app', 'docker-compose.yml');
      expect(compose).not.toContain('redis');
      expect(compose).toContain('  my-app.migrations:');
      expect(compose).toContain('  sqlite-data:');
    });

    test('configures the Bun runtime', async () => {
      await run('MyApp', '--no-install', '--agent', 'none', '--runtime', 'bun');

      const { config } = readJson('my-app', 'appweaver.json');
      expect(config.app.runtime).toBe('bun');
      expect(config).not.toHaveProperty('cache');
    });

    test('runs the tests, the lint and the format with weaver on Bun', async () => {
      await run('MyApp', '--no-install', '--agent', 'none', '--runtime', 'bun');

      const { scripts, prettier } = readJson('my-app', 'package.json');
      expect(scripts).toMatchObject({
        test: 'weaver test --coverage',
        lint: 'weaver lint',
        format: 'weaver format'
      });
      expect(prettier).toBe('@appweaver/tooling/prettier');
      expect(read('my-app', 'eslint.config.mjs')).toContain("runtime: 'bun'");
    });

    test('installs the tooling package for the Node runtime', async () => {
      await run('MyApp', '--no-install', '--agent', 'none');

      const { devDependencies, scripts } = readJson('my-app', 'package.json');
      expect(devDependencies).toEqual({
        '@appweaver/tooling': cliVersion,
        typescript: rootPkg.scaffoldDependencies.companion.typescript
      });
      expect(scripts).toMatchObject({
        test: 'weaver test --coverage',
        e2e: 'weaver test --e2e'
      });
      expect(read('my-app', 'eslint.config.mjs')).toContain(
        "from '@appweaver/tooling/eslint'"
      );
      expect(exists('my-app', '.prettierrc')).toBe(false);
      expect(readJson('my-app', 'tsconfig.json').compilerOptions.types).toEqual(
        ['node', 'jest']
      );
    });

    test('installs the Bun types instead of Jest for the Bun runtime', async () => {
      await run('MyApp', '--no-install', '--agent', 'none', '--runtime', 'bun');

      const { devDependencies } = readJson('my-app', 'package.json');
      expect(devDependencies).toHaveProperty('@types/bun');
      expect(devDependencies).toHaveProperty('typescript');
      expect(devDependencies).not.toHaveProperty('jest');
      expect(devDependencies).not.toHaveProperty('@swc/jest');
      expect(readJson('my-app', 'tsconfig.json').compilerOptions.types).toEqual(
        ['bun']
      );
    });

    test('generates the Node Dockerfile running as an unprivileged user', async () => {
      await run('MyApp', '--no-install', '--agent', 'none', '--add', 'docker');

      const dockerfile = read('my-app', 'Dockerfile');
      expect(dockerfile).toContain('FROM node:');
      expect(dockerfile).toContain('USER node');
      expect(exists('my-app', 'Dockerfile.bun')).toBe(false);
      expect(exists('my-app', '.dockerignore')).toBe(true);
      // The version of a release, and the line endings of start.sh
      expect(dockerfile).toContain('ARG APP_VERSION\n');
      expect(read('my-app', '.gitattributes')).toContain('*.sh text eol=lf');
    });

    test('releases the project with the workflow of GitHub by default', async () => {
      const logs = await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--add',
        'release'
      );

      expect(logs).toContain('Adding module docker, required by release.');
      expect(read('my-app', '.releaserc.yml')).toContain(
        '"@semantic-release/github"'
      );
      expect(exists('my-app', '.github', 'workflows', 'release.yml')).toBe(
        true
      );
      expect(exists('my-app', '.gitlab-ci.yml')).toBe(false);
      expect(logs.at(-1)).toContain(
        'is released by .github/workflows/release.yml'
      );
    });

    test('releases the project with the pipeline of the release platform', async () => {
      const logs = await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--add',
        'release',
        '--release-platform',
        'GitLab'
      );

      expect(read('my-app', '.releaserc.yml')).toContain(
        '"@semantic-release/gitlab"'
      );
      expect(read('my-app', '.gitlab-ci.yml')).toContain(
        'RELEASE_IMAGE: $CI_REGISTRY_IMAGE'
      );
      expect(exists('my-app', '.github')).toBe(false);
      expect(logs.at(-1)).toContain('Job token permissions');
    });

    test('leaves the release pipeline to the project without a platform', async () => {
      const logs = await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--add',
        'release',
        '--release-platform',
        'none'
      );

      expect(read('my-app', '.releaserc.yml')).not.toContain(
        '@semantic-release/git'
      );
      expect(exists('my-app', '.github')).toBe(false);
      expect(exists('my-app', '.gitlab-ci.yml')).toBe(false);
      expect(logs.at(-1)).toContain(
        'Run "npx --yes --package semantic-release@'
      );
    });

    test('ignores the release platform without the release module', async () => {
      const logs = await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--release-platform',
        'gitlab'
      );

      expect(logs).toContain(
        'Ignoring --release-platform, the release module it configures is left out.'
      );
      expect(exists('my-app', '.gitlab-ci.yml')).toBe(false);
    });

    test('generates the Bun Dockerfile for the Bun runtime', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--runtime',
        'bun',
        '--add',
        'docker'
      );

      const dockerfile = read('my-app', 'Dockerfile');
      expect(dockerfile).toContain('FROM oven/bun:');
      expect(dockerfile).toContain('USER bun');
      expect(exists('my-app', 'Dockerfile.bun')).toBe(false);
      expect(read('my-app', 'start.sh')).toContain('bun');
    });
  });

  describe('runtime', () => {
    const DETECTED = 'Creating a Bun project, as the command is run with Bun';

    const runtimeOf = (dir: string) =>
      readJson(dir, 'appweaver.json').config.app.runtime;

    test('creates a Node project when run with npm', async () => {
      const logs = await run('MyApp', '--no-install', '--agent', 'none');

      expect(runtimeOf('my-app')).toBeUndefined();
      expect(readJson('my-app', 'package.json').devDependencies).toHaveProperty(
        '@appweaver/tooling'
      );
      expect(logs.join('\n')).not.toContain(DETECTED);
      expect(logs.join('\n')).toContain('Run "npm install"');
    });

    test('creates a Node project without a user agent', async () => {
      delete process.env.npm_config_user_agent;

      await run('MyApp', '--no-install', '--agent', 'none');

      expect(runtimeOf('my-app')).toBeUndefined();
    });

    test.each([
      'pnpm/10.20.0 npm/? node/v24.11.0 linux x64',
      'yarn/4.10.3 npm/? node/v24.11.0 linux x64'
    ])('creates a Node project when run with %s', async (userAgent) => {
      process.env.npm_config_user_agent = userAgent;

      await run('MyApp', '--no-install', '--agent', 'none');

      expect(runtimeOf('my-app')).toBeUndefined();
    });

    test('creates a Bun project when run with Bun, reporting it', async () => {
      process.env.npm_config_user_agent = BUN_USER_AGENT;

      const logs = await run('MyApp', '--no-install', '--agent', 'none');

      expect(runtimeOf('my-app')).toBe('bun');
      expect(readJson('my-app', 'package.json').devDependencies).toHaveProperty(
        '@types/bun'
      );
      expect(logs[0]).toContain(DETECTED);
      expect(logs[0]).toContain('--runtime node');
      expect(logs.join('\n')).toContain('Run "bun install"');
    });

    test('creates a Node project with Bun for the node runtime', async () => {
      process.env.npm_config_user_agent = BUN_USER_AGENT;

      const logs = await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--runtime',
        'node'
      );

      expect(runtimeOf('my-app')).toBeUndefined();
      expect(logs.join('\n')).not.toContain(DETECTED);
      expect(logs.join('\n')).toContain('Run "npm install"');
    });

    test('creates a Bun project with npm for the bun runtime', async () => {
      const logs = await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--runtime',
        'Bun'
      );

      expect(runtimeOf('my-app')).toBe('bun');
      expect(logs.join('\n')).not.toContain(DETECTED);
    });
  });

  describe('agent files', () => {
    test('creates the Claude guidelines and the skill files', async () => {
      await run('MyApp', 'My description', '--no-install', '--agent', 'claude');

      expect(
        exists('my-app', '.claude', 'skills', 'appweaver', 'SKILL.md')
      ).toBe(true);
      expect(
        exists('my-app', '.claude', 'skills', 'appweaver', 'GUIDELINES.md')
      ).toBe(true);

      expect(
        readJson('my-app', 'package.json').devDependencies['@appweaver/skill']
      ).toBe(cliVersion);

      const guidelines = read('my-app', 'CLAUDE.md');
      expect(guidelines).toContain('# MyApp');
      expect(guidelines).toContain('My description');
      expect(guidelines).toContain('@.claude/skills/appweaver/GUIDELINES.md');
      expect(guidelines).toContain(
        'Add your own project-specific instructions below this line.'
      );
      expect(guidelines).not.toMatch(/^ /m);
    });

    test('creates a markdown reference for the other agents', async () => {
      await run('MyApp', '--no-install', '--agent', 'codex');

      expect(
        exists('my-app', '.agents', 'skills', 'appweaver', 'SKILL.md')
      ).toBe(true);
      expect(read('my-app', 'AGENTS.md')).toContain(
        '[Appweaver framework guidelines](.agents/skills/appweaver/GUIDELINES.md)'
      );
      expect(exists('my-app', 'CLAUDE.md')).toBe(false);
    });

    test('uses the .github directory for Copilot', async () => {
      await run('MyApp', '--no-install', '--agent', 'copilot');

      expect(
        exists('my-app', '.github', 'skills', 'appweaver', 'SKILL.md')
      ).toBe(true);
      expect(read('my-app', 'AGENTS.md')).toContain(
        '.github/skills/appweaver/GUIDELINES.md'
      );
    });

    test('tells the agent to write conventional commits with the release module', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'claude',
        '--add',
        'release',
        '--release-platform',
        'gitlab'
      );

      const guidelines = read('my-app', 'CLAUDE.md');
      expect(guidelines).toMatch(
        /below this line\. -->\n\n## Commits and releases\n\nWrite \[conventional commit\]/
      );
      expect(guidelines).toContain('(`.gitlab-ci.yml`, `.releaserc.yml`)');
      expect(guidelines).not.toMatch(/^ /m);
    });

    test('writes the guidelines of the release module like adding it to the project', async () => {
      await run('MyApp', '--no-install', '--agent', 'codex', '--add', 'docker');
      jest.restoreAllMocks();
      const { enableModules, loadProject } = jest.requireActual('../scaffold');
      const { files, context, enabled } = loadProject(
        path.join(root, 'my-app')
      );
      enableModules(files, context, enabled, ['release']);
      await files.commit();
      const added = read('my-app', 'AGENTS.md');

      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'codex',
        '--add',
        'release',
        '--force'
      );

      expect(added).toContain('## Commits and releases');
      expect(read('my-app', 'AGENTS.md')).toBe(added);
    });

    test('tells nothing of the commits without the release module', async () => {
      await run('MyApp', '--no-install', '--agent', 'claude');

      expect(read('my-app', 'CLAUDE.md')).not.toContain('Commits and releases');
    });

    test('creates no agent files for the none agent', async () => {
      await run('MyApp', '--no-install', '--agent', 'none');

      expect(exists('my-app', 'CLAUDE.md')).toBe(false);
      expect(exists('my-app', 'AGENTS.md')).toBe(false);
      expect(exists('my-app', '.claude')).toBe(false);
      expect(
        readJson('my-app', 'package.json').devDependencies['@appweaver/skill']
      ).toBeUndefined();
    });
  });

  describe('conventions', () => {
    /** Loads the CLI with the given arguments, returning the program it parses instead of running it. */
    const loadProgram = (...args: string[]) => {
      const parse = jest
        .spyOn(mockCommander.Command.prototype, 'parse')
        .mockReturnValue(undefined);
      process.argv = ['node', 'create', ...args];
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require('../create');
      });
      return parse.mock.contexts[0];
    };

    test.each([[[]], [['module']]])(
      'follows the CLI conventions with the arguments %j',
      (args: string[]) => {
        expect(cliConventionViolations(loadProgram(...args))).toEqual([]);
      }
    );

    test('lists the runtime option in the help', () => {
      const help: string = loadProgram().helpInformation();

      expect(help).toContain('--runtime <name>');
      expect(help).toContain('node, bun');
      expect(help).not.toContain('--bun');
    });
  });

  describe('option validation', () => {
    const runInvalid = (...args: string[]) => {
      const stderr: string[] = [];
      jest.spyOn(process.stderr, 'write').mockImplementation((chunk: any) => {
        stderr.push(String(chunk));
        return true;
      });
      const exit = jest.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit called');
      });

      process.argv = ['node', 'create', ...args];

      expect(() =>
        jest.isolateModules(() => {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          require('../create');
        })
      ).toThrow('process.exit called');

      return { stderr: stderr.join(''), exit };
    };

    test('rejects an unsupported database type', () => {
      const { stderr, exit } = runInvalid('MyApp', '--database', 'oracle');

      expect(stderr).toContain('Must be one of following');
      expect(stderr).toContain('sqlite');
      expect(exit).toHaveBeenCalledWith(1);
    });

    test('rejects an unknown release platform', () => {
      const { stderr, exit } = runInvalid(
        'MyApp',
        '--release-platform',
        'bitbucket'
      );

      expect(stderr).toContain(
        'Must be one of following: github, gitlab, none.'
      );
      expect(exit).toHaveBeenCalledWith(1);
    });

    test('rejects a port outside of the valid range', () => {
      expect(runInvalid('MyApp', '--port', '70000').stderr).toContain(
        'Must be an integer between 0 and 65535.'
      );
      expect(runInvalid('MyApp', '--port', 'abc').stderr).toContain(
        'Must be an integer between 0 and 65535.'
      );
    });

    test('rejects an unknown runtime', () => {
      const { stderr, exit } = runInvalid('MyApp', '--runtime', 'deno');

      expect(stderr).toContain('Must be one of following: node, bun.');
      expect(exit).toHaveBeenCalledWith(1);
      expect(fs.readdirSync(tempDir)).toEqual([]);
    });

    test('rejects the bun flag the runtime option replaced', () => {
      const { stderr, exit } = runInvalid('MyApp', '--no-install', '--bun');

      expect(stderr).toContain("unknown option '--bun'");
      expect(exit).toHaveBeenCalledWith(1);
      expect(fs.readdirSync(tempDir)).toEqual([]);
    });

    test('rejects an unknown agent type', () => {
      const { stderr } = runInvalid('MyApp', '--agent', 'robot');

      expect(stderr).toContain('Must be one of following');
      expect(stderr).toContain('claude');
    });

    test.each(['../evil', 'acme/app', '.hidden', 'café'])(
      'rejects the invalid project name %s',
      (name) => {
        const { stderr, exit } = runInvalid(name, '--no-install');

        expect(stderr).toContain(`Invalid project name: ${name}`);
        expect(exit).toHaveBeenCalledWith(1);
        expect(fs.readdirSync(tempDir)).toEqual([]);
      }
    );

    test('refuses a directory that is not empty without the force flag', () => {
      fs.mkdirSync(path.join(tempDir, 'my-app'));
      fs.writeFileSync(path.join(tempDir, 'my-app', 'notes.txt'), 'mine');

      const { stderr, exit } = runInvalid('MyApp', '--no-install');

      expect(stderr).toContain('is not empty, use --force');
      expect(exit).toHaveBeenCalledWith(1);
      expect(fs.readdirSync(path.join(tempDir, 'my-app'))).toEqual([
        'notes.txt'
      ]);
    });

    test('refuses a module package directory that is not empty without the force flag', () => {
      fs.mkdirSync(path.join(tempDir, 'appweaver-gcs'));
      fs.writeFileSync(path.join(tempDir, 'appweaver-gcs', 'notes.txt'), '');

      const { stderr } = runInvalid('module', '@acme/appweaver-gcs');

      expect(stderr).toContain('is not empty, use --force');
    });

    test('rejects a missing project name', () => {
      const { stderr } = runInvalid();

      expect(stderr).toContain('name');
    });

    test('rejects an unknown module', () => {
      const { stderr, exit } = runInvalid('MyApp', '--add', 'redis,graphql');

      expect(stderr).toContain('Unknown module: graphql.');
      expect(exit).toHaveBeenCalledWith(1);
    });

    test('rejects a module both added and excluded', () => {
      expect(
        runInvalid('MyApp', '--add', 'mailer', '--exclude', 'mailer').stderr
      ).toContain('Module mailer cannot be both added and excluded.');
    });

    test('rejects an unknown excluded module', () => {
      expect(
        runInvalid('MyApp', '--all', '--exclude', 'graphql').stderr
      ).toContain('Unknown module: graphql.');
    });

    test('rejects excluding the data module of the default web module', () => {
      expect(runInvalid('MyApp', '--exclude', 'data').stderr).toContain(
        'Module web requires data, exclude web as well.'
      );
    });

    test('rejects excluding a module an added one requires', () => {
      expect(
        runInvalid('MyApp', '--all', '--exclude', 'redis').stderr
      ).toContain('Module queue requires redis, exclude queue as well.');
    });

    test('accepts an uppercase database type', async () => {
      await run(
        'MyApp',
        '--no-install',
        '--agent',
        'none',
        '--database',
        'PostgreSQL',
        '--add',
        'data'
      );

      expect(
        readJson('my-app', 'appweaver.json').config.database.url
      ).toContain('postgresql://');
    });
  });
});
