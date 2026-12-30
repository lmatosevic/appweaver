import { Type } from 'typebox';
import { defineConfig, readRawConfig } from './define-config';
import { loadPackageJson } from './config-loader';
import { Environment, LogLevel, Runtime } from '../enums';
import { Duration, resolveEnvironment, Size } from '../utils';

export const appConfig = defineConfig(
  'app',
  {
    /** Application environment. Values: `test`, `local`, `dev`, `staging`, `qa`, `prod`. Mapped from `NODE_ENV`, where `development` resolves to `dev` and `production` to `prod`. Default: `'prod'`. */
    ENV: Type.Union([Type.Enum(Environment), Type.String()], {
      default: Environment.Production,
      mapFrom: 'NODE_ENV'
    }),
    /** Application name. Default: `'Appweaver'`. */
    NAME: Type.String({ default: 'Appweaver' }),
    /** Application version. Mapped from `npm_package_version`. Default: `'unknown'`. */
    VERSION: Type.String({
      default: 'unknown',
      mapFrom: 'npm_package_version'
    }),
    /** Application description. */
    DESCRIPTION: Type.Optional(Type.String()),
    /** Application hostname URL. Defaults to `http://localhost:{SERVER_PORT}` if not set. */
    HOSTNAME: Type.String({ default: '' }),
    /** Base of the type URIs of the application, i.e. of the error responses (`urn:appweaver:error:resource-not-found`). A
     * URL base, i.e. `https://docs.example.com/types`, is joined with slashes instead. Default: `'urn:appweaver'`. */
    TYPE_BASE: Type.String({ default: 'urn:appweaver' }),
    /** How long the application may take to stop, milliseconds or a duration string, `0` for no limit. What still runs
     * then (a request, a job, a hook) is left behind, and the process exits with a failure. The last fifth of it (2
     * seconds at most) is kept to close the drivers. Keep it within the time the platform waits before it kills the
     * process (10 seconds on Docker, 30 on Kubernetes). Default: `'10s'`. */
    SHUTDOWN_TIMEOUT: Duration({ default: '10s', minimum: 0 }),
    /** How long the application keeps serving after a termination signal, milliseconds or a duration string, while its
     * readiness already answers 503: the time the load balancer needs to stop sending it requests, i.e. `'5s'` on
     * Kubernetes. A second signal ends the wait. It comes before `app.shutdownTimeout`, so the platform waits for both.
     * Default: `0`. */
    SHUTDOWN_DELAY: Duration({ default: 0, minimum: 0 }),
    /** JavaScript runtime. Auto-detected as `bun` if Bun is present, otherwise `node`. */
    RUNTIME: Type.Enum(Runtime, {
      default: 'Bun' in globalThis ? Runtime.Bun : Runtime.Node
    }),
    /** Path to compiled build artifacts. Default: `'./dist'`. */
    BUILD_PATH: Type.String({ default: './dist' }),
    /** Path to the application source code. Default: `'./src'`. */
    SOURCE_PATH: Type.String({ default: './src' }),
    /** Glob pattern for scanning application files. Default: `'<srcPath>/"*"/index.ts'`. */
    SCAN_FILES_PATTERN: Type.String({ default: '<srcPath>/*/index.ts' }),
    /** Path to the application entry point file. Default: `'<srcPath>/main.ts'`. */
    MAIN_FILE_PATH: Type.String({ default: '<srcPath>/main.ts' }),
    /** Path to the directory of the tasks `weaver run` lists and runs by name. Default: `'<srcPath>/tasks'`. */
    TASKS_DIR_PATH: Type.String({ default: '<srcPath>/tasks' }),
    /** Glob pattern of the manifests of the local modules, empty to find none. Default:
     * `'<srcPath>/modules/"*"/module.ts'`. */
    MODULES_PATTERN: Type.String({ default: '<srcPath>/modules/*/module.ts' }),
    /** Paths of the module manifests to enable besides the package and local modules, relative to the project root,
     * i.e. the built `../shared/dist/module.js`. Default: `[]`. */
    MODULES: Type.Array(Type.String(), { default: [] }),
    /** Names of the modules to leave disabled, i.e. `@appweaver/web` for an application without a server. Default:
     * `[]`. */
    MODULES_DISABLED: Type.Array(Type.String(), { default: [] })
  },
  {
    transform: (values) => ({
      ...values,
      ENV: resolveEnvironment(values.ENV),
      VERSION: values.VERSION === 'unknown' ? packageVersion() : values.VERSION,
      HOSTNAME: values.HOSTNAME || defaultHostname(),
      SCAN_FILES_PATTERN: values.SCAN_FILES_PATTERN.replace(
        '<srcPath>',
        values.SOURCE_PATH
      ),
      MAIN_FILE_PATH: values.MAIN_FILE_PATH.replace(
        '<srcPath>',
        values.SOURCE_PATH
      ),
      TASKS_DIR_PATH: values.TASKS_DIR_PATH.replace(
        '<srcPath>',
        values.SOURCE_PATH
      ),
      MODULES_PATTERN: values.MODULES_PATTERN.replace(
        '<srcPath>',
        values.SOURCE_PATH
      )
    })
  }
);

