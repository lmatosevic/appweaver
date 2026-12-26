import {
  appConfig,
  ConfigurationError,
  createLogger,
  Environment,
  ErrorCode,
  Mailer,
  MessageChannel,
  MessageChannelClass,
  MessagingError,
  SmsSender
} from '@appweaver/common';
import { define, inject, isDefined } from '@appweaver/core';
import { context } from '@appweaver/core/internal';
import {
  CHANNEL_NAME_MAX_LENGTH,
  messagingConfig,
  messagingSentHistoryConfig,
  messagingWebhooksConfig
} from '../config';
import { MessagingChannel } from '../types';

const logger = createLogger('messaging');

// Matched by name, like the other contracts, since a module may load its own copy of the class
const MESSAGE_CHANNEL_CONTRACT = 'MessageChannel';

/** The name of the built-in channel of development and tests, and of its driver. */
export const MEMORY_CHANNEL = 'memory';

/** The name of the built-in channel sending through the mailer, and of its driver. */
export const EMAIL_CHANNEL = 'email';

/** The name of the built-in channel sending through the SMS sender, and of its driver. */
export const SMS_CHANNEL = 'sms';

/** The built-in drivers, and whether each has a channel of its name without being configured. */
const BUILT_IN: Record<
  string,
  { available: () => boolean; load: () => Promise<unknown> }
> = {
  [MEMORY_CHANNEL]: {
    // The memory channel holds what a test gives it, so it is never used in production
    available: () => (appConfig.ENV as Environment) !== Environment.Production,
    load: () => import('./memory-channel')
  },
  [EMAIL_CHANNEL]: {
    available: () => isDefined(Mailer),
    load: () => import('./email-channel')
  },
  [SMS_CHANNEL]: {
    available: () => isDefined(SmsSender),
    load: () => import('./sms-channel')
  }
};

/** The value of a name in a record, none for a name only its prototype has, i.e. `constructor`. */
function own<T>(record: Record<string, T>, name: string): T | undefined {
  return Object.hasOwn(record, name) ? record[name] : undefined;
}

/** The packages of the known drivers, named when one is not installed. */
const DRIVER_PACKAGES: Record<string, string> = {
  imap: '@appweaver/imap',
  slack: '@appweaver/slack',
  twilio: '@appweaver/twilio'
};

/** Gives the access token of a channel, i.e. a refreshed OAuth2 token, called before every connection. */
export type MessageChannelTokenProvider = (
  channel: string
) => string | Promise<string>;

const MESSAGE_CHANNELS = Symbol.for('appweaver.MessageChannels');
const MESSAGE_CHANNEL_TOKENS = Symbol.for('appweaver.MessageChannelTokens');
const globals = globalThis as {
  [MESSAGE_CHANNELS]?: Map<string, MessageChannelClass>;
  [MESSAGE_CHANNEL_TOKENS]?: Map<string, MessageChannelTokenProvider>;
};
const registered = (globals[MESSAGE_CHANNELS] ??= new Map<
  string,
  MessageChannelClass
>());
const tokenProviders = (globals[MESSAGE_CHANNEL_TOKENS] ??= new Map<
  string,
  MessageChannelTokenProvider
>());

/**
 * Registers a driver class under a name without a module providing it, i.e. a custom channel of an application or
 * a stub in a test. It takes precedence over the driver of a module with the same name.
 *
 * @example
 * registerMessageChannel('whatsapp', WhatsAppChannel);
 *
 * @param {string} name - The name of the driver.
 * @param {MessageChannelClass | undefined} driver - The driver class, or `undefined` to remove it.
 */
export function registerMessageChannel(
  name: string,
  driver: MessageChannelClass | undefined
): void {
  if (driver) {
    registered.set(name, driver);
  } else {
    registered.delete(name);
  }
}

/**
 * Sets the function giving the access token of a channel, for a token that expires: the driver calls it before it
 * connects, instead of reading the `token` of the channel.
 *
 * @example
 * setMessageChannelTokenProvider('inbox', () => oauth.accessToken('google'));
 *
 * @param {string} channel - The name of the channel.
 * @param {MessageChannelTokenProvider | undefined} provider - The function, or `undefined` to remove it.
 */
