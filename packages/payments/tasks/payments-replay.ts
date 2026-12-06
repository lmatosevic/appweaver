import { createTask, inject } from '@appweaver/core';
import { PaymentEvents } from '../service/payment-events';
import { PaymentStore } from '../service/payment-store';

/**
 * Processes the failed webhook events again, once their cause is fixed: `weaver run payments-replay` for all of
 * them, or `weaver run payments-replay <id>` for one stored event.
 */
export default createTask({
  description:
    'Processes the failed webhook events of the payment gateways again.',
  arguments: {
    id: {
      description:
        'The ID of a stored webhook event, every failed one without it.'
    }
  },
  run: async ({ args }) => {
    const events = inject(PaymentEvents);
    const ids = args.id
      ? [args.id]
      : (
          await new PaymentStore().webhookEvents.list(
            { status: 'failed' },
            { orderBy: { createdAt: 'asc' }, take: 1000 }
          )
        ).map((event) => event.id);
    let failed = 0;
    for (const id of ids) {
      try {
        const event = await events.replayWebhook(id);
        console.log(`${id} ${event.type}: ${event.status}`);
      } catch (e) {
        failed++;
        console.error(`${id}: ${(e as Error).message}`);
      }
    }
    console.log(`${ids.length - failed} of ${ids.length} events processed`);
    return failed ? 1 : 0;
  }
});
