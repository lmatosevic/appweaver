import { createTask, inject } from '@appweaver/core';
import { MessagingService } from '../service/messaging-service';

/**
 * Hands the messages a listener gave up to their listeners again, once the cause is fixed:
 * `weaver run messaging-replay` for all of them, or `weaver run messaging-replay <id>` for one stored message.
 */
export default createTask({
  description:
    'Hands the failed messages of the messaging channels to their listeners again.',
  arguments: {
    id: {
      description: 'The ID of a stored message, every failed one without it.'
    }
  },
  run: async ({ args }) => {
    const replayed = await inject(MessagingService).replay(args.id);
    console.log(`${replayed} deliveries handed out`);
    return 0;
  }
});
