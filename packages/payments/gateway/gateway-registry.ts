import {
  appConfig,
  camelToSnakeCase,
  ConfigurationError,
  createLogger,
  Environment,
  ErrorCode,
  PaymentError
} from '@appweaver/common';
import { define, inject, isDefined } from '@appweaver/core';
import { context } from '@appweaver/core/internal';
import { paymentsConfig } from '../config';
import { GatewayConfig } from '../types';
import { PaymentGateway, PaymentGatewayClass } from './payment-gateway';

const logger = createLogger('payments');

// Matched by name, like the other contracts, since a module may load its own copy of the class
const PAYMENT_GATEWAY_CONTRACT = 'PaymentGateway';

/** The name of the built-in gateway of development and tests. */
export const FAKE_GATEWAY = 'fake';

/** The packages of the known drivers, named when one is not installed. */
const DRIVER_PACKAGES: Record<string, string> = {
  stripe: '@appweaver/stripe'
};

const PAYMENT_GATEWAYS = Symbol.for('appweaver.PaymentGateways');
const PAYMENT_GATEWAY_RESOLVER = Symbol.for('appweaver.PaymentGatewayResolver');
const globals = globalThis as {
  [PAYMENT_GATEWAYS]?: Map<string, PaymentGatewayClass>;
  [PAYMENT_GATEWAY_RESOLVER]?: PaymentGatewayResolver;
};
const registered = (globals[PAYMENT_GATEWAYS] ??= new Map<
  string,
  PaymentGatewayClass
>());

/** What a gateway is selected by: its name, otherwise the country and the currency of the payment. */
export type GatewaySelection = {
  /** The name of the gateway, used as it is */
  gateway?: string;
  /** The country of the customer, an ISO 3166-1 alpha-2 code */
  country?: string;
  /** The currency of the payment, an ISO 4217 code */
  currency?: string;
  /** The ID of the user paying */
  userId?: string;
};

/** Selects the gateway of a payment, `undefined` leaving it to the countries and currencies of the config. */
export type PaymentGatewayResolver = (
  selection: GatewaySelection
) => string | undefined;

/**
 * Registers a driver class under a name without a module providing it, i.e. a stub in a test. It takes precedence
 * over the driver of a module with the same name.
 *
 * @param {string} name - The name of the driver.
 * @param {PaymentGatewayClass | undefined} driver - The driver class, or `undefined` to remove it.
 */
export function registerPaymentGateway(
  name: string,
  driver: PaymentGatewayClass | undefined
): void {
  if (driver) {
    registered.set(name, driver);
  } else {
    registered.delete(name);
  }
}

/**
 * Sets the function selecting the gateway of a payment naming none, i.e. by the legal entity of the country of the
 * customer. A name it returns must be a configured gateway.
 *
 * @example
 * setPaymentGatewayResolver(({ country }) => (country === 'US' ? 'stripeUs' : undefined));
 *
 * @param {PaymentGatewayResolver | undefined} resolver - The function, or `undefined` to remove it.
 */
export function setPaymentGatewayResolver(
  resolver: PaymentGatewayResolver | undefined
): void {
  globals[PAYMENT_GATEWAY_RESOLVER] = resolver;
}

/** Resolves the gateways of the `payments.gateways` config, and creates the driver of each one once. */
export class GatewayRegistry {
  /** @internal */
  private readonly _gateways = new Map<string, Promise<PaymentGateway>>();

  /**
   * Returns the names of the gateways: the configured ones, and the built-in `fake` gateway outside of production.
   *
   * @return {string[]} The names.
   */
  public names(): string[] {
    const names = Object.keys(paymentsConfig.GATEWAYS);
    return fakeAllowed() && !names.includes(FAKE_GATEWAY)
      ? [...names, FAKE_GATEWAY]
      : names;
  }

