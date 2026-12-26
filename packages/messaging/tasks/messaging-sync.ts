import { createTask, inject } from '@appweaver/core';
import { MessagingService } from '../service/messaging-service';

/**
 * Reads the new messages of the channels now and hands them to the listeners: `weaver run messaging-sync` for every
 * polled and watched channel, or `weaver run messaging-sync <channel>` for one.
 */
export default createTask({
  description:
    'Reads the new messages of the messaging channels and hands them to the listeners.',
  arguments: {
    channel: {
      description:
        'The name of a channel, every polled and watched one without it.'
    }
  },
  run: async ({ args }) => {
    const stored = await inject(MessagingService).sync(args.channel);
    console.log(`${stored} messages stored`);
    return 0;
  }
});
