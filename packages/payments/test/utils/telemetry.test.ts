import { configOverrides } from '@appweaver/common';
import { recordTelemetry, TelemetryRecorder } from '@appweaver/testing';
import {
  countPaymentEvent,
  countWebhookEvent,
  traceGatewayCall
} from '../../utils/telemetry';

describe('payments telemetry', () => {
  let telemetry: TelemetryRecorder;

  beforeEach(() => {
    telemetry = recordTelemetry();
  });

  afterEach(async () => {
    await telemetry.stop();
    delete configOverrides.TELEMETRY_INSTRUMENTATIONS_PAYMENTS;
  });

  describe('traceGatewayCall', () => {
    test('runs the call in a client span and records its duration', async () => {
      await expect(
        traceGatewayCall('stripe-eu', 'stripe', 'createPayment', async () => 7)
      ).resolves.toBe(7);

      const attributes = {
        'appweaver.payments.gateway': 'stripe-eu',
        'appweaver.payments.driver': 'stripe',
        'appweaver.payments.operation': 'createPayment'
      };
      expect(telemetry.span('payments createPayment').attributes).toEqual(
        attributes
      );
      const duration = await telemetry.metric(
        'appweaver.payments.gateway.duration'
      );
      expect(duration?.dataPoints[0].attributes).toEqual(attributes);
    });

    test('records the type of the error of a failed call', async () => {
      await expect(
        traceGatewayCall('fake', 'fake', 'refundPayment', async () => {
          throw new RangeError('refused');
        })
      ).rejects.toThrow('refused');

      const duration = await telemetry.metric(
        'appweaver.payments.gateway.duration'
      );
      expect(duration?.dataPoints[0].attributes['error.type']).toBe(
        'RangeError'
      );
    });

    test('only runs the call with the instrumentation turned off', async () => {
      configOverrides.TELEMETRY_INSTRUMENTATIONS_PAYMENTS = false;

      await expect(
        traceGatewayCall('fake', 'fake', 'getPayment', async () => 'ok')
      ).resolves.toBe('ok');
      countWebhookEvent('fake', 'received');
      countPaymentEvent('payment.succeeded', 'delivered');

      expect(telemetry.spans()).toHaveLength(0);
      await expect(
        telemetry.metric('appweaver.payments.webhook.events')
      ).resolves.toBeUndefined();
    });
  });

  describe('countWebhookEvent', () => {
    test('counts the webhook events by their gateway and outcome', async () => {
      countWebhookEvent('stripe', 'received');
      countWebhookEvent('stripe', 'received');
      countWebhookEvent('stripe', 'duplicate');

      const events = await telemetry.metric(
        'appweaver.payments.webhook.events'
      );
      expect(
        events?.dataPoints.map((point) => [point.attributes, point.value])
      ).toEqual([
        [
          {
            'appweaver.payments.gateway': 'stripe',
            'appweaver.payments.outcome': 'received'
          },
          2
        ],
        [
          {
            'appweaver.payments.gateway': 'stripe',
            'appweaver.payments.outcome': 'duplicate'
          },
          1
        ]
      ]);
    });
  });

  describe('countPaymentEvent', () => {
    test('counts the events of the payments by their type and outcome', async () => {
      countPaymentEvent('payment.succeeded', 'delivered');

      const events = await telemetry.metric('appweaver.payments.events');
      expect(events?.dataPoints[0].attributes).toEqual({
        'appweaver.payments.event': 'payment.succeeded',
        'appweaver.payments.outcome': 'delivered'
      });
    });
  });
});
