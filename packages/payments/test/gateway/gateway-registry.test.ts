import { configOverrides, defineModule } from '@appweaver/common';
import { context } from '@appweaver/core/internal';
import { resetContext } from '@appweaver/testing';
import { FakePaymentGateway } from '../../gateway/fake-gateway';
import {
  FAKE_GATEWAY,
  gatewayConfigKey,
  GatewayRegistry,
  gatewayRegistry,
  registerPaymentGateway,
  setPaymentGatewayResolver
} from '../../gateway/gateway-registry';
import { PaymentGateway } from '../../gateway/payment-gateway';
import { clearPaymentOverrides } from '../fixtures/payments-app';

class AcmeGateway extends FakePaymentGateway {}

describe('GatewayRegistry', () => {
  let registry: GatewayRegistry;

  beforeEach(() => {
    resetContext();
    registry = new GatewayRegistry();
  });

  afterEach(() => {
    clearPaymentOverrides();
    delete configOverrides.APP_ENV;
    setPaymentGatewayResolver(undefined);
    registerPaymentGateway('acme', undefined);
  });

  afterAll(() => {
    resetContext();
  });

  describe('names', () => {
    test('lists the configured gateways and the fake one outside of production', () => {
      expect(registry.names()).toEqual(['fake']);

      configOverrides.PAYMENTS_GATEWAYS = { stripe: {}, fake: {} };
      expect(registry.names()).toEqual(['stripe', 'fake']);

      configOverrides.PAYMENTS_GATEWAYS = { stripe: {} };
      expect(registry.names()).toEqual(['stripe', 'fake']);
      configOverrides.APP_ENV = 'prod';
      expect(registry.names()).toEqual(['stripe']);
    });
  });

  describe('defaultName', () => {
    test('returns the default, the only gateway, or the fake one', () => {
      expect(registry.defaultName()).toBe(FAKE_GATEWAY);

      configOverrides.PAYMENTS_GATEWAYS = { stripe: {} };
      expect(registry.defaultName()).toBe('stripe');

      configOverrides.PAYMENTS_GATEWAYS = { eu: {}, us: {} };
      configOverrides.PAYMENTS_DEFAULT_GATEWAY = 'us';
      expect(registry.defaultName()).toBe('us');
    });

    test('throws without a default among several gateways, or without one in production', () => {
      configOverrides.PAYMENTS_GATEWAYS = { eu: {}, us: {} };
      expect(() => registry.defaultName()).toThrow(
        expect.objectContaining({
          code: 'CONFIGURATION_INVALID',
          message: expect.stringContaining('eu, us')
        })
      );

      configOverrides.PAYMENTS_GATEWAYS = {};
      configOverrides.APP_ENV = 'prod';
      expect(() => registry.defaultName()).toThrow(
        expect.objectContaining({
          code: 'CONFIGURATION_INVALID',
          message: expect.stringContaining('No payment gateway is configured')
        })
      );
    });
  });

  describe('select', () => {
    beforeEach(() => {
      configOverrides.PAYMENTS_GATEWAYS = {
        eu: { driver: 'fake', countries: ['de', 'FR'], currencies: ['eur'] },
        us: { driver: 'fake', countries: ['US'], currencies: ['USD', 'CAD'] },
        rest: { driver: 'fake' }
      };
      configOverrides.PAYMENTS_DEFAULT_GATEWAY = 'rest';
    });

    test('selects by name, country, currency, then the default', () => {
      expect(registry.select({ gateway: 'us', country: 'DE' })).toBe('us');
      expect(registry.select({ country: 'fr', currency: 'USD' })).toBe('eu');
      expect(registry.select({ country: 'JP', currency: 'cad' })).toBe('us');
      expect(registry.select({ country: 'JP', currency: 'JPY' })).toBe('rest');
      expect(registry.select()).toBe('rest');
    });

    test('asks the resolver before the countries', () => {
      const resolver = jest.fn(({ userId }) =>
        userId === 'vip' ? 'us' : undefined
      );
      setPaymentGatewayResolver(resolver);

      expect(registry.select({ country: 'DE', userId: 'vip' })).toBe('us');
      expect(registry.select({ country: 'DE', userId: '1' })).toBe('eu');
      expect(registry.select({ gateway: 'rest', userId: 'vip' })).toBe('rest');
      expect(resolver).toHaveBeenCalledTimes(2);
    });

    test('refuses a gateway that is not configured', () => {
      setPaymentGatewayResolver(() => 'gone');

      expect(() => registry.select({ gateway: 'missing' })).toThrow(
        expect.objectContaining({
          code: 'PAYMENT_GATEWAY_UNKNOWN',
          message: expect.stringContaining('eu, us, rest, fake'),
          details: { gateway: 'missing' }
        })
      );
      expect(() => registry.select()).toThrow(
        expect.objectContaining({ details: { gateway: 'gone' } })
      );
    });
  });

  describe('config', () => {
    test('completes the config of a gateway with the defaults', () => {
      configOverrides.PAYMENTS_GATEWAYS = {
        stripeEu: {
          driver: 'stripe',
          secretKey: 'sk',
          publicKey: 'pk',
          webhookSecret: 'whsec',
          apiVersion: '2026-01-01',
          apiUrl: 'http://localhost:12111',
          countries: ['de'],
          currencies: ['eur'],
          timeout: 1000,
          maxRetries: 0
        },
        stripe: {}
      };
      configOverrides.PAYMENTS_TIMEOUT = 5000;
      configOverrides.PAYMENTS_MAX_RETRIES = 4;

      expect(registry.config('stripeEu')).toEqual({
        name: 'stripeEu',
        driver: 'stripe',
        secretKey: 'sk',
        publicKey: 'pk',
        webhookSecret: 'whsec',
        apiVersion: '2026-01-01',
        apiUrl: 'http://localhost:12111',
        countries: ['DE'],
        currencies: ['EUR'],
        timeout: 1000,
        maxRetries: 0
      });
      expect(registry.config('stripe')).toMatchObject({
        name: 'stripe',
        driver: 'stripe',
        countries: [],
        currencies: [],
        timeout: 5000,
        maxRetries: 4
      });
      expect(registry.config('fake')).toMatchObject({ driver: 'fake' });
    });

    test('knows no fake gateway in production', () => {
      configOverrides.APP_ENV = 'prod';

      expect(() => registry.config('fake')).toThrow(
        expect.objectContaining({
          code: 'PAYMENT_GATEWAY_UNKNOWN',
          message: expect.stringContaining('the gateways are: none')
        })
      );
    });
  });

  describe('gateway', () => {
    test('creates the built-in fake gateway once', async () => {
      const gateway = await registry.gateway('fake');

      expect(gateway).toBeInstanceOf(FakePaymentGateway);
      expect(gateway.config).toMatchObject({ name: 'fake', driver: 'fake' });
      await expect(registry.gateway('fake')).resolves.toBe(gateway);
    });

    test('creates a gateway of each name with the driver of a module', async () => {
      const load = jest.fn(async () => ({ helper: () => 1, AcmeGateway }));
      context.modules.enabled.push(
        defineModule({
          name: 'acme-payments',
          providers: [{ contract: PaymentGateway, name: 'acme', load }]
        })
      );
      configOverrides.PAYMENTS_GATEWAYS = {
        acme: {},
        acmeUs: { driver: 'acme' }
      };

      const first = await registry.gateway('acme');
      const second = await registry.gateway('acmeUs');

      expect(first).toBeInstanceOf(AcmeGateway);
      expect(second).toBeInstanceOf(AcmeGateway);
      expect(second).not.toBe(first);
      expect(second.config.name).toBe('acmeUs');
    });

    test('prefers a registered driver', async () => {
      registerPaymentGateway('acme', AcmeGateway);
      configOverrides.PAYMENTS_GATEWAYS = { acme: {} };

      await expect(registry.gateway('acme')).resolves.toBeInstanceOf(
        AcmeGateway
      );
    });

    test('throws for a driver no module provides, then tries again', async () => {
      configOverrides.PAYMENTS_GATEWAYS = { stripe: {}, other: {} };

      await expect(registry.gateway('stripe')).rejects.toMatchObject({
        code: 'CONFIGURATION_INVALID',
        message: expect.stringContaining('install @appweaver/stripe')
      });
      await expect(registry.gateway('other')).rejects.toMatchObject({
        message:
          "No enabled module provides the payment driver 'other' of the gateway 'other'"
      });
      await expect(registry.gateway('missing')).rejects.toMatchObject({
        code: 'PAYMENT_GATEWAY_UNKNOWN'
      });

      registerPaymentGateway('acme', AcmeGateway);
      configOverrides.PAYMENTS_GATEWAYS = { stripe: { driver: 'acme' } };
      await expect(registry.gateway('stripe')).resolves.toBeInstanceOf(
        AcmeGateway
      );
    });

    test('throws for a module exporting no driver', async () => {
      context.modules.enabled.push(
        defineModule({
          name: 'broken-payments',
          providers: [
            {
              contract: PaymentGateway,
              name: 'broken',
              load: async () => ({ notADriver: class {} })
            }
          ]
        })
      );
      configOverrides.PAYMENTS_GATEWAYS = { broken: {} };

      await expect(registry.gateway('broken')).rejects.toMatchObject({
        code: 'CONFIGURATION_INVALID'
      });
    });
  });

  describe('validate', () => {
    test('returns the errors of the default and the health check gateways', () => {
      expect(registry.validate()).toEqual([]);

      configOverrides.PAYMENTS_GATEWAYS = { eu: {}, us: {} };
      configOverrides.PAYMENTS_HEALTH_CHECK_GATEWAYS = ['eu', 'gone'];

      expect(registry.validate()).toEqual([
        expect.stringContaining('Several payment gateways are configured'),
        expect.stringContaining("No payment gateway 'gone' configured")
      ]);
    });
  });
});

describe('gatewayRegistry', () => {
  test('returns the one registry of the application', () => {
    resetContext();

    expect(gatewayRegistry()).toBeInstanceOf(GatewayRegistry);
    expect(gatewayRegistry()).toBe(gatewayRegistry());
  });
});

describe('gatewayConfigKey', () => {
  test('names the key and the variable of a property of a gateway', () => {
    expect(gatewayConfigKey('stripe', 'secretKey')).toBe(
      'payments.gateways.stripe.secretKey (PAYMENTS_GATEWAYS_STRIPE_SECRET_KEY)'
    );
    expect(gatewayConfigKey('stripeEu', 'webhookSecret')).toBe(
      'payments.gateways.stripeEu.webhookSecret (PAYMENTS_GATEWAYS_STRIPE_EU_WEBHOOK_SECRET)'
    );
  });
});
