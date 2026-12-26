import { defineModule, MessageChannel } from '@appweaver/common';

/** The `slack` driver of the messaging channels: the conversations of a Slack app, on the Slack Web and Events API. */
export default defineModule({
  name: '@appweaver/slack',
  requires: ['@appweaver/messaging'],
  loggers: ['messaging'],
  providers: [
    {
      contract: MessageChannel,
      name: 'slack',
      load: () => import('./slack-channel')
    }
  ]
});
