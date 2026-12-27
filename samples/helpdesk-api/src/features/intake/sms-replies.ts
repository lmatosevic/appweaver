import { createLogger } from '@appweaver/common';
import { CacheService, inject } from '@appweaver/core';
import { onMessage, SMS_CHANNEL } from '@appweaver/messaging';
import db from '@db/client';

const logger = createLogger('intake');

/** The reference of a ticket as a customer quotes it, i.e. HD-7K2Q9X. */
const REFERENCE = /\bHD-[0-9A-F]{6}\b/i;

/**
 * The ticket a text message answers: the one it quotes, otherwise the latest one of the customer that is not closed.
 * The customer is matched by the number the message came from, the one they left with their first request or an agent set.
 */
async function ticketOf(phone: string, text: string) {
  const own = { customer: { phone } };
  const reference = text.match(REFERENCE)?.[0].toUpperCase();

  const quoted = reference
    ? await db.ticket.findFirst({ where: { ...own, reference } })
    : null;

  return (
    quoted ??
    db.ticket.findFirst({
      where: { ...own, status: { not: 'Closed' } },
      orderBy: { updatedAt: 'desc' }
    })
  );
}

// A text message a customer sends to the number of the `sms` channel is added to their ticket as their reply, which
// puts the ticket back in the queue of the agent. The messaging module stores the message and hands it to this
// listener by a job of its queue; a failed handler is run again, so the reply is written by the reference of its
// text message, never twice
onMessage(
  { name: 'sms-replies', channel: SMS_CHANNEL, filter: { kind: 'sms' } },
  async (message) => {
    const text = message.text?.trim();
    if (!text) {
      return;
    }

    const ticket = await ticketOf(message.from.address, text);
    if (!ticket) {
      logger.info(
        `No ticket for the text message ${message.providerMessageId}`
      );
      return;
    }

    // Written by the reference of its text message, as the opening message of a ticket is: the routes take the
    // replies of the agents and of the integrations only
    const reference = `sms:${message.providerMessageId}`;
    await db.ticketMessage.upsert({
      where: { reference },
      create: {
        ticketId: ticket.id,
        body: text.slice(0, 20000),
        fromCustomer: true,
        reference
      },
      update: {}
    });
    await db.ticket.update({
      where: { id: ticket.id },
      data: { status: 'Open' }
    });

    const cache = inject(CacheService);
    await cache.invalidateCache('TicketMessage', 'create');
    await cache.invalidateCache('Ticket', 'update');
    logger.info(`Text message added to the ticket ${ticket.reference}`);
  }
);
