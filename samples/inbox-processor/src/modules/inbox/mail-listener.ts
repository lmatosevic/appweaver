import { createLogger } from '@appweaver/common';
import { onMessage } from '@appweaver/messaging';
import { emailLines } from './email-lines';
import { submitLines } from './entries';

const logger = createLogger('inbox');

/** The channel of the mailbox, of the `messaging.channels` config: IMAP, a memory mailbox in dev and in the tests. */
export const MAIL_CHANNEL = 'mail';

// Every email arriving in the mailbox is stored by the messaging module and handed to this listener by a job of its
// queue, on any instance, the automatic replies and the mailing lists left out. A failed handler is run again, so
// the entries are written by the reference of their email and line, never twice
onMessage(
  {
    name: 'mail-entries',
    channel: MAIL_CHANNEL,
    filter: { kind: 'email', skipAutoSubmitted: true }
  },
  async (message) => {
    const entries = await submitLines(
      emailLines(message),
      'Email',
      `${message.channel}:${message.providerMessageId}`
    );
    logger.info(
      `Lines submitted from the email ${message.providerMessageId}: ${entries.length}`
    );
  }
);