export function setMessageChannelTokenProvider(
  channel: string,
  provider: MessageChannelTokenProvider | undefined
): void {
  if (provider) {
    tokenProviders.set(channel, provider);
  } else {
    tokenProviders.delete(channel);
  }
}

/**
 * Returns the access token of a channel: the one of its token provider, otherwise its `token` config.
 *
 * @param {Object} channel - The name of the channel and its configured token.
 * @return {Promise<string | undefined>} The token, `undefined` for a channel signing in with a password.
 */
export async function messageChannelToken(channel: {
  name: string;
  token?: string;
}): Promise<string | undefined> {
  const provider = tokenProviders.get(channel.name);
  return provider ? provider(channel.name) : channel.token;
}

/** Resolves the channels of the `messaging.channels` config, and creates the driver of each one once. */
export class ChannelRegistry {
  /** @internal */
  private readonly _drivers = new Map<string, Promise<MessageChannel>>();

  /**
   * Returns the names of the channels: the configured ones, and the built-in ones that are not configured, `memory`
   * outside of production, `email` with a mailer and `sms` with an SMS sender.
   *
   * @return {string[]} The names.
   */
  public names(): string[] {
    const names = Object.keys(messagingConfig.CHANNELS);
    return [
      ...names,
      ...Object.keys(BUILT_IN).filter(
        (name) => !names.includes(name) && BUILT_IN[name].available()
      )
    ];
  }

  /**
   * Returns a channel, completed with the defaults of the `messaging` config.
   *
   * @param {string} name - The name of the channel.
   * @return {MessagingChannel} The channel.
   * @throws {MessagingError} `MESSAGING_CHANNEL_UNKNOWN` for a channel that is not configured.
   */
  public channel(name: string): MessagingChannel {
    const config =
      own(messagingConfig.CHANNELS, name) ??
      (own(BUILT_IN, name)?.available() ? {} : undefined);
    if (!config) {
      throw new MessagingError(
        ErrorCode.MessagingChannelUnknown,
        `No messaging channel '${name}' configured, the channels are: ${this.names().join(', ') || 'none'}`,
        { channel: name }
      );
    }
    const driver = config.driver ?? name;
    return {
      name,
      driver,
      timeout: config.timeout ?? messagingConfig.TIMEOUT,
      options: config.options ?? {},
      host: config.host,
      port: config.port,
      secure: config.secure,
      username: config.username,
      password: config.password,
      token: config.token,
      webhookSecret: config.webhookSecret,
      address: config.address,
      mailbox: config.mailbox,
      webhookUrl: webhookUrl(name),
      receive: config.receive ?? 'auto',
      // A memory mailbox holds only what this process gave it, i.e. a test before its first read
      startFrom:
        config.startFrom ?? (driver === MEMORY_CHANNEL ? 'beginning' : 'now'),
      afterReceive: config.afterReceive ?? 'none',
      storeSent: config.storeSent ?? false,
      sentHistoryRetention:
        config.sentHistoryRetention ?? messagingSentHistoryConfig.RETENTION,
      sentHistoryMaxMessages:
        config.sentHistoryMaxMessages ?? messagingSentHistoryConfig.MAX_MESSAGES
    };
  }

  /**
   * Returns the driver of a channel, created on its first call.
   *
   * @param {string} name - The name of the channel.
   * @return {Promise<MessageChannel>} The driver.
   * @throws {MessagingError} `MESSAGING_CHANNEL_UNKNOWN` for a channel that is not configured.
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` when no enabled module provides its driver.
   */
  public driver(name: string): Promise<MessageChannel> {
    let driver = this._drivers.get(name);
    if (!driver) {
      driver = this.createDriver(name);
      this._drivers.set(name, driver);
      driver.catch(() => this._drivers.delete(name));
    }
    return driver;
  }

