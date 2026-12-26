import { configOverrides } from '@appweaver/common';
import { recordTelemetry, TelemetryRecorder } from '@appweaver/testing';
import {
  countMessageDelivery,
  countReceivedMessage,
  traceMessageDelivery,
  traceMessagingCall
} from '../../utils/telemetry';

const channel = { name: 'inbox', driver: 'imap' };

describe('messaging telemetry', () => {
  let telemetry: TelemetryRecorder;

  beforeEach(() => {
    telemetry = recordTelemetry();
  });

  afterEach(async () => {
    await telemetry.stop();
    delete configOverrides.TELEMETRY_INSTRUMENTATIONS_MESSAGING;
  });

  describe('traceMessagingCall', () => {
    test('runs the call in a client span and records its duration', async () => {
      await expect(
        traceMessagingCall(channel, 'pull', async () => 7)
      ).resolves.toBe(7);

      const attributes = {
        'messaging.system': 'imap',
        'messaging.destination.name': 'inbox',
        'appweaver.messaging.operation': 'pull'
      };
      expect(telemetry.span('messaging pull').attributes).toEqual(attributes);
      const duration = await telemetry.metric(
        'appweaver.messaging.call.duration'
      );
      expect(duration?.dataPoints[0].attributes).toEqual(attributes);
    });

    test('records the type of the error of a failed call', async () => {
      await expect(
        traceMessagingCall(channel, 'list', async () => {
          throw new RangeError('refused');
        })
      ).rejects.toThrow('refused');

      const duration = await telemetry.metric(
        'appweaver.messaging.call.duration'
      );
      expect(duration?.dataPoints[0].attributes['error.type']).toBe(
        'RangeError'
      );
    });
  });

  describe('traceMessageDelivery', () => {
    test('runs the handler in a consumer span', async () => {
      await expect(
        traceMessageDelivery(
          { channel: 'inbox', listener: 'orders', messageId: 'm1' },
          async () => 'done'
        )
      ).resolves.toBe('done');

      expect(telemetry.span('messaging process').attributes).toEqual({
        'messaging.operation.type': 'process',
        'messaging.destination.name': 'inbox',
        'messaging.message.id': 'm1',
        'appweaver.messaging.listener': 'orders'
      });
    });
  });

  describe('countReceivedMessage', () => {
    test('counts the received messages by their kind', async () => {
      countReceivedMessage('inbox', 'email');
      countReceivedMessage('inbox', 'email');

      const metric = await telemetry.metric('appweaver.messaging.messages');
      expect(metric?.dataPoints[0]).toMatchObject({
        value: 2,
        attributes: {
          'messaging.destination.name': 'inbox',
          'appweaver.messaging.kind': 'email'
        }
      });
    });
  });

  describe('countMessageDelivery', () => {
    test('counts the deliveries by what became of them', async () => {
      countMessageDelivery('inbox', 'orders', 'failed');

      const metric = await telemetry.metric('appweaver.messaging.deliveries');
      expect(metric?.dataPoints[0]).toMatchObject({
        value: 1,
        attributes: {
          'messaging.destination.name': 'inbox',
          'appweaver.messaging.listener': 'orders',
          'appweaver.messaging.outcome': 'failed'
        }
      });
    });
  });

  test('only runs the calls with the instrumentation turned off', async () => {
    configOverrides.TELEMETRY_INSTRUMENTATIONS_MESSAGING = false;

    await expect(
      traceMessagingCall(channel, 'get', async () => 'ok')
    ).resolves.toBe('ok');
    await expect(
      traceMessageDelivery(
        { channel: 'inbox', listener: 'orders', messageId: 'm1' },
        async () => 'ok'
      )
    ).resolves.toBe('ok');
    countReceivedMessage('inbox', 'email');
    countMessageDelivery('inbox', 'orders', 'processed');

    expect(telemetry.spans()).toHaveLength(0);
    await expect(
      telemetry.metric('appweaver.messaging.messages')
    ).resolves.toBeUndefined();
    await expect(
      telemetry.metric('appweaver.messaging.deliveries')
    ).resolves.toBeUndefined();
  });
});
