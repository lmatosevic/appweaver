import path from 'node:path';
import {
  flattenTranslations,
  inlineTranslations
} from '../utils/translation-util';
import {
  addDatabaseServices,
  addRedisService,
  addServerPort,
  removeDatabaseServices,
  removeRedisService,
  removeServerPort,
  setPostgresImage
} from './compose-util';
import { chartState, chartValuesFile, syncChartValues } from './chart-util';
import { defaultConfigFile, isYamlFile, updateYamlValues } from './config-file';
import { getSecretsEnv, getSqliteGitignore } from './database-config';
import {
  addDockerfileBlock,
  DockerfileBlock,
  removeDockerfileBlock
} from './dockerfile-util';
import { ConfigEntry, ModuleDefinition, modules, sortModules } from './modules';
import { packageVersion } from './package-versions';
import { ProjectFiles } from './project-files';
import {
  defaultReleasePlatform,
  releaseGuidelines,
  releasePipelineFiles,
  releaseVariables
} from './release-config';
import {
  collectTemplateFiles,
  readTemplateSource,
  readTemplateText,
  TemplateFile,
  templatesDir
} from './template-files';
import { ModuleName, ProjectContext, ReleasePlatform, Runtime } from './types';

/** The outcome of adding or removing modules. */
export type ModuleChangeResult = {
  /** Whether the dependencies of package.json changed, so they need to be installed. */
  packagesChanged: boolean;
  /** The changes that could not be made, to be made by hand. */
  warnings: string[];
};

export type EnableModulesOptions = {
  /** Overwrite the files that already exist instead of skipping them. */
  force?: boolean;
};

/** The state of a module change, passed to the integrations. */
type ModuleScaffold = {
  files: ProjectFiles;
  context: ProjectContext;
  /** The enabled modules, updated as each module is added or removed. */
  enabled: Set<ModuleName>;
  /** The modules being removed, whose directories are deleted after the files of the other ones. */
  removed: Set<ModuleName>;
  force: boolean;
  warnings: string[];
};

/**
 * What a module changes in the files of the base project, or what it adds to a project when another module is enabled
 * too, with the files of the `templates/modules/<first>+<second>` directory.
 */
type ModuleIntegration = {
  modules: [ModuleName] | [ModuleName, ModuleName];
  /** Called with the module whose addition enables both. */
  enable?(scaffold: ModuleScaffold, name: ModuleName): void;
  /** Called with the module whose removal disables both. */
  disable?(scaffold: ModuleScaffold, name: ModuleName): void;
};

const publicBlock: DockerfileBlock = {
  comment: 'Copy public static files',
  instructions: ['COPY --from=build /usr/app/public /usr/app/public'],
  before: [
    'Copy templates',
    'Copy translation files',
    'Copy Prisma config',
    'Copy config file/s'
  ]
};

const templatesBlock: DockerfileBlock = {
  comment: 'Copy templates',
  instructions: ['COPY --from=build /usr/app/templates /usr/app/templates'],
  before: ['Copy translation files', 'Copy Prisma config', 'Copy config file/s']
};

const localesBlock: DockerfileBlock = {
  comment: 'Copy translation files',
  instructions: ['COPY --from=build /usr/app/locales /usr/app/locales'],
  before: ['Copy Prisma config', 'Copy config file/s']
};

const prismaBlock: DockerfileBlock = {
  comment: 'Copy Prisma config, database migrations, and schema file',
  instructions: [
    'COPY --from=build /usr/app/prisma.config.ts /usr/app/prisma.config.ts',
    'COPY --from=build /usr/app/database/migrations /usr/app/database/migrations',
    'COPY --from=build /usr/app/database/schema.prisma /usr/app/database/schema.prisma'
  ],
  before: ['Copy config file/s']
};

/** The directory of the SQLite database file, the volume of docker-compose.yml. */
const sqliteDataBlock = (runtime: Runtime): DockerfileBlock => ({
  comment:
    'Create the directory of the SQLite database, writable by the application user',
  instructions: [`RUN mkdir data && chown ${runtime}:${runtime} data`],
  before: ['Run the application as an unprivileged user']
});

/** The start.sh anchor the container roles are inserted before. */
const unknownRole = 'else\n  echo "Could not match the container role';

const translationFile = 'locales/en.json';

/** The Twilio account of the SMS sender, set in the environment of a deployment. */
const twilioEnv =
  '\n# Twilio account of the SMS sender, used outside the dev and test environments\nSMS_TWILIO_ACCOUNT_SID=\nSMS_TWILIO_AUTH_TOKEN=\nSMS_SENDER=\n';

/** The bucket of the S3 file storage, set in the environment of a deployment. */
const s3Env =
  '\n# Bucket of the S3 file storage, used outside the dev and test environments\nSTORAGE_S3_BUCKET=\nSTORAGE_S3_REGION=\nSTORAGE_S3_ENDPOINT=\nSTORAGE_S3_ACCESS_KEY_ID=\nSTORAGE_S3_SECRET_ACCESS_KEY=\n';

