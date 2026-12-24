import path from 'path';
import { Database, defineModule } from '@appweaver/common';
import {
  messagingConfig,
  messagingInboxConfig,
  messagingWebhooksConfig
} from './config';

/**
 * The received and sent messages: the channels of the `messaging` config (mailboxes, phone numbers, messengers), read
 * on demand and sent on through `MessagingService`, and the built-in `memory`, `email` and `sms` channels. The drivers of the channels are the
 * `MessageChannel` providers of the driver modules, i.e. `imap` of `@appweaver/imap` and `twilio` of
 * `@appweaver/twilio`, several channels usable at once. With `@appweaver/data` the messages of the listeners of
 * `onMessage` are stored and handed to their handlers, with `@appweaver/web` a provider posts them to a webhook.
 */
export default defineModule({
  name: '@appweaver/messaging',
  config: [messagingConfig, messagingInboxConfig, messagingWebhooksConfig],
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
  // The models get no tables with `messaging.inbox.enabled` off
  resources: async () =>
    messagingInboxConfig.ENABLED ? await import('./resources/inbox') : {},
  web: async () =>
    (await import('./web/messaging-routes')).registerMessagingRoutes(),
  tasks: path.join(__dirname, 'tasks')
});
