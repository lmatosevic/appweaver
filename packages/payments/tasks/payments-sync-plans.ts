import { createTask, inject } from '@appweaver/core';
import { SubscriptionsService } from '../service/subscriptions-service';

/**
 * Reads the recurring prices of the gateways into the plans users subscribe to: `weaver run payments-sync-plans`,
 * or `weaver run payments-sync-plans stripe` for one gateway.
 */
export default createTask({
  description:
    'Reads the recurring prices of the payment gateways into the plans.',
  arguments: {
    gateway: {
      description: 'The name of a gateway, every gateway without one.'
    }
  },
  run: async ({ args }) => {
    const plans = await inject(SubscriptionsService).syncPlans(args.gateway);
    for (const plan of plans) {
      console.log(
        `${plan.provider} ${plan.key}: ${plan.amount} ${plan.currency} every ${plan.intervalCount} ${plan.interval}${plan.active ? '' : ' (inactive)'}`
      );
    }
    console.log(`${plans.length} plans read`);
    return 0;
  }
});