/** The Stripe account of the payments: without it the built-in fake gateway takes them, outside of production. */
const stripeEnv =
  '\n# Stripe account of the payments, the built-in fake gateway is used while empty, outside of production\nPAYMENTS_GATEWAYS_STRIPE_SECRET_KEY=\nPAYMENTS_GATEWAYS_STRIPE_PUBLIC_KEY=\nPAYMENTS_GATEWAYS_STRIPE_WEBHOOK_SECRET=\n';

/** The network and the wallet of the blockchain: without them the built-in mock network, outside of production. */
const blockchainEnv =
  '\n# Blockchain network (RPC URLs of its nodes) and wallet key, the built-in mock network is used while empty, outside of production\nBLOCKCHAIN_NETWORKS_MAINNET_RPC_URLS=\nBLOCKCHAIN_WALLETS_TREASURY_PRIVATE_KEY=\n';

/** The mailbox of the received emails: without it the built-in memory channel alone, outside of production. */
const messagingEnv =
  '\n# Mailbox of the received emails: the driver (imap) with the host and the account of its server, the built-in memory channel alone while empty, outside of production\nMESSAGING_CHANNELS_INBOX_DRIVER=\nMESSAGING_CHANNELS_INBOX_HOST=\nMESSAGING_CHANNELS_INBOX_USERNAME=\nMESSAGING_CHANNELS_INBOX_PASSWORD=\n';

/** The secret signing the tokens, required outside the dev, local and test environments, which generate keys, and the
 * account the seeder creates. */
const webEnv =
  '\n# The secret signing the tokens, required in production: 32 characters or more, i.e. openssl rand -base64 48\nSECURITY_JWT_SECRET=\n' +
  '\n# Admin account of the first seeding, an address of your own: its password resets are sent there\nSYSTEM_ADMIN_INITIAL_EMAIL=admin@example.com\n';

/** The guidelines files of the AI agents, the first one a project has holding its own instructions. */
const guidelinesFiles = ['AGENTS.md', 'CLAUDE.md'];

/** The modules the values of the Helm chart follow, each with the templates of its `<module>+kubernetes` directory. */
const chartModules: ModuleName[] = [
  'data',
  'web',
  'redis',
  'queue',
  'scheduler',
  's3',
  'telemetry'
];

/** The first of the texts a file holds, the one a text is inserted before. */
function firstPresent(
  scaffold: { files: { read(file: string): string | undefined } },
  file: string,
  texts: string[]
): string | undefined {
  const content = scaffold.files.read(file);
  return texts.find((text) => content?.includes(text));
}

