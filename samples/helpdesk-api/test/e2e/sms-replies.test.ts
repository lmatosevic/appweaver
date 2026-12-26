import { Application, createApp, inject, injectService } from '@appweaver/core';
import { memoryMailbox, MessagingService } from '@appweaver/messaging';
import { resetTestData } from './support/reset';
import {
  agent,
  createRoles,
  db,
  eventually,
  request,
  RUN,
  team
} from './support/fixtures';

/**
 * The text messages the customers send to the number of the `sms` channel, added to their tickets as their replies.
 * In the tests the channel is a memory one: a test delivers a message to its mailbox and reads the channel, in place
 * of the webhook of Twilio.
 */
describe('Replies by text message', () => {
  let app: Application;
  let staff: Awaited<ReturnType<typeof agent>>;

  const texts = memoryMailbox('sms');

  /** Opens a ticket as the support form does, which takes only a few requests of a client. */
  const open = (name: string, phone: string) =>
    injectService('Ticket').create({
      subject: `Request of ${name}`,
      description: 'Something is not working as expected.',
      channel: 'Web',
      priority: 'Normal',
      customer: {
        email: `${name}.${RUN}@customer.example.com`,
        name,
        phone
      }
    });

  /** Delivers a text message to the channel, read at once as its listener would be told of it. */
  const receive = async (from: string, text: string, kind = 'sms') => {
    const message = texts.deliver({ kind, from, text });
    await inject(MessagingService).sync('sms');
    return message;
  };

  /** The messages of a ticket, once there are as many as expected. */
  const messagesOf = (ticketId: string, count: number) =>
    eventually(
      async () =>
        db().ticketMessage.findMany({
          where: { ticketId },
          orderBy: { id: 'asc' }
        }),
      (messages: unknown[]) => messages.length >= count
    );

  /** Waits for the listener to finish every message handed to it. */
  const handled = () =>
    eventually(
      async () =>
        db().inboundMessageDelivery.count({ where: { status: 'pending' } }),
      (pending: number) => pending === 0
    );

  beforeAll(async () => {
    app = await createApp();
    await createRoles();

    const supportTeam = await team('Texted');
    staff = await agent(app, `Texter${RUN}`, { teamId: supportTeam.id });
  }, 30_000);

  afterAll(async () => {
    await app.stop();
  });

  afterAll(resetTestData, 10_000);

  test('adds the text message of a customer to their ticket, which is open again', async () => {
    const ticket = await open('ida', '+15005550021');
    await request(app, 'POST', '/messages', {
      headers: staff.auth,
      payload: { ticket: ticket.id, body: 'Which browser do you use?' }
    });

    const message = await receive('+15005550021', ' Firefox, on Linux. ');

    expect(await messagesOf(ticket.id, 3)).toEqual([
      expect.objectContaining({ fromCustomer: true }),
      expect.objectContaining({ fromCustomer: false }),
      expect.objectContaining({
        body: 'Firefox, on Linux.',
        fromCustomer: true,
        internal: false,
        authorId: null,
        reference: `sms:${message.providerMessageId}`
      })
    ]);
    // The answer of the agent left the ticket waiting on the customer
    expect(
      await eventually(
        async () => db().ticket.findUniqueOrThrow({ where: { id: ticket.id } }),
        ({ status }: { status: string }) => status === 'Open'
      )
    ).toMatchObject({ status: 'Open' });
  });

  test('adds it to the ticket it quotes, otherwise to the latest one that is not closed', async () => {
    const first = await open('jon', '+15005550022');
    const second = await open('jon', '+15005550022');
    const closed = await open('jon', '+15005550022');
    await db().ticket.update({
      where: { id: closed.id },
      data: { status: 'Closed' }
    });

    await receive('+15005550022', 'Still broken.');
    await receive(
      '+15005550022',
      `About ${first.reference.toLowerCase()}: fixed!`
    );
    await receive('+15005550022', `Reopen ${closed.reference} please`);

    expect(
      (await messagesOf(second.id, 2)).map(({ body }: { body: string }) => body)
    ).toEqual([expect.any(String), 'Still broken.']);
    expect(
      (await messagesOf(first.id, 2)).map(({ body }: { body: string }) => body)
    ).toEqual([
      expect.any(String),
      `About ${first.reference.toLowerCase()}: fixed!`
    ]);
    expect(
      (await messagesOf(closed.id, 2)).map(({ body }: { body: string }) => body)
    ).toEqual([expect.any(String), `Reopen ${closed.reference} please`]);
  });

  test('ignores the text message of an unknown number, an empty one and one quoting the ticket of another customer', async () => {
    const ticket = await open('kim', '+15005550023');
    await open('lea', '+15005550024');
    await db().ticket.updateMany({
      where: { customer: { phone: '+15005550024' } },
      data: { status: 'Closed' }
    });

    await receive('+15005550029', `What about ${ticket.reference}?`);
    await receive('+15005550024', `What about ${ticket.reference}?`);
    await receive('+15005550023', '   ');
    await handled();

    expect(await messagesOf(ticket.id, 1)).toHaveLength(1);
    expect(
      await db().ticketMessage.count({
        where: { ticket: { customer: { phone: '+15005550024' } } }
      })
    ).toBe(1);
  });

  test('adds a text message handed to the listener again only once', async () => {
    const ticket = await open('max', '+15005550025');
    await receive('+15005550025', 'One more detail.');
    await messagesOf(ticket.id, 2);
    await handled();

    // As after a worker that stopped before its delivery was marked as processed
    await db().inboundMessageDelivery.updateMany({
      where: { listener: 'sms-replies' },
      data: { status: 'failed' }
    });
    await inject(MessagingService).replay();
    await handled();

    expect(await messagesOf(ticket.id, 2)).toHaveLength(2);
    expect(
      await db().inboundMessageDelivery.count({ where: { status: 'failed' } })
    ).toBe(0);
  });
});
