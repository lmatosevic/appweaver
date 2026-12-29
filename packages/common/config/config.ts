import { Type } from 'typebox';
import { loadConfigFromEnv, loadConfigFromFiles } from './config-loader';
import { ConfigHelper, createConfigHelper } from './config-helper';
import { readConfig, readConfigText, setRawConfig } from './define-config';

/**
 * The environment the process was started with, before the `.env` files were loaded into `process.env`: a child
 * process tells a variable of the shell (`NODE_ENV=prod weaver test`) from one of a `.env` file.
 */
const shellEnv: Readonly<NodeJS.ProcessEnv> = Object.freeze({ ...process.env });

// Every value is read without a schema, so each one is kept raw under its
// prefixed key, and parsed by the section declaring it on its first access
const { config: envConfig, files: envFiles } = loadConfigFromEnv(
  Type.Object({})
);
const { config: jsonConfig, files: jsonFiles } = loadConfigFromFiles(
  Type.Object({})
);

setRawConfig(jsonConfig, envConfig);

/** The files the config was loaded from. */
const configFiles = envFiles.concat(jsonFiles);

/**
 * The typed accessors of any config key by its flattened name (`config.int('SERVER_PORT')`), including the keys no
 * section declares. The sections of `defineConfig` give the typed values of the declared keys.
 */
const config: ConfigHelper = Object.freeze(
  createConfigHelper(readConfig, readConfigText)
);

export { config, configFiles, shellEnv };