const integrations: ModuleIntegration[] = [
  // The secret of the tokens and the admin account
  {
    modules: ['web'],
    enable: (scaffold) => {
      for (const file of ['.env', '.env.example']) {
        // Before the Twilio account, the bucket, the Stripe account, the blockchain keys and the mailbox, so the order
        // does not depend on the module added first
        addText(
          scaffold,
          file,
          webEnv,
          firstPresent(scaffold, file, [
            twilioEnv,
            s3Env,
            stripeEnv,
            blockchainEnv,
            messagingEnv
          ])
        );
      }
    },
    disable: (scaffold) => {
      for (const file of ['.env', '.env.example']) {
        removeText(scaffold, file, webEnv);
      }
    }
  },
  // The database password referenced by the URL of the config file, and the ignored SQLite database files
  {
    modules: ['data'],
    enable: (scaffold) => {
      const { database } = scaffold.context;
      for (const file of ['.env', '.env.example']) {
        // Before the secret of the tokens, the Twilio account, the bucket, the Stripe account, the blockchain keys
        // and the mailbox, so the order does not depend on the module added first
        addText(
          scaffold,
          file,
          getSecretsEnv(scaffold.context),
          firstPresent(scaffold, file, [
            webEnv,
            twilioEnv,
            s3Env,
            stripeEnv,
            blockchainEnv,
            messagingEnv
          ])
        );
      }
      addText(scaffold, '.gitignore', getSqliteGitignore(database), '# OS');
    },
    disable: (scaffold) => {
      const { database } = scaffold.context;
      for (const file of ['.env', '.env.example']) {
        removeText(scaffold, file, getSecretsEnv(scaffold.context));
      }
      removeText(scaffold, '.gitignore', getSqliteGitignore(database));
    }
  },
  // The Twilio account of the SMS sender
  {
    modules: ['sms'],
    enable: (scaffold) => {
      for (const file of ['.env', '.env.example']) {
        // Before the bucket, the Stripe account, the blockchain keys and the mailbox, so the order does not depend on
        // the module added first
        addText(
          scaffold,
          file,
          twilioEnv,
          firstPresent(scaffold, file, [
            s3Env,
            stripeEnv,
            blockchainEnv,
            messagingEnv
          ])
        );
      }
    },
    disable: (scaffold) => {
      for (const file of ['.env', '.env.example']) {
        removeText(scaffold, file, twilioEnv);
      }
    }
  },
  // The bucket of the S3 file storage
  {
    modules: ['s3'],
    enable: (scaffold) => {
      for (const file of ['.env', '.env.example']) {
        // Before the Stripe account, the blockchain keys and the mailbox, so the order does not depend on the module
        // added first
        addText(
          scaffold,
          file,
          s3Env,
          firstPresent(scaffold, file, [stripeEnv, blockchainEnv, messagingEnv])
        );
      }
    },
    disable: (scaffold) => {
      for (const file of ['.env', '.env.example']) {
        removeText(scaffold, file, s3Env);
      }
    }
  },
  // The Stripe account of the payments
  {
    modules: ['payments'],
    enable: (scaffold) => {
      for (const file of ['.env', '.env.example']) {
        // Before the blockchain keys and the mailbox, so the order does not depend on the module added first
        addText(
          scaffold,
          file,
          stripeEnv,
          firstPresent(scaffold, file, [blockchainEnv, messagingEnv])
        );
      }
    },
    disable: (scaffold) => {
      for (const file of ['.env', '.env.example']) {
        removeText(scaffold, file, stripeEnv);
      }
    }
  },
  // The network and the wallet of the blockchain
  {
    modules: ['blockchain'],
    enable: (scaffold) => {
      for (const file of ['.env', '.env.example']) {
        // Before the mailbox, so the order does not depend on the module added first
        addText(
          scaffold,
          file,
          blockchainEnv,
          firstPresent(scaffold, file, [messagingEnv])
        );
      }
    },
    disable: (scaffold) => {
      for (const file of ['.env', '.env.example']) {
        removeText(scaffold, file, blockchainEnv);
      }
    }
  },
  // The mailbox of the received emails
  {
    modules: ['messaging'],
    enable: (scaffold) => {
      for (const file of ['.env', '.env.example']) {
        addText(scaffold, file, messagingEnv);
      }
    },
    disable: (scaffold) => {
      for (const file of ['.env', '.env.example']) {
        removeText(scaffold, file, messagingEnv);
      }
    }
  },
  {
    modules: ['data', 'docker'],
    enable: (scaffold) => {
      editFile(scaffold, 'docker-compose.yml', (content) =>
        addDatabaseServices(
          content,
          scaffold.context,
          scaffold.enabled.has('timeseries')
        )
      );
      addBlock(scaffold, prismaBlock);
      if (scaffold.context.database === 'sqlite') {
        addBlock(scaffold, sqliteDataBlock(scaffold.context.runtime));
      }
      addText(
        scaffold,
        'start.sh',
        getDatabaseRoles(scaffold.context.runtime),
        unknownRole
      );
    },
    disable: (scaffold) => {
      editFile(scaffold, 'docker-compose.yml', (content) =>
        removeDatabaseServices(content, scaffold.context)
      );
      removeBlock(scaffold, prismaBlock);
      removeBlock(scaffold, sqliteDataBlock(scaffold.context.runtime));
      removeText(
        scaffold,
        'start.sh',
        getDatabaseRoles(scaffold.context.runtime)
      );
    }
  },
  {
    modules: ['web', 'docker'],
    enable: (scaffold) => {
      editFile(scaffold, 'docker-compose.yml', (content) =>
        addServerPort(content, scaffold.context)
      );
      addBlock(scaffold, publicBlock);
    },
    disable: (scaffold) => {
      editFile(scaffold, 'docker-compose.yml', (content) =>
        removeServerPort(content, scaffold.context)
      );
      removeBlock(scaffold, publicBlock);
    }
  },
  {
    modules: ['redis', 'docker'],
    enable: (scaffold) =>
      editFile(scaffold, 'docker-compose.yml', (content) =>
        addRedisService(content, scaffold.context.name)
      ),
    disable: (scaffold) =>
      editFile(scaffold, 'docker-compose.yml', (content) =>
        removeRedisService(content, scaffold.context.name)
      )
  },
  // The time series of PostgreSQL in TimescaleDB, run by the PostgreSQL service
  {
    modules: ['timeseries', 'docker'],
    enable: (scaffold) =>
      editFile(scaffold, 'docker-compose.yml', (content) =>
        setPostgresImage(content, true)
      ),
    disable: (scaffold) =>
      editFile(scaffold, 'docker-compose.yml', (content) =>
        setPostgresImage(content, false)
      )
  },
  // The commit messages the releases are worked out from, in the guidelines of the AI agents
  {
    modules: ['release'],
    enable: (scaffold) => {
      const file = guidelinesFiles.find((name) => scaffold.files.exists(name));
      if (file) {
        addText(scaffold, file, releaseGuidelines(releasePlatform(scaffold)));
      }
    },
    disable: (scaffold) => {
      for (const file of guidelinesFiles) {
        removeText(
          scaffold,
          file,
          releaseGuidelines(releasePlatform(scaffold))
        );
      }
    }
  },
  // The account email templates, copied by the generic file handling, replace the placeholder of the empty directory
  {
    modules: ['mailer', 'templates'],
    enable: (scaffold) => scaffold.files.remove('templates/.gitkeep'),
    disable: (scaffold, name) => {
      if (name === 'mailer') {
        restoreTemplatesPlaceholder(scaffold, 'mailer+templates');
      }
    }
  },
  // The account SMS templates, like the email ones
  {
    modules: ['sms', 'templates'],
    enable: (scaffold) => scaffold.files.remove('templates/.gitkeep'),
    disable: (scaffold, name) => {
      if (name === 'sms') {
        restoreTemplatesPlaceholder(scaffold, 'sms+templates');
      }
    }
  },
  // The pages of the authentication: the sign-in, the 2FA and the password reset
  {
    modules: ['web', 'templates'],
    enable: (scaffold) => scaffold.files.remove('templates/.gitkeep'),
    disable: (scaffold, name) => {
      if (name === 'web') {
        restoreTemplatesPlaceholder(scaffold, 'web+templates');
      }
    }
  },
  {
    modules: ['web', 'locales'],
    enable: (scaffold) => addSourceTranslations(scaffold, 'auth'),
    disable: (scaffold, name) => {
      if (name === 'web') {
        removeSourceTranslations(scaffold, 'auth');
      }
    }
  },
  // What the sign-in page tells about the MCP client asking for the access
  {
    modules: ['mcp', 'locales'],
    enable: (scaffold) => addSourceTranslations(scaffold, 'mcp'),
    disable: (scaffold, name) => {
      if (name === 'mcp') {
        removeSourceTranslations(scaffold, 'mcp');
      }
    }
  },
  // The English texts of the account emails, in the translation file of the project
  {
    modules: ['mailer', 'locales'],
    enable: (scaffold) => addSourceTranslations(scaffold, 'emails'),
    // Removing the locales deletes the whole file
    disable: (scaffold, name) => {
      if (name === 'mailer') {
        removeSourceTranslations(scaffold, 'emails');
      }
    }
  },
  // The English texts of the account SMS messages, like the email ones
  {
    modules: ['sms', 'locales'],
    enable: (scaffold) => addSourceTranslations(scaffold, 'sms'),
    disable: (scaffold, name) => {
      if (name === 'sms') {
        removeSourceTranslations(scaffold, 'sms');
      }
    }
  },
  {
    modules: ['templates', 'locales'],
    // The scaffolded templates still holding the English texts get the `t` calls back
    enable: (scaffold) => {
      const translations = loadSourceTranslations();
      for (const file of collectScaffoldedTemplates(scaffold)) {
        const source = readTemplateSource(file.source).toString('utf8');
        if (
          scaffold.files.read(file.path) ===
          inlineTemplate(file.path, source, translations)
        ) {
          scaffold.files.write(file.path, source);
        }
      }
    },
    // Every template keeps rendering the English texts of the translation file it loses
    disable: (scaffold, name) => {
      if (name !== 'locales') {
        return;
      }
      const translations = flattenTranslations(
        scaffold.files.readJson(translationFile) ?? {}
      );
      for (const file of scaffold.files.list('templates')) {
        const content = scaffold.files.read(file);
        if (!file.endsWith('.hbs') || content === undefined) {
          continue;
        }
        try {
          scaffold.files.write(
            file,
            inlineTemplate(file, content, translations)
          );
        } catch (e) {
          scaffold.warnings.push(
            `Unable to write the English texts into ${file}: ${(e as Error).message}`
          );
        }
      }
    }
  },
  {
    modules: ['templates', 'docker'],
    enable: (scaffold) => addBlock(scaffold, templatesBlock),
    disable: (scaffold) => removeBlock(scaffold, templatesBlock)
  },
  {
    modules: ['locales', 'docker'],
    enable: (scaffold) => addBlock(scaffold, localesBlock),
    disable: (scaffold) => removeBlock(scaffold, localesBlock)
  },
  // The part of the Helm chart of each module: its templates, and its values
  ...chartModules.map(
    (module): ModuleIntegration => ({
      modules: [module, 'kubernetes'],
      enable: (scaffold, name) => syncChart(scaffold, name, true),
      disable: (scaffold, name) => syncChart(scaffold, name, false)
    })
  )
];

