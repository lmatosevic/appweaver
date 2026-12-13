import net from 'node:net';
import { createTransport } from 'nodemailer';
import { configOverrides, ErrorCode, MailerError } from '@appweaver/common';
import { testMailerContract } from '@appweaver/testing';

const sendMail = jest.fn();
const verify = jest.fn();

jest.mock('nodemailer', () => ({
  createTransport: jest.fn(() => ({ sendMail, verify }))
}));

import { SmtpMailer } from '../smtp-mailer';

const email = { to: 'jane@example.com', subject: 'Welcome', text: 'Hello' };

/** Starts an SMTP server advertising AUTH and accepting any message, recording the commands it receives. */
async function startSmtpServer(): Promise<{
  port: number;
  commands: string[];
  messages: string[];
  close: () => Promise<void>;
}> {
  const commands: string[] = [];
  const messages: string[] = [];
  const server = net.createServer((socket) => {
    let buffer = '';
    let data: string | undefined;
    socket.write('220 localhost ESMTP\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      let end: number;
      while ((end = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (data !== undefined) {
          if (line === '.') {
            messages.push(data);
            data = undefined;
            socket.write('250 OK\r\n');
          } else {
            data += `${line}\n`;
          }
          continue;
        }
        commands.push(line);
        const command = line.split(' ')[0].toUpperCase();
        if (command === 'EHLO') {
          socket.write('250-localhost\r\n250 AUTH PLAIN LOGIN\r\n');
        } else if (command === 'AUTH') {
          socket.write('235 Authenticated\r\n');
        } else if (command === 'DATA') {
          data = '';
          socket.write('354 Go ahead\r\n');
        } else if (command === 'QUIT') {
          socket.end('221 Bye\r\n');
        } else {
          socket.write('250 OK\r\n');
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as net.AddressInfo).port,
    commands,
    messages,
    close: () => new Promise((resolve) => server.close(() => resolve()))
  };
}

describe('smtp-mailer', () => {
  beforeEach(() => {
    configOverrides.MAILER_SENDER_ADDRESS = 'shop@example.com';
    sendMail.mockReset().mockResolvedValue({ messageId: '<1@example.com>' });
    verify.mockReset().mockResolvedValue(true);
  });

  afterEach(() => {
    delete configOverrides.MAILER_SENDER_ADDRESS;
  });

  testMailerContract('SmtpMailer', () => new SmtpMailer());

  describe('sendEmail', () => {
    test('sends the email with its sender, HTML body and provider options', async () => {
      await new SmtpMailer().sendEmail({
        ...email,
        providerOptions: { priority: 'high' }
      });

      expect(sendMail).toHaveBeenCalledWith({
        ...email,
        priority: 'high',
        from: 'shop@example.com',
        html: expect.stringContaining('Hello')
      });
    });

    test('wraps a rejected email in a mailer error naming the provider', async () => {
      const cause = Object.assign(new Error('Mailbox unavailable'), {
        responseCode: 550,
        code: 'EENVELOPE'
      });
      sendMail.mockRejectedValue(cause);

      const error = await new SmtpMailer().sendEmail(email).catch((e) => e);

      expect(error).toBeInstanceOf(MailerError);
      expect(error).toMatchObject({
        code: ErrorCode.MailerSendFailed,
        message: 'SMTP server rejected the email: Mailbox unavailable',
        details: {
          provider: 'smtp',
          subject: 'Welcome',
          status: 550,
          providerCode: 'EENVELOPE'
        },
        cause
      });
    });

    test('wraps a failed connection in a mailer error', async () => {
      sendMail.mockRejectedValue(
        Object.assign(new Error('connect ECONNREFUSED'), { code: 'ESOCKET' })
      );

      await expect(new SmtpMailer().sendEmail(email)).rejects.toMatchObject({
        code: ErrorCode.MailerSendFailed,
        message: 'SMTP request failed: connect ECONNREFUSED',
        details: { provider: 'smtp', providerCode: 'ESOCKET' }
      });
    });

    test('fails without a sender before connecting', async () => {
      delete configOverrides.MAILER_SENDER_ADDRESS;

      await expect(new SmtpMailer().sendEmail(email)).rejects.toMatchObject({
        code: ErrorCode.MailerSenderMissing
      });
      expect(sendMail).not.toHaveBeenCalled();
    });
  });

  describe('SMTP connection', () => {
    let server: Awaited<ReturnType<typeof startSmtpServer>>;

    beforeEach(async () => {
      server = await startSmtpServer();
      Object.assign(configOverrides, {
        MAILER_SMTP_HOST: '127.0.0.1',
        MAILER_SMTP_PORT: server.port
      });
      // The real transport, sending to the server
      jest
        .mocked(createTransport)
        .mockImplementationOnce(
          jest.requireActual('nodemailer').createTransport
        );
    });

    afterEach(async () => {
      delete configOverrides.MAILER_SMTP_HOST;
      delete configOverrides.MAILER_SMTP_PORT;
      delete configOverrides.MAILER_SMTP_USER;
      delete configOverrides.MAILER_SMTP_PASSWORD;
      await server.close();
    });

    test('sends without logging in when no user is configured', async () => {
      await expect(new SmtpMailer().sendEmail(email)).resolves.toBe(true);

      expect(server.commands.some((c) => c.startsWith('AUTH'))).toBe(false);
      expect(server.messages).toHaveLength(1);
    });

    test('logs in with the configured user', async () => {
      Object.assign(configOverrides, {
        MAILER_SMTP_USER: 'shop',
        MAILER_SMTP_PASSWORD: 'secret'
      });

      await expect(new SmtpMailer().sendEmail(email)).resolves.toBe(true);

      expect(server.commands).toContain(
        `AUTH PLAIN ${Buffer.from('\0shop\0secret').toString('base64')}`
      );
    });

    test('never reads the content of an email from a file or a URL', async () => {
      // An email object built from untrusted JSON
      const untrusted = JSON.parse(
        '{"attachments":[{"filename":"passwd","path":"/etc/passwd"}]}'
      );

      await expect(
        new SmtpMailer().sendEmail({ ...email, ...untrusted })
      ).rejects.toMatchObject({
        code: ErrorCode.MailerSendFailed,
        message: expect.stringContaining('File access rejected')
      });
      expect(server.messages).toHaveLength(0);
    });
  });

  describe('checkHealth', () => {
    test('reports the error of the connection', async () => {
      verify.mockRejectedValue(new Error('ECONNREFUSED'));

      await expect(new SmtpMailer().checkHealth()).resolves.toEqual({
        success: false,
        message: 'ECONNREFUSED'
      });
    });
  });
});
