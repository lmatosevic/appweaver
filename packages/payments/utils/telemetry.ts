import {
  DURATION_BUCKETS,
  recordDuration,
  SpanKind,
  spanErrorType,
  telemetryCounter,
  telemetryEnabled,
  telemetryHistogram,
  withSpan
} from '@appweaver/common';

const operationDuration = telemetryHistogram(
  'appweaver.payments.gateway.duration',
  {
    description: 'The duration of the calls to the payment gateways',
    unit: 's',
    advice: { explicitBucketBoundaries: DURATION_BUCKETS }
  }
);

const webhookEvents = telemetryCounter('appweaver.payments.webhook.events', {
  description: 'The webhook events of the payment gateways, by their outcome',
  unit: '{event}'
});

const paymentEvents = telemetryCounter('appweaver.payments.events', {
  description: 'The events of the payments, by their type and outcome',
  unit: '{event}'
});

/** What became of a webhook event. */
export type WebhookOutcome =
  | 'received'
  | 'duplicate'
  | 'ignored'
  | 'invalid'
  | 'processed'
  | 'failed';

/**
 * Runs a call to a payment gateway in a client span (`payments createPayment`), and records its duration.
 *
 * @param {string} gateway - The name of the gateway.
 * @param {string} driver - The driver of the gateway.
 * @param {string} operation - The method of the gateway, i.e. `createPayment`.
 * @param {Function} call - The call.
 * @return {Promise<Object>} The result of the call.
 */
export async function traceGatewayCall<T>(
  gateway: string,
  driver: string,
  operation: string,
  call: () => Promise<T>
): Promise<T> {
  if (!telemetryEnabled('payments')) {
    return call();
  }
  const started = performance.now();
  const attributes = {
    'appweaver.payments.gateway': gateway,
    'appweaver.payments.driver': driver,
    'appweaver.payments.operation': operation
  };
  try {
    const result = await withSpan(
      `payments ${operation}`,
      { kind: SpanKind.CLIENT, attributes },
      call
    );
    recordDuration(operationDuration(), started, attributes);
    return result;
  } catch (e) {
    recordDuration(operationDuration(), started, {
      ...attributes,
      'error.type': spanErrorType(e)
    });
    throw e;
  }
}

/** Counts a webhook event of a gateway by its outcome. */
export function countWebhookEvent(
  gateway: string,
  outcome: WebhookOutcome
): void {
  if (telemetryEnabled('payments')) {
    webhookEvents().add(1, {
      'appweaver.payments.gateway': gateway,
      'appweaver.payments.outcome': outcome
    });
  }
}

/** Counts an event of the payments by its type and what became of its delivery. */
export function countPaymentEvent(
  type: string,
  outcome: 'delivered' | 'retried' | 'failed'
): void {
  if (telemetryEnabled('payments')) {
    paymentEvents().add(1, {
      'appweaver.payments.event': type,
      'appweaver.payments.outcome': outcome
    });
  }
}