/**
 * Sets the config values of every disabled module, which a project without any module starts with.
 *
 * @param {ProjectFiles} files - The project files.
 * @param {string} [configFile='appweaver.json'] - The config file of the project.
 */
export function initializeModules(
  files: ProjectFiles,
  configFile: string = defaultConfigFile
): void {
  updateValues(
    files,
    configFile,
    Object.values(modules).flatMap((module) => module.disabledConfig),
    []
  );
}

/**
 * Adds modules to a project: their packages, config values and files, and what they add to the other
 * enabled modules. The modules are added in the order they are applied, and the files that already exist are
 * skipped. The changes are staged in the project files, until they are committed.
 *
 * @param {ProjectFiles} files - The project files.
 * @param {ProjectContext} context - The properties of the project.
 * @param {ModuleName[]} enabled - The modules the project has enabled.
 * @param {ModuleName[]} added - The modules to add, including the modules they require.
 * @param {EnableModulesOptions} [options={}] - The options of the change.
 * @return {ModuleChangeResult} The outcome of the change.
 */
export function enableModules(
  files: ProjectFiles,
  context: ProjectContext,
  enabled: ModuleName[],
  added: ModuleName[],
  options: EnableModulesOptions = {}
): ModuleChangeResult {
  const scaffold: ModuleScaffold = {
    files,
    context,
    enabled: new Set(enabled),
    removed: new Set(),
    force: !!options.force,
    warnings: []
  };
  const packages = files.read('package.json');

  for (const name of sortModules(added)) {
    if (scaffold.enabled.has(name)) {
      continue;
    }
    scaffold.enabled.add(name);

    const module = modules[name];
    updateModuleValues(files, context, module, true);
    updateDependencies(files, modulePackages(module, context), []);
    copyFiles(scaffold, name);

    for (const integration of integrations) {
      if (isIntegrationOf(integration, name, scaffold.enabled)) {
        if (integration.modules.length > 1) {
          copyFiles(scaffold, integration.modules.join('+'));
        }
        integration.enable?.(scaffold, name);
      }
    }
  }

  return {
    packagesChanged: files.read('package.json') !== packages,
    warnings: scaffold.warnings
  };
}