  /**
   * Returns the gateway of a call naming none: `payments.defaultGateway`, otherwise the only configured gateway,
   * otherwise the `fake` one.
   *
   * @return {string} The name of the gateway.
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` when several gateways are configured without a default, or
   * none in production.
   */
  public defaultName(): string {
    if (paymentsConfig.DEFAULT_GATEWAY) {
      return paymentsConfig.DEFAULT_GATEWAY;
    }
    const names = Object.keys(paymentsConfig.GATEWAYS);
    if (names.length === 1) {
      return names[0];
    }
    if (names.length === 0 && fakeAllowed()) {
      return FAKE_GATEWAY;
    }
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      names.length
        ? `Several payment gateways are configured (${names.join(', ')}), set the default one in payments.defaultGateway (PAYMENTS_DEFAULT_GATEWAY)`
        : 'No payment gateway is configured: add one to payments.gateways, i.e. PAYMENTS_GATEWAYS_STRIPE_SECRET_KEY'
    );
  }

  /**
   * Selects the gateway of a payment: the one it names, the one of the resolver, the first gateway taking its
   * country, then its currency, otherwise the default one.
   *
   * @param {GatewaySelection} [selection={}] - The name of the gateway, or the country and currency of the payment.
   * @return {string} The name of the gateway.
   * @throws {PaymentError} `PAYMENT_GATEWAY_UNKNOWN` for a gateway that is not configured.
   */
  public select(selection: GatewaySelection = {}): string {
    const name =
      selection.gateway ??
      globals[PAYMENT_GATEWAY_RESOLVER]?.(selection) ??
      this.match('countries', selection.country) ??
      this.match('currencies', selection.currency) ??
      this.defaultName();
    this.config(name);
    return name;
  }

  /**
   * Returns the config of a gateway, completed with the defaults of the `payments` config.
   *
   * @param {string} name - The name of the gateway.
   * @return {GatewayConfig} The config.
   * @throws {PaymentError} `PAYMENT_GATEWAY_UNKNOWN` for a gateway that is not configured.
   */
  public config(name: string): GatewayConfig {
    const config =
      paymentsConfig.GATEWAYS[name] ??
      (name === FAKE_GATEWAY && fakeAllowed() ? {} : undefined);
    if (!config) {
      throw new PaymentError(
        ErrorCode.PaymentGatewayUnknown,
        `No payment gateway '${name}' configured, the gateways are: ${this.names().join(', ') || 'none'}`,
        { gateway: name }
      );
    }
    return {
      name,
      driver: config.driver ?? name,
      secretKey: config.secretKey,
      publicKey: config.publicKey,
      webhookSecret: config.webhookSecret,
      apiVersion: config.apiVersion,
      apiUrl: config.apiUrl,
      countries: (config.countries ?? []).map((code) => code.toUpperCase()),
      currencies: (config.currencies ?? []).map((code) => code.toUpperCase()),
      timeout: config.timeout ?? paymentsConfig.TIMEOUT,
      maxRetries: config.maxRetries ?? paymentsConfig.MAX_RETRIES
    };
  }

  /**
   * Returns the driver of a gateway, created on its first call.
   *
   * @param {string} name - The name of the gateway.
   * @return {Promise<PaymentGateway>} The driver.
   * @throws {PaymentError} `PAYMENT_GATEWAY_UNKNOWN` for a gateway that is not configured.
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` when no enabled module provides its driver.
   */
  public gateway(name: string): Promise<PaymentGateway> {
    let gateway = this._gateways.get(name);
    if (!gateway) {
      gateway = this.createGateway(name);
      this._gateways.set(name, gateway);
      gateway.catch(() => this._gateways.delete(name));
    }
    return gateway;
  }

  /**
   * Checks that the default gateway and the gateways of the health check are configured.
   *
   * @return {string[]} The errors, empty when the config is valid.
   */
  public validate(): string[] {
    const errors: string[] = [];
    const check = (read: () => string) => {
      try {
        this.config(read());
      } catch (error) {
        errors.push((error as Error).message);
      }
    };
    check(() => this.defaultName());
    for (const name of paymentsConfig.HEALTH_CHECK_GATEWAYS) {
      check(() => name);
    }
    return errors;
  }

  /** @internal */
  private match(
    key: 'countries' | 'currencies',
    value: string | undefined
  ): string | undefined {
    if (!value) {
      return undefined;
    }
    const code = value.toUpperCase();
    return Object.keys(paymentsConfig.GATEWAYS).find((name) =>
      this.config(name)[key].includes(code)
    );
  }

  /** @internal */
  private async createGateway(name: string): Promise<PaymentGateway> {
    const config = this.config(name);
    const Driver = await findDriver(config.driver);
    if (!Driver) {
      const pkg = DRIVER_PACKAGES[config.driver];
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `No enabled module provides the payment driver '${config.driver}' of the gateway '${name}'${
          pkg ? `, install ${pkg}` : ''
        }`
      );
    }
    logger.debug(
      { gateway: name, driver: config.driver },
      'Payment gateway connected'
    );
    return new Driver(config);
  }
}

/**
 * Returns the registry of the gateways, the one instance the services of the module share.
 *
 * @return {GatewayRegistry} The registry.
 */
export function gatewayRegistry(): GatewayRegistry {
  if (!isDefined(GatewayRegistry)) {
    define(GatewayRegistry);
  }
  return inject(GatewayRegistry);
}

/**
 * Names the config key and the variable of a property of a gateway, for the message of a missing one.
 *
 * @param {string} gateway - The name of the gateway.
 * @param {string} property - The property in camelCase, i.e. `secretKey`.
 * @return {string} The key and the variable, i.e. `payments.gateways.stripe.secretKey (PAYMENTS_GATEWAYS_STRIPE_SECRET_KEY)`.
 */
export function gatewayConfigKey(gateway: string, property: string): string {
  const variable = `PAYMENTS_GATEWAYS_${camelToSnakeCase(gateway)}_${camelToSnakeCase(property)}`;
  return `payments.gateways.${gateway}.${property} (${variable.replace(/-/g, '_').toUpperCase()})`;
}

/** The fake gateway moves no money, so it is never used in production. */
function fakeAllowed(): boolean {
  return (appConfig.ENV as Environment) !== Environment.Production;
}

/** Finds the class of a driver: a registered one, else the provider of an enabled module. */
async function findDriver(
  name: string
): Promise<PaymentGatewayClass | undefined> {
  const driver = registered.get(name);
  if (driver) {
    return driver;
  }
  const provider = context.modules.enabled
    .flatMap((module) => module.providers ?? [])
    .find(
      (entry) =>
        entry.contract.name === PAYMENT_GATEWAY_CONTRACT && entry.name === name
    );
  if (provider) {
    return driverClass(await provider.load());
  }
  // The fake gateway is built in, also without the module discovered, i.e. in a unit test
  if (name === FAKE_GATEWAY) {
    return driverClass(await import('./fake-gateway'));
  }
  return undefined;
}

/** The driver class a module exports, the first export with a `verifyWebhook` method. */
function driverClass(exports: unknown): PaymentGatewayClass | undefined {
  return Object.values(exports as Record<string, unknown>).find(
    (value): value is PaymentGatewayClass =>
      typeof value === 'function' &&
      typeof (value as { prototype?: { verifyWebhook?: unknown } }).prototype
        ?.verifyWebhook === 'function'
  );
}
