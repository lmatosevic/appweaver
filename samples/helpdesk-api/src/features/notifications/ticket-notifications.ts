import { inject } from '@appweaver/core';
import { createLogger } from '@appweaver/common';
import {
  ChannelMessage,
  EMAIL_CHANNEL,
  MessagingService,
  SMS_CHANNEL
} from '@appweaver/messaging';

const logger = createLogger('notifications');

type TicketNotice = {
  reference: string;
  subject: string;
  customer: { email: string; name: string; phone?: string | null };
};

/**
 * Queues the messages of a notification at once, the email and the text message alike: both are channels of
 * `MessagingService`, the built-in `email` one sending through the mailer and `sms` the Twilio number, which also
 * receives the replies of the customers (`intake/sms-replies.ts`).
 * It never fails the caller, a ticket is stored whether its notification is sent or not.
 */
async function notify(messages: ChannelMessage[]): Promise<void> {
  try {
    await inject(MessagingService).sendBulk(messages);
  } catch (e) {
    logger.warn(e, 'A notification was not sent');
  }
}

/** A text message to a phone number, none without the number. */
function text(
  phone: string | null | undefined,
  body: string
): ChannelMessage[] {
  return phone ? [{ channel: SMS_CHANNEL, to: phone, text: body }] : [];
}

/** Confirms to the customer the ticket was received, also by a text message when they left a phone number. */
export function sendTicketReceived(ticket: TicketNotice): Promise<void> {
  return notify([
    {
      channel: EMAIL_CHANNEL,
      to: ticket.customer.email,
      subject: `[${ticket.reference}] ${ticket.subject}`,
      text: [
        `Hi ${ticket.customer.name},`,
        '',
        `we received your request and will get back to you soon. Quote ${ticket.reference} in any follow-up.`
      ].join('\n')
    },
    ...text(
      ticket.customer.phone,
      `Support: we received your request ${ticket.reference}. Reply to this message to add to it.`
    )
  ]);
}

/** Sends the reply of an agent to the customer by email, and tells them of it by a text message. */
export function sendAgentReply(
  ticket: TicketNotice,
  reply: { body: string; agentName: string }
): Promise<void> {
  return notify([
    {
      channel: EMAIL_CHANNEL,
      to: ticket.customer.email,
      subject: `Re: [${ticket.reference}] ${ticket.subject}`,
      text: `${reply.body}\n\n-- \n${reply.agentName}, Support`
    },
    ...text(
      ticket.customer.phone,
      `Support: ${reply.agentName} replied to your request ${ticket.reference} by email. Reply to this message to answer.`
    )
  ]);
}

/** Warns the team its ticket is overdue, and its assignee by a text message to their verified phone. */
export function sendEscalation(
  teamEmail: string,
  ticket: TicketNotice & {
    priority: string;
    assignee?: { phone?: string | null; verifiedPhone?: boolean } | null;
  }
): Promise<void> {
  const summary = `The ticket of ${ticket.customer.name} missed its resolution target and is now ${ticket.priority}.`;
  return notify([
    {
      channel: EMAIL_CHANNEL,
      to: teamEmail,
      subject: `Escalated: [${ticket.reference}] ${ticket.subject}`,
      text: summary
    },
    ...text(
      ticket.assignee?.verifiedPhone ? ticket.assignee.phone : undefined,
      `Escalated: ${ticket.reference} missed its resolution target and is now ${ticket.priority}.`
    )
  ]);
}