/**
 * Removes modules from a project: their packages, config values and files, with what they added to the
 * other enabled modules, in the reverse order they are applied. The changes are staged in the project files, until
 * they are committed.
 *
 * @param {ProjectFiles} files - The project files.
 * @param {ProjectContext} context - The properties of the project.
 * @param {ModuleName[]} enabled - The modules the project has enabled.
 * @param {ModuleName[]} removed - The modules to remove, without any module the remaining ones require.
 * @return {ModuleChangeResult} The outcome of the change.
 */
export function disableModules(
  files: ProjectFiles,
  context: ProjectContext,
  enabled: ModuleName[],
  removed: ModuleName[]
): ModuleChangeResult {
  const scaffold: ModuleScaffold = {
    files,
    context,
    enabled: new Set(enabled),
    removed: new Set(removed),
    force: false,
    warnings: []
  };
  const packages = files.read('package.json');

  for (const name of sortModules(removed).reverse()) {
    if (!scaffold.enabled.has(name)) {
      continue;
    }

    for (const integration of [...integrations].reverse()) {
      if (isIntegrationOf(integration, name, scaffold.enabled)) {
        integration.disable?.(scaffold, name);
        if (integration.modules.length > 1) {
          removeFiles(scaffold, integration.modules.join('+'));
        }
      }
    }

    const module = modules[name];
    updateModuleValues(files, context, module, false);
    updateDependencies(files, [], modulePackages(module, context));
    removeFiles(scaffold, name);
    for (const dir of module.projectDirs ?? []) {
      reportDeletedFiles(scaffold, name, dir);
    }
    for (const dir of module.directories ?? []) {
      files.remove(dir);
    }

    scaffold.enabled.delete(name);
  }

  return {
    packagesChanged: files.read('package.json') !== packages,
    warnings: scaffold.warnings
  };
}

function isIntegrationOf(
  integration: ModuleIntegration,
  name: ModuleName,
  enabled: Set<ModuleName>
): boolean {
  return (
    integration.modules.includes(name) &&
    integration.modules.every((module) => enabled.has(module))
  );
}

/** The platform the project is released on. */
function releasePlatform(scaffold: ModuleScaffold): ReleasePlatform {
  return scaffold.context.releasePlatform ?? defaultReleasePlatform;
}

/** Lists the files of a module or integration directory, for the project's runtime, database and release platform. */
function collectModuleFiles(
  unit: string,
  context: ProjectContext
): TemplateFile[] {
  return collectTemplateFiles(
    path.join(templatesDir, 'modules', unit),
    context.runtime
  ).filter(
    (file) =>
      (!(file.path in databaseFiles) ||
        databaseFiles[file.path] === context.database) &&
      (!(file.path in releasePipelineFiles) ||
        releasePipelineFiles[file.path] ===
          (context.releasePlatform ?? defaultReleasePlatform))
  );
}

/** The module files of a single database. */
const databaseFiles: Record<string, string> = {
  'database/mariadb-init.sh': 'mysql',
  'data/.gitkeep': 'sqlite'
};

/**
 * Copies the files of a module or integration directory into the project, skipping the existing ones unless forced.
 * Without the translation files, the English texts are written into the templates.
 */
function copyFiles(scaffold: ModuleScaffold, unit: string): void {
  const { files, context } = scaffold;
  const variables = templateVariables(context);
  const baseFiles = collectBaseFiles(context.runtime);

  for (const file of collectModuleFiles(unit, context)) {
    // Compared as text, written as the buffer of a file without variables
    let text = readTemplateText(file, variables);
    let content = file.render ? text : readTemplateSource(file.source);
    if (file.path.endsWith('.hbs') && !scaffold.enabled.has('locales')) {
      content = text = inlineTemplate(
        file.path,
        text,
        loadSourceTranslations()
      );
    }

    const existing = files.read(file.path);
    if (existing === text) {
      continue;
    }
    // A module file replacing a file of the base project, i.e. the end-to-end test of the server
    const replaced =
      existing !== undefined && existing === readBaseFile(baseFiles, file.path);
    if (existing !== undefined && !replaced && !scaffold.force) {
      scaffold.warnings.push(`Skipped the existing file ${file.path}`);
      continue;
    }
    files.write(file.path, content);
  }
}

