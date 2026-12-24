import {
  DURATION_BUCKETS,
  MessageChannelConfig,
  recordDuration,
  SpanKind,
  spanErrorType,
  telemetryCounter,
  telemetryEnabled,
  telemetryHistogram,
  withSpan
} from '@appweaver/common';

const callDuration = telemetryHistogram('appweaver.messaging.call.duration', {
  description: 'The duration of the calls of the messaging channels',
  unit: 's',
  advice: { explicitBucketBoundaries: DURATION_BUCKETS }
});

const messages = telemetryCounter('appweaver.messaging.messages', {
  description: 'The messages received on the messaging channels',
  unit: '{message}'
});

const deliveries = telemetryCounter('appweaver.messaging.deliveries', {
  description:
    'The messages handed to the listeners, by their listener and outcome',
  unit: '{delivery}'
});

const sent = telemetryCounter('appweaver.messaging.sent', {
  description: 'The messages sent on the messaging channels, by their outcome',
  unit: '{message}'
});

/** What became of a message handed to a listener. */
export type MessageDeliveryOutcome = 'processed' | 'retried' | 'failed';

/**
 * Runs a call of a messaging channel in a client span (`messaging pull`), and records its duration.
 *
 * @param {MessageChannelConfig} channel - The channel called.
 * @param {string} operation - The method of the driver, i.e. `pull`.
 * @param {Function} call - The call.
 * @return {Promise<Object>} The result of the call.
 */
export async function traceMessagingCall<T>(
  channel: Pick<MessageChannelConfig, 'name' | 'driver'>,
  operation: string,
  call: () => Promise<T>
): Promise<T> {
  if (!telemetryEnabled('messaging')) {
    return call();
  }
  const started = performance.now();
  const attributes = {
    'messaging.system': channel.driver,
    'messaging.destination.name': channel.name,
    'appweaver.messaging.operation': operation
  };
  try {
    const result = await withSpan(
      `messaging ${operation}`,
      { kind: SpanKind.CLIENT, attributes },
      call
    );
    recordDuration(callDuration(), started, attributes);
    return result;
  } catch (e) {
    recordDuration(callDuration(), started, {
      ...attributes,
      'error.type': spanErrorType(e)
    });
    throw e;
  }
}

/**
 * Runs the handler of a listener in a consumer span (`messaging process`).
 *
 * @param {Object} delivery - The channel, the listener and the ID of the message.
 * @param {Function} handle - The call of the handler.
 * @return {Promise<Object>} The result of the handler.
 */
export function traceMessageDelivery<T>(
  delivery: { channel: string; listener: string; messageId: string },
  handle: () => Promise<T>
): Promise<T> {
  if (!telemetryEnabled('messaging')) {
    return handle();
  }
  return withSpan(
    'messaging process',
    {
      kind: SpanKind.CONSUMER,
      attributes: {
        'messaging.operation.type': 'process',
        'messaging.destination.name': delivery.channel,
        'messaging.message.id': delivery.messageId,
        'appweaver.messaging.listener': delivery.listener
      }
    },
    handle
  );
}

/** Counts the messages received on a channel, by their kind. */
export function countReceivedMessage(channel: string, kind: string): void {
  if (telemetryEnabled('messaging')) {
    messages().add(1, {
      'messaging.destination.name': channel,
      'appweaver.messaging.kind': kind
    });
  }
}

/** Counts a message handed to a listener, by what became of it. */
export function countMessageDelivery(
  channel: string,
  listener: string,
  outcome: MessageDeliveryOutcome
): void {
  if (telemetryEnabled('messaging')) {
    deliveries().add(1, {
      'messaging.destination.name': channel,
      'appweaver.messaging.listener': listener,
      'appweaver.messaging.outcome': outcome
    });
  }
}

/** Counts a message sent on a channel, or one its provider did not take. */
export function countSentMessage(
  channel: string,
  outcome: 'sent' | 'failed'
): void {
  if (telemetryEnabled('messaging')) {
    sent().add(1, {
      'messaging.destination.name': channel,
      'appweaver.messaging.outcome': outcome
    });
  }
}
