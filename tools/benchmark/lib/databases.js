const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const appDir = path.join(__dirname, '..', 'app');
const password = 'Benchmark-0';

/**
 * The databases of the benchmarks, each in a container of its own on the network of the host, so no proxy of Docker
 * sits between the application and the database, with the default settings of its image.
 */
const databases = {
  postgresql: {
    image: 'postgres:18',
    env: { POSTGRES_PASSWORD: password },
    args: ['-p', '55432'],
    url: (name) => `postgresql://postgres:${password}@localhost:55432/${name}`,
    ready: ['pg_isready', '-h', 'localhost', '-p', '55432']
  },
  mysql: {
    image: 'mysql:8.4',
    env: { MYSQL_ROOT_PASSWORD: password },
    args: ['--port=53306', '--mysqlx=OFF'],
    url: (name) => `mysql://root:${password}@127.0.0.1:53306/${name}`,
    // The server of the initialization listens on no port
    ready: ['mysqladmin', 'ping', '-h', '127.0.0.1', '-P', '53306', '-uroot', `-p${password}`]
  },
  sqlserver: {
    image: 'mcr.microsoft.com/mssql/server:2022-latest',
    env: { ACCEPT_EULA: 'Y', MSSQL_SA_PASSWORD: password, MSSQL_TCP_PORT: '51433' },
    args: [],
    url: (name) =>
      `sqlserver://localhost:51433;database=${name};user=sa;password=${password};trustServerCertificate=true`,
    ready: [
      '/opt/mssql-tools18/bin/sqlcmd',
      '-S',
      'localhost,51433',
      '-U',
      'sa',
      '-P',
      password,
      '-C',
      '-Q',
      'SELECT 1'
    ]
  },
  sqlite: {
    url: (name) => `file:./data/${name}.db`
  },
  redis: {
    image: 'redis:7.4.9',
    env: {},
    args: ['--port', '56379', '--save', ''],
    url: () => 'redis://localhost:56379/0',
    ready: ['redis-cli', '-p', '56379', 'ping']
  }
};

const container = (type) => `appweaver-benchmark-${type}`;
const docker = (...args) =>
  execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** Creates the container of a database again, empty, and waits until it answers. */
async function createDatabase(type, cores) {
  const { image, env, args, ready } = databases[type];
  if (!image) {
    fs.rmSync(path.join(appDir, 'data'), { recursive: true, force: true });
    fs.mkdirSync(path.join(appDir, 'data'), { recursive: true });
    return;
  }
  removeDatabase(type);
  const variables = Object.entries(env).flatMap(([key, value]) => ['-e', `${key}=${value}`]);
  docker(
    'run',
    '-d',
    '--name',
    container(type),
    '--network',
    'host',
    '--cpuset-cpus',
    cores,
    ...variables,
    image,
    ...args
  );
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      docker('exec', container(type), ...ready);
      return;
    } catch (error) {
      if (Date.now() > deadline) {
        throw new Error(`${type} did not start: ${error.stderr}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
}

function removeDatabase(type) {
  if (databases[type].image) {
    try {
      docker('rm', '-f', '-v', container(type));
    } catch {
      // Not created yet
    }
  }
}

/** Freezes every container but those of the given databases, so an idle database takes no CPU from a run. */
function useDatabases(types) {
  const running = docker('ps', '--format', '{{.Names}}|{{.Status}}')
    .split('\n')
    .map((line) => line.split('|'));
  for (const [name, status] of running) {
    const type = Object.keys(databases).find((key) => container(key) === name);
    if (!type) {
      continue;
    }
    const paused = status.includes('(Paused)');
    if (paused === types.includes(type)) {
      docker(paused ? 'unpause' : 'pause', name);
    }
  }
}

/** Reads the CPU time of the container of a database, in seconds. SQLite has none, since it runs in the application. */
function databaseCpu(type) {
  if (!databases[type].image) {
    return () => undefined;
  }
  const pid = docker('inspect', '-f', '{{.State.Pid}}', container(type));
  const groups = fs.readFileSync(`/proc/${pid}/cgroup`, 'utf8');
  const v1 = /^\d+:cpuacct:(.*)$/m.exec(groups)?.[1];
  if (v1) {
    return () => Number(fs.readFileSync(`/sys/fs/cgroup/cpuacct${v1}/cpuacct.usage`, 'utf8')) / 1e9;
  }
  const file = `/sys/fs/cgroup${/^0::(.*)$/m.exec(groups)[1]}/cpu.stat`;
  return () => Number(/^usage_usec (\d+)$/m.exec(fs.readFileSync(file, 'utf8'))[1]) / 1e6;
}

/** The environment of the application pointing it at a database. */
function databaseEnv(type, name) {
  const dir = `./database/${type}`;
  return {
    DATABASE_TYPE: type,
    DATABASE_URL: databases[type].url(name),
    DATABASE_SCHEMA_PATH: `${dir}/schema.prisma`,
    DATABASE_MIGRATIONS_DIR_PATH: `${dir}/migrations`,
    DATABASE_CLIENT_OUTPUT_DIR_PATH: `${dir}/client`
  };
}

module.exports = { appDir, databases, createDatabase, removeDatabase, useDatabases, databaseCpu, databaseEnv };