/**
 * The directories of the code written in the project, and the files a project shares with a module (its own git
 * attributes, the other jobs of its pipeline), whose scaffolded files are kept once changed.
 */
const keptWhenChanged = [
  'src',
  'database/seeders',
  '.gitattributes',
  '.gitlab-ci.yml'
];

/**
 * Deletes the files of a module or integration directory from the project, restoring the files of the base project
 * they replaced. The source files, seeders, shared files and replaced base files changed in the project are kept,
 * unless the directory of a module removed with it deletes them.
 */
function removeFiles(scaffold: ModuleScaffold, unit: string): void {
  const { files, context } = scaffold;
  const variables = templateVariables(context);
  const baseFiles = collectBaseFiles(context.runtime);
  const owned = (modules as Record<string, ModuleDefinition>)[unit]
    ?.directories;
  for (const file of collectModuleFiles(unit, context)) {
    // Deleted whatever its contents with the directories of the module
    if (owned?.some((dir) => isInside(file.path, dir))) {
      continue;
    }

    const existing = files.read(file.path);
    const changed =
      existing !== undefined && existing !== readTemplateText(file, variables);
    const base = readBaseFile(baseFiles, file.path);
    if (
      changed &&
      (base !== undefined ||
        keptWhenChanged.some((dir) => isInside(file.path, dir)))
    ) {
      if (!isDeletedWithDirectory(scaffold, file.path)) {
        scaffold.warnings.push(`Kept the changed file ${file.path}`);
      }
      continue;
    }

    if (base === undefined) {
      files.remove(file.path);
    } else {
      files.write(file.path, base);
    }
  }
}

/** Whether the file lies in a directory of a module being removed, deleted whatever its contents. */
function isDeletedWithDirectory(
  scaffold: ModuleScaffold,
  file: string
): boolean {
  return [...scaffold.removed].some((name) =>
    modules[name].directories?.some((dir) => isInside(file, dir))
  );
}

/** Reports the files written in the project that deleting a directory of a removed module takes with it. */
function reportDeletedFiles(
  scaffold: ModuleScaffold,
  name: ModuleName,
  dir: string
): void {
  const { files, context } = scaffold;
  const variables = templateVariables(context);
  const scaffolded = collectModuleFiles(name, context);
  const written = files.list(dir).filter((file) => {
    const template = scaffolded.find((module) => module.path === file);
    return (
      !template || files.read(file) !== readTemplateText(template, variables)
    );
  });
  if (written.length > 0) {
    scaffold.warnings.push(
      `Deleted the files written in ${dir}: ${written.join(', ')}`
    );
  }
}

function isInside(file: string, dir: string): boolean {
  return file === dir || file.startsWith(`${dir}/`);
}

/** The variables of the module templates. */
function templateVariables(context: ProjectContext): Record<string, string> {
  return {
    LOWER_NAME: context.name,
    ...releaseVariables(context.releasePlatform ?? defaultReleasePlatform)
  };
}

/** The files of the base project template, by their path, collected once per runtime. */
function collectBaseFiles(runtime: Runtime): ReadonlyMap<string, TemplateFile> {
  let files = baseFilesByRuntime.get(runtime);
  if (!files) {
    files = new Map(
      collectTemplateFiles(path.join(templatesDir, 'base'), runtime).map(
        (file) => [file.path, file]
      )
    );
    baseFilesByRuntime.set(runtime, files);
  }
  return files;
}

const baseFilesByRuntime = new Map<Runtime, Map<string, TemplateFile>>();

/**
 * Reads a file of the base project template, or returns `undefined` when it has none at the path. Its variables stay
 * unreplaced, since `createProject` fills them in from options the project context lacks (`NAME`, `DESCRIPTION`, ...),
 * so a base file a module replaces must hold none of them, otherwise it never matches the project file and counts as
 * changed.
 */
function readBaseFile(
  baseFiles: ReadonlyMap<string, TemplateFile>,
  file: string
): string | undefined {
  const template = baseFiles.get(file);
  return template && readTemplateText(template, {});
}

/** The start.sh container roles applying the migrations and seeding the database. */
function getDatabaseRoles(runtime: Runtime): string {
  const weaver = runtime === 'bun' ? 'bun weaver' : 'npx weaver';
  return (
    `elif [ "$role" = "migrations" ]; then\n  echo "Executing migrations..."\n  ${weaver} migrate\n\n` +
    `elif [ "$role" = "seed" ]; then\n  echo "Seeding database..."\n  ${weaver} seed\n\n`
  );
}

