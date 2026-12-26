import {
  configOverrides,
  Email,
  ErrorCode,
  Mailer,
  MailerError,
  MessageChannelConfig
} from '@appweaver/common';
import { define } from '@appweaver/core';
import { resetContext, testMessageChannelContract } from '@appweaver/testing';
import { EmailMessageChannel } from '../../channel/email-channel';

const config = (
  overrides: Partial<MessageChannelConfig> = {}
): MessageChannelConfig => ({
  name: 'email',
  driver: 'email',
  timeout: 1000,
  options: {},
  ...overrides
});

function useMailer() {
  resetContext();
  configOverrides.MAILER_SENDER_ADDRESS = 'noreply@example.com';
  const mailer = {
    sendEmail: jest.fn(async (_email: Email) => true),
    checkHealth: jest.fn(async () => ({ success: true }))
  };
  define(mailer, Mailer as never);
  return mailer;
}

testMessageChannelContract(
  'EmailMessageChannel',
  () => {
    useMailer();
    return new EmailMessageChannel(config());
  },
  { outbound: { to: 'ana@example.com', subject: 'Hello', text: 'Hi' } }
);

describe('email-channel', () => {
  let mailer: ReturnType<typeof useMailer>;
  let channel: EmailMessageChannel;

  beforeEach(() => {
    mailer = useMailer();
    channel = new EmailMessageChannel(config());
  });

  afterEach(() => {
    delete configOverrides.MAILER_SENDER_ADDRESS;
    delete configOverrides.MAILER_SENDER_NAME;
  });

  afterAll(() => {
    resetContext();
  });

  describe('EmailMessageChannel', () => {
    test('needs a mailer', () => {
      resetContext();

      expect(() => new EmailMessageChannel(config({ name: 'news' }))).toThrow(
        expect.objectContaining({
          code: ErrorCode.ConfigurationInvalid,
          message:
            "The messaging channel 'news' sends emails through the mailer, which has no provider (MAILER_PROVIDER)"
        })
      );
    });

    test('only sends, and reports the health of the mailer', async () => {
      expect(channel.capabilities).toEqual(['send']);
      await expect(channel.checkHealth()).resolves.toEqual({ success: true });
      expect(mailer.checkHealth).toHaveBeenCalled();
    });

    describe('send', () => {
      test('sends an email from the sender of the mailer config', async () => {
        configOverrides.MAILER_SENDER_NAME = 'Acme';

        await expect(
          channel.send({
            to: 'ana@example.com',
            subject: 'Order shipped',
            text: 'Your order <1> has shipped'
          })
        ).resolves.toEqual({ status: 'sent' });

        expect(mailer.sendEmail).toHaveBeenCalledWith({
          to: 'ana@example.com',
          subject: 'Order shipped',
          text: 'Your order <1> has shipped',
          from: '"Acme" <noreply@example.com>'
        });
      });

      test('sends from the address of the channel, or the sender of the message', async () => {
        channel = new EmailMessageChannel(
          config({ address: 'support@example.com' })
        );

        await channel.send({ to: 'a@example.com', subject: 'S', text: 'T' });
        await channel.send({
          to: 'a@example.com',
          from: '"Sales" <sales@example.com>',
          subject: 'S',
          text: 'T'
        });

        expect(
          mailer.sendEmail.mock.calls.map(([email]) => email.from)
        ).toEqual(['support@example.com', '"Sales" <sales@example.com>']);
      });

      test('derives the text of an email of HTML, and attaches its files', async () => {
        await channel.send({
          to: 'ana@example.com',
          subject: 'Invoice',
          html: '<p>Your <b>invoice</b></p>',
          media: [
            {
              content: Buffer.from('pdf'),
              filename: 'invoice.pdf',
              contentType: 'application/pdf'
            },
            { content: 'aGk=' }
          ],
          providerOptions: { tags: ['invoice'] }
        });

        expect(mailer.sendEmail).toHaveBeenCalledWith({
          to: 'ana@example.com',
          subject: 'Invoice',
          text: 'Your invoice',
          html: '<p>Your <b>invoice</b></p>',
          from: 'noreply@example.com',
          attachments: [
            {
              filename: 'invoice.pdf',
              content: Buffer.from('pdf').toString('base64'),
              encoding: 'base64',
              contentType: 'application/pdf'
            },
            { filename: 'file-2', content: 'aGk=', encoding: 'base64' }
          ],
          providerOptions: { tags: ['invoice'] }
        });
      });

      test('refuses an email without a subject, a body, or with a file given by a URL', async () => {
        const invalid = (reason: string) => ({
          code: ErrorCode.MessagingMessageInvalid,
          details: { channel: 'email', reason }
        });

        await expect(
          channel.send({ to: 'a@example.com', text: 'T' })
        ).rejects.toMatchObject(invalid('subject'));
        await expect(
          channel.send({ to: 'a@example.com', subject: 'S' })
        ).rejects.toMatchObject(invalid('content'));
        await expect(
          channel.send({
            to: 'a@example.com',
            subject: 'S',
            text: 'T',
            media: [{ url: 'https://files.example.com/a.pdf' }]
          })
        ).rejects.toMatchObject(invalid('media'));
        expect(mailer.sendEmail).not.toHaveBeenCalled();
      });

      test('reports an email the mailer failed to send', async () => {
        const cause = new MailerError(
          ErrorCode.MailerSendFailed,
          'Connection refused',
          { provider: 'smtp', subject: 'S' }
        );
        mailer.sendEmail.mockRejectedValueOnce(cause);

        await expect(
          channel.send({ to: 'a@example.com', subject: 'S', text: 'T' })
        ).rejects.toMatchObject({
          code: ErrorCode.MessagingSendFailed,
          message:
            "The mailer failed to send a message of the messaging channel 'email': Connection refused",
          details: {
            channel: 'email',
            driver: 'email',
            providerCode: 'MAILER_SEND_FAILED'
          },
          cause
        });

        // The code the server answered with, when the mailer tells it
        mailer.sendEmail.mockRejectedValueOnce(
          new MailerError(ErrorCode.MailerSendFailed, 'Mailbox unavailable', {
            provider: 'smtp',
            subject: 'S',
            status: 550,
            providerCode: 'EENVELOPE'
          })
        );
        await expect(
          channel.send({ to: 'a@example.com', subject: 'S', text: 'T' })
        ).rejects.toMatchObject({ details: { providerCode: 'EENVELOPE' } });

        mailer.sendEmail.mockRejectedValueOnce(new Error('offline'));

        await expect(
          channel.send({ to: 'a@example.com', subject: 'S', text: 'T' })
        ).rejects.toMatchObject({
          code: ErrorCode.MessagingSendFailed,
          details: { channel: 'email', driver: 'email' }
        });
      });
    });
  });
});
