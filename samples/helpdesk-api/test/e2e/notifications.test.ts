import { Application, createApp, inject } from '@appweaver/core';
import { runTransaction } from '@appweaver/data';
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
 * The notifications of a ticket, sent on the `email` and `sms` channels of the
 * messaging service: in the tests both are memory channels keeping what was
 * sent, in place of the mailer and of Twilio.
 */
describe('Ticket notifications', () => {
  let app: Application;
  let supportTeam: { id: number };
  let staff: Awaited<ReturnType<typeof agent>>;

  const emails = memoryMailbox('email');
  const texts = memoryMailbox('sms');

  const email = (name: string) => `${name}.${RUN}@customer.example.com`;

  let submitted = 0;

  const submit = (name: string, subject: string, phone?: string) =>
    request(app, 'POST', '/support/tickets', {
      // The form takes a few requests of an address only
      ip: `10.0.0.${++submitted}`,
      payload: {
        name,
        email: email(name),
        phone,
        subject,
        description: 'Something is not working as expected.'
      }
    });

  /** The messages a channel sent to a recipient, once there are as many as expected. */
  const sentTo = (
    mailbox: typeof texts,
    to: string,
    count: number
  ): Promise<{ text?: string; subject?: string }[]> =>
    eventually(
      async () => mailbox.sent().filter((message) => message.to === to),
      (messages) => messages.length >= count
    );

  beforeAll(async () => {
    app = await createApp();
    await createRoles();

    supportTeam = await team('Notified');
    staff = await agent(app, `Notifier${RUN}`, { teamId: supportTeam.id });
  }, 30_000);

  afterAll(async () => {
    await app.stop();
  });

  afterAll(resetTestData, 10_000);

  test('confirms a ticket by email, and by a text message to a phone number', async () => {
    const { status, body } = await submit(
      'fay',
      'Cannot sign in',
      '+15005550001'
    );

    expect(status).toBe(201);
    expect(await sentTo(emails, email('fay'), 1)).toEqual([
      expect.objectContaining({
        subject: `[${body.reference}] Cannot sign in`,
        text: expect.stringContaining(`Quote ${body.reference}`)
      })
    ]);
    expect(await sentTo(texts, '+15005550001', 1)).toEqual([
      expect.objectContaining({
        text: `Support: we received your request ${body.reference}. Reply to this message to add to it.`
      })
    ]);

    // Both channels store what they send (`storeSent`), with the answer of the provider
    const stored = await eventually(
      async () =>
        db().outboundMessage.findMany({
          where: { toAddress: { in: [email('fay'), '+15005550001'] } },
          orderBy: { channel: 'asc' }
        }),
      (messages: { status: string }[]) =>
        messages.length === 2 &&
        messages.every((message) => message.status === 'sent')
    );
    expect(stored).toEqual([
      expect.objectContaining({
        channel: 'email',
        subject: `[${body.reference}] Cannot sign in`,
        status: 'sent',
        attempts: 1,
        providerMessageId: expect.any(String)
      }),
      expect.objectContaining({
        channel: 'sms',
        bodyText: `Support: we received your request ${body.reference}. Reply to this message to add to it.`,
        status: 'sent',
        sentAt: expect.any(Date)
      })
    ]);
  });

  test('stores a message queued inside a transaction, also one that rolls back', async () => {
    const messaging = inject(MessagingService);
    const text = (to: string) =>
      messaging.send({ channel: 'sms', to, text: 'Your ticket was updated.' });

    await runTransaction(async () => {
      await text('+15005550010');
      // Sent by the worker of the queue while the transaction is still open
      await sentTo(texts, '+15005550010', 1);
    });
    await expect(
      runTransaction(async () => {
        await text('+15005550011');
        throw new Error('rolled back');
      })
    ).rejects.toThrow('rolled back');

    const stored = await eventually(
      async () =>
        db().outboundMessage.findMany({
          where: { toAddress: { in: ['+15005550010', '+15005550011'] } }
        }),
      (messages: unknown[]) => messages.length === 2
    );
    expect(stored.map(({ status }: { status: string }) => status)).toEqual([
      'sent',
      'sent'
    ]);
  });

  test('sends no text message to a customer without a phone number', async () => {
    const before = texts.sent().length;

    await submit('gus', 'Where is my invoice');

    expect(await sentTo(emails, email('gus'), 1)).toHaveLength(1);
    expect(texts.sent()).toHaveLength(before);
  });

  test('refuses a phone number that is not in the E.164 format', async () => {
    const { status, body } = await submit('hal', 'Call me', '091 123 4567');

    expect(status).toBe(400);
    expect(body.code).toBe('VALIDATION_FAILED');
  });

  test('tells the customer of the reply of an agent, on the phone number they first left', async () => {
    await submit('ida', 'Where is my refund', '+15005550002');
    // Anyone knowing the email may submit the form, so the number is kept
    const { body } = await submit('ida', 'Refund status', '+15005550009');
    const ticket = await db().ticket.findUnique({
      where: { reference: body.reference }
    });

    await request(app, 'POST', '/messages', {
      headers: staff.auth,
      payload: { ticket: ticket.id, body: 'The refund was sent today.' }
    });
    // An internal note stays in the team
    await request(app, 'POST', '/messages', {
      headers: staff.auth,
      payload: {
        ticket: ticket.id,
        body: 'Checked with finance.',
        internal: true
      }
    });

    expect(await sentTo(emails, email('ida'), 3)).toEqual([
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        subject: `Re: [${body.reference}] Refund status`,
        text: expect.stringContaining('The refund was sent today.')
      })
    ]);
    expect(await sentTo(texts, '+15005550002', 3)).toEqual([
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        text: expect.stringContaining(
          `replied to your request ${body.reference}`
        )
      })
    ]);
  });

  test('texts the assignee of an escalated ticket on their verified phone', async () => {
    const { escalateOverdueTickets } =
      await import('@/features/sla/escalation-job');
    await db().user.update({
      where: { id: staff.id },
      data: { phone: '+15005550003', verifiedPhone: true }
    });
    const { body } = await submit('jan', 'Still waiting');
    await db().ticket.update({
      where: { reference: body.reference },
      data: {
        teamId: supportTeam.id,
        assigneeId: staff.id,
        resolutionDueAt: new Date(Date.now() - 60_000)
      }
    });

    await escalateOverdueTickets();

    expect(await sentTo(texts, '+15005550003', 1)).toEqual([
      expect.objectContaining({
        text: `Escalated: ${body.reference} missed its resolution target and is now High.`
      })
    ]);
    const { email: teamEmail } = await db().team.findUnique({
      where: { id: supportTeam.id }
    });
    expect(await sentTo(emails, teamEmail, 1)).toEqual([
      expect.objectContaining({
        subject: `Escalated: [${body.reference}] Still waiting`
      })
    ]);
  });
});