/** The template files a project is scaffolded with, of the enabled modules. */
function collectScaffoldedTemplates(scaffold: ModuleScaffold): TemplateFile[] {
  return [
    'templates',
    ...integrations
      .filter(({ modules }) =>
        modules.every((module) => scaffold.enabled.has(module))
      )
      .map(({ modules }) => modules.join('+'))
  ]
    .flatMap((unit) => collectModuleFiles(unit, scaffold.context))
    .filter((file) => file.path.endsWith('.hbs'));
}

/**
 * Writes the placeholder of the empty templates directory back when the files of the removed integration are the last
 * ones left in it.
 */
function restoreTemplatesPlaceholder(
  scaffold: ModuleScaffold,
  unit: string
): void {
  const owned = collectModuleFiles(unit, scaffold.context).map(
    (file) => file.path
  );
  if (scaffold.files.list('templates').every((file) => owned.includes(file))) {
    copyFiles(scaffold, 'templates');
  }
}

/** Adds the English texts of a section of the source translations, i.e. `emails`, to the project's translation file. */
function addSourceTranslations(
  scaffold: ModuleScaffold,
  section: string
): void {
  const translations = scaffold.files.readJson(translationFile) ?? {};
  addTranslations(
    translations,
    { [section]: readSourceTranslations()[section] },
    scaffold.force
  );
  scaffold.files.writeJson(translationFile, translations);
}

/** Deletes the unchanged English texts of a section of the source translations from the project's translation file. */
function removeSourceTranslations(
  scaffold: ModuleScaffold,
  section: string
): void {
  const translations = scaffold.files.readJson(translationFile);
  if (!translations) {
    return;
  }
  removeTranslations(translations, {
    [section]: readSourceTranslations()[section]
  });
  scaffold.files.writeJson(translationFile, translations);
}

/** The English translations of the scaffolded templates, which the mailer and the SMS add to the translation file. */
function readSourceTranslations(): Record<string, any> {
  return JSON.parse(
    readTemplateSource(
      path.join(templatesDir, 'translations', 'en.json')
    ).toString('utf8')
  );
}

/** The flattened English translations of the scaffolded templates, read once, never changed by the callers. */
function loadSourceTranslations(): Readonly<Record<string, string>> {
  sourceTranslations ??= flattenTranslations(readSourceTranslations());
  return sourceTranslations;
}

let sourceTranslations: Record<string, string> | undefined;

/** Adds the translations missing from the target, overwriting the existing ones when forced. */
function addTranslations(
  target: Record<string, any>,
  source: Record<string, any>,
  force: boolean
): void {
  for (const [key, value] of Object.entries(source)) {
    if (isObject(value) && isObject(target[key])) {
      addTranslations(target[key], value, force);
    } else if (force || !(key in target)) {
      target[key] = value;
    }
  }
}

/** Deletes the translations still equal to the source, and the objects they leave empty. */
function removeTranslations(
  target: Record<string, any>,
  source: Record<string, any>
): void {
  for (const [key, value] of Object.entries(source)) {
    if (isObject(value) && isObject(target[key])) {
      removeTranslations(target[key], value);
      if (Object.keys(target[key]).length === 0) {
        delete target[key];
      }
    } else if (target[key] === value) {
      delete target[key];
    }
  }
}

