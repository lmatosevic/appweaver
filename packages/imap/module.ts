import { defineModule, MessageChannel } from '@appweaver/common';

/** The `imap` driver of the messaging channels: the mailbox of an email account, on ImapFlow. */
export default defineModule({
  name: '@appweaver/imap',
  requires: ['@appweaver/messaging'],
  loggers: ['messaging'],
  providers: [
    {
      contract: MessageChannel,
      name: 'imap',
      load: () => import('./imap-channel')
    }
  ]
});