export const logConfig = defineConfig('log', {
  /** Minimum log level. Values: `silent`, `trace`, `debug`, `info`, `warn`, `error`, `fatal`. Default: `'info'`. */
  LEVEL: Type.Enum(LogLevel, { default: LogLevel.Info }),
  /** Log level of each named logger (`createLogger`), overriding `LEVEL`, i.e. `{ database: 'trace', cache: 'error' }`.
   * `silent` disables a logger. An entry is its own key (`LOG_LEVELS_DATABASE=trace`), or a pair of the
   * `LOG_LEVELS=database:trace,cache:error` list. Default: `{}`. */
  LEVELS: Type.Record(Type.String(), Type.Enum(LogLevel), { default: {} }),
  /** Path to a log file. If unset, logs to console only. */
  PATH: Type.Optional(Type.String()),
  /** Stream of the console logs: `stdout`, or `stderr` to keep stdout for the output of a program, as `weaver run`
   * does for a task. Default: `'stdout'`. */
  STREAM: Type.Enum(['stdout', 'stderr'], { default: 'stdout' }),
  /** Enable log file rotation. Default: `true`. */
  ROTATE: Type.Boolean({ default: true }),
  /** Maximum size per log file before rotation, bytes or a size string. Default: `'100MB'`. */
  ROTATE_SIZE: Size({ default: '100MB', minimum: 1 }),
  /** Maximum total size of all log files, bytes or a size string. Default: `'5GB'`. */
  ROTATE_MAX_SIZE: Size({ default: '5GB', minimum: 1 }),
  /** Maximum number of rotated log files to keep. Default: `1000`. */
  ROTATE_MAX_FILES: Type.Integer({ default: 1000 }),
  /** Rotation interval, milliseconds or a duration string of whole seconds (`'1d'` for daily). Default: `'1d'`. */
  ROTATE_INTERVAL: Duration({ default: '1d', minimum: 1000 }),
  /** Compress rotated log files with gzip. Default: `true`. */
  ROTATE_COMPRESS: Type.Boolean({ default: true }),
  /** Enable pretty-printed JSON logs. Default: `false`. */
  PRETTY: Type.Boolean({ default: false }),
  /** Write every log record before the next statement runs, instead of
   * buffering it. Costs throughput, and keeps the output flushed and in order
   * where it must not be lost, such as tests. Default: `false`. */
  SYNC: Type.Boolean({ default: false })
});

/** The version of the local package.json, `unknown` when there is none. */
function packageVersion(): string {
  try {
    return loadPackageJson().version || 'unknown';
  } catch {
    // package.json does not exist in the project root
    return 'unknown';
  }
}

/** The URL of the server address, `localhost` for the wildcard host. */
function defaultHostname(): string {
  const host =
    (readRawConfig('SERVER_HOST') as string | undefined) ?? '0.0.0.0';
  const port = (readRawConfig('SERVER_PORT') as string | undefined) ?? '5000';
  return `http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`;
}