  /**
   * Checks the channels of the config and of the health check: their names and the length of them, and what is done
   * after a message is received.
   *
   * @return {string[]} The errors, empty when the config is valid.
   */
  public validate(): string[] {
    const errors: string[] = [];
    for (const name of Object.keys(messagingConfig.CHANNELS)) {
      const { afterReceive, storeSent } = this.channel(name);
      // Stored with every message, in a column of that length
      if (name.length > CHANNEL_NAME_MAX_LENGTH) {
        errors.push(
          `The name of the messaging channel '${name}' is longer than ${CHANNEL_NAME_MAX_LENGTH} characters`
        );
      }
      if (!/^(none|seen|delete|move:.+)$/.test(afterReceive)) {
        errors.push(
          `The afterReceive '${afterReceive}' of the messaging channel '${name}' is none of: none, seen, delete, move:<mailbox>`
        );
      }
      if (storeSent && !messagingSentHistoryConfig.ENABLED) {
        errors.push(
          `The messaging channel '${name}' stores its sent messages (storeSent), which needs messaging.sentHistory.enabled (MESSAGING_SENT_HISTORY_ENABLED)`
        );
      }
    }
    for (const name of messagingConfig.HEALTH_CHECK_CHANNELS) {
      try {
        this.channel(name);
      } catch (error) {
        errors.push((error as Error).message);
      }
    }
    return errors;
  }

  /** Closes the connections of every created driver. */
  public async close(): Promise<void> {
    const drivers = [...this._drivers.values()];
    this._drivers.clear();
    for (const driver of drivers) {
      await driver
        .then((channel) => channel.close())
        .catch((error) =>
          logger.warn({ err: error }, 'Closing a messaging channel failed')
        );
    }
  }

  /** @internal */
  private async createDriver(name: string): Promise<MessageChannel> {
    const channel = this.channel(name);
    const Driver = await findDriver(channel.driver);
    if (!Driver) {
      const pkg = DRIVER_PACKAGES[channel.driver];
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `No enabled module provides the messaging driver '${channel.driver}' of the channel '${name}'${
          pkg ? `, install ${pkg}` : ''
        }`
      );
    }
    logger.debug(
      { channel: name, driver: channel.driver },
      'Messaging channel created'
    );
    return new Driver(channel);
  }
}

/**
 * Returns the registry of the channels, the one instance the services of the module share.
 *
 * @return {ChannelRegistry} The registry.
 */
export function channelRegistry(): ChannelRegistry {
  if (!isDefined(ChannelRegistry)) {
    define(ChannelRegistry);
  }
  return inject(ChannelRegistry);
}

/** The public URL of the webhook of a channel. */
function webhookUrl(name: string): string {
  const base = (
    messagingWebhooksConfig.PUBLIC_URL || appConfig.HOSTNAME
  ).replace(/\/+$/, '');
  return `${base}/messaging/webhooks/${encodeURIComponent(name)}`;
}

/** Finds the class of a driver: a registered one, else the provider of an enabled module. */
async function findDriver(
  name: string
): Promise<MessageChannelClass | undefined> {
  const driver = registered.get(name);
  if (driver) {
    return driver;
  }
  const provider = context.modules.enabled
    .flatMap((module) => module.providers ?? [])
    .find(
      (entry) =>
        entry.contract.name === MESSAGE_CHANNEL_CONTRACT && entry.name === name
    );
  if (provider) {
    return driverClass(await provider.load());
  }
  // Built in, also without the module discovered, i.e. in a unit test
  const builtIn = own(BUILT_IN, name);
  if (builtIn && (name !== MEMORY_CHANNEL || builtIn.available())) {
    return driverClass(await builtIn.load());
  }
  return undefined;
}

/** The driver class a module exports, the first export with the `handleWebhook` method of a channel. */
function driverClass(exports: unknown): MessageChannelClass | undefined {
  return Object.values(exports as Record<string, unknown>).find(
    (value): value is MessageChannelClass =>
      typeof value === 'function' &&
      typeof (value as { prototype?: { handleWebhook?: unknown } }).prototype
        ?.handleWebhook === 'function'
  );
}