function isObject(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function inlineTemplate(
  file: string,
  content: string,
  translations: Record<string, string>
): string {
  return inlineTranslations(content, translations, file.endsWith('.html.hbs'));
}

function editFile(
  scaffold: ModuleScaffold,
  file: string,
  edit: (content: string) => string
): void {
  const content = scaffold.files.read(file);
  if (content === undefined) {
    scaffold.warnings.push(`Unable to update the missing file ${file}`);
    return;
  }
  scaffold.files.write(file, edit(content));
}

/**
 * Inserts a text into a file before the anchor, or at its end without one, unless the file has it already. A missing
 * file is skipped, i.e. the ignored .env file of a cloned project.
 */
function addText(
  scaffold: ModuleScaffold,
  file: string,
  text: string,
  before?: string
): void {
  const content = scaffold.files.read(file);
  if (!text || content === undefined || content.includes(text)) {
    return;
  }

  const anchor =
    before === undefined ? content.length : content.indexOf(before);
  if (anchor < 0) {
    scaffold.warnings.push(`Unable to update the changed file ${file}`);
    return;
  }
  scaffold.files.write(
    file,
    content.slice(0, anchor) + text + content.slice(anchor)
  );
}

function removeText(
  scaffold: ModuleScaffold,
  file: string,
  text: string
): void {
  const content = scaffold.files.read(file);
  if (text && content?.includes(text)) {
    scaffold.files.write(
      file,
      content.replace(text, () => '')
    );
  }
}

/**
 * Brings the values of the Helm chart to the modules enabled once a module is added or removed, the others already
 * being there. The chart removed with its module is deleted as a whole.
 */
function syncChart(
  scaffold: ModuleScaffold,
  name: ModuleName,
  added: boolean
): void {
  if (!added && name === 'kubernetes') {
    return;
  }
  const others = new Set(scaffold.enabled);
  others.delete(name);
  const [before, after] = added
    ? [others, scaffold.enabled]
    : [scaffold.enabled, others];
  editFile(scaffold, chartValuesFile, (content) =>
    syncChartValues(
      content,
      chartState(before, scaffold.context),
      chartState(after, scaffold.context)
    )
  );
}

function addBlock(scaffold: ModuleScaffold, block: DockerfileBlock): void {
  const content = scaffold.files.read('Dockerfile');
  const updated =
    content === undefined ? undefined : addDockerfileBlock(content, block);
  if (updated === undefined) {
    scaffold.warnings.push(
      `Unable to add the "${block.comment}" instructions to the Dockerfile`
    );
    return;
  }
  scaffold.files.write('Dockerfile', updated);
}

function removeBlock(scaffold: ModuleScaffold, block: DockerfileBlock): void {
  const content = scaffold.files.read('Dockerfile');
  if (content !== undefined) {
    scaffold.files.write(
      'Dockerfile',
      removeDockerfileBlock(content, block.comment)
    );
  }
}

/** The packages a module installs in a project. */
function modulePackages(
  module: ModuleDefinition,
  context: ProjectContext
): string[] {
  return [...module.packages, ...(module.projectPackages?.(context) ?? [])];
}

/** Sets the config values and the values of the other JSON files of a module's new state. */
function updateModuleValues(
  files: ProjectFiles,
  context: ProjectContext,
  module: ModuleDefinition,
  enabled: boolean
): void {
  const config = module.enabledConfig(context);
  updateValues(
    files,
    context.configFile ?? defaultConfigFile,
    enabled ? config : module.disabledConfig,
    enabled ? module.disabledConfig : config
  );
  for (const entries of module.jsonFiles?.(context) ?? []) {
    updateValues(
      files,
      entries.file,
      enabled ? entries.enabled : entries.disabled,
      enabled ? entries.disabled : entries.enabled
    );
  }
}

/**
 * Sets the values of a JSON file, or of a YAML config file, for a module's new state, and deletes the ones of its previous state that were not
 * changed in the project.
 */
function updateValues(
  files: ProjectFiles,
  file: string,
  set: ConfigEntry[],
  unset: ConfigEntry[]
): void {
  if (isYamlFile(file)) {
    files.write(file, updateYamlValues(files.read(file) ?? '', set, unset));
    return;
  }

  const config = files.readJson(file);
  if (!config) {
    return;
  }

  for (const [key, value] of set) {
    setValue(config, key, value);
  }
  const setKeys = set.map(([key]) => key);
  for (const [key, value] of unset) {
    if (!setKeys.includes(key) && getValue(config, key) === value) {
      deleteValue(config, key);
    }
  }

  if (file === 'package.json') {
    // Kept sorted like in the template, whichever module added a package
    if (config.allowScripts) {
      config.allowScripts = Object.fromEntries(
        Object.entries(config.allowScripts).sort(([a], [b]) =>
          a.localeCompare(b)
        )
      );
    }
    // Absent from the template, so dropped with the last override of a module
    if (config.overrides && Object.keys(config.overrides).length === 0) {
      delete config.overrides;
    }
  }

  files.writeJson(file, config);
}

/** Adds and removes dependencies of package.json, at their scaffold versions, keeping them sorted. */
function updateDependencies(
  files: ProjectFiles,
  added: string[],
  removed: string[]
): void {
  if (added.length === 0 && removed.length === 0) {
    return;
  }

  const pkg = files.readJson('package.json');
  if (!pkg) {
    return;
  }

  const dependencies: Record<string, string> = { ...pkg.dependencies };
  for (const name of added) {
    dependencies[name] ??= packageVersion(name);
  }
  for (const name of removed) {
    delete dependencies[name];
  }

  pkg.dependencies = Object.fromEntries(
    Object.entries(dependencies).sort(([a], [b]) => a.localeCompare(b))
  );
  files.writeJson('package.json', pkg);
}

function getValue(target: Record<string, any>, key: string): unknown {
  return key.split('.').reduce<any>((value, part) => value?.[part], target);
}

function setValue(
  target: Record<string, any>,
  key: string,
  value: unknown
): void {
  const parts = key.split('.');
  let current = target;
  for (const part of parts.slice(0, -1)) {
    if (typeof current[part] !== 'object' || current[part] === null) {
      current[part] = {};
    }
    current = current[part];
  }
  current[parts.at(-1)!] = value;
}

/** Deletes a value, and the objects it leaves empty below the top level. */
function deleteValue(target: Record<string, any>, key: string): void {
  const parts = key.split('.');
  const parents = [target];
  for (const part of parts.slice(0, -1)) {
    const next = parents.at(-1)![part];
    if (typeof next !== 'object' || next === null) {
      return;
    }
    parents.push(next);
  }

  delete parents.at(-1)![parts.at(-1)!];
  for (let i = parents.length - 1; i > 1; i--) {
    if (Object.keys(parents[i]).length === 0) {
      delete parents[i - 1][parts[i - 1]];
    }
  }
}
