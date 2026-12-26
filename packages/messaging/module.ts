import path from 'path';
import { Database, defineModule } from '@appweaver/common';
import {
  messagingConfig,
  messagingInboxConfig,
  messagingSentHistoryConfig,
  messagingWebhooksConfig
} from './config';

/**
 * The received and sent messages: the channels of the `messaging` config (mailboxes, phone numbers, messengers), read
 * on demand and sent on through `MessagingService`, and the built-in `memory`, `email` and `sms` channels. The drivers of the channels are the
 * `MessageChannel` providers of the driver modules, i.e. `imap` of `@appweaver/imap`, `slack` of `@appweaver/slack` and `twilio` of
 * `@appweaver/twilio`, several channels usable at once. With `@appweaver/data` the messages of the listeners of
 * `onMessage` are stored and handed to their handlers, and the messages sent on a channel with `storeSent` are stored,
 * with `@appweaver/web` a provider posts them to a webhook.
 */
export default defineModule({
  name: '@appweaver/messaging',
  config: [
    messagingConfig,
    messagingInboxConfig,
    messagingSentHistoryConfig,
    messagingWebhooksConfig
  ],
  loggers: ['messaging'],
  services: [
    // Defined with a database only, storing the messages of the listeners
    {
      load: () => import('./inbox/messaging-inbox'),
      requires: [Database]
    },
    { load: () => import('./service/messaging-service') }
  ],
  setup: async () =>
    (
      await import('./maintenance/messaging-maintenance-jobs')
    ).defineMessagingMaintenanceJobs(),
  // The models of the inbox get no tables with `messaging.inbox.enabled` off, the one of the sent messages gets
  // its table with `messaging.sentHistory.enabled` on
  resources: async () => ({
    ...(messagingInboxConfig.ENABLED ? await import('./resources/inbox') : {}),
    ...(messagingSentHistoryConfig.ENABLED
      ? await import('./resources/outbound')
      : {})
  }),
  web: async () =>
    (await import('./web/messaging-routes')).registerMessagingRoutes(),
  tasks: path.join(__dirname, 'tasks')
});
