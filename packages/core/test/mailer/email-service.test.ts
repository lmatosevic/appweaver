import {
  configOverrides,
  ErrorCode,
  createLogger,
  Mailer,
  MailerError,
  Queue,
  SpanKind,
  SpanStatusCode,
  TemplateEngine
} from '@appweaver/common';
import { recordTelemetry, TelemetryRecorder } from '@appweaver/testing';
import { context } from '../../context';
import { define } from '../../context/dependency-injection';
import { EmailService } from '../../mailer';
import { resetContext } from '../fixtures/context-fixture';

const logger = createLogger('mailer');

const sender = 'shop@test.com';
const senderless = { to: 'user@test.com', subject: 'Welcome', text: 'Hi' };
const email = { ...senderless, from: sender };

describe('email-service', () => {
  let mailer: { sendEmail: jest.Mock };
  let processor: Record<string, jest.Mock>;
  let worker: (job: any) => Promise<boolean>;
  let completed: (job: any) => Promise<void>;
  let failed: (job: any, error: Error) => Promise<void>;

  /** The ID the service sent the job of the given call with. */
  const jobIdOf = (call = 0) => processor.sendJob.mock.calls[call][2].jobId;
  let service: EmailService;

  beforeEach(() => {
    resetContext();
    let jobId = 0;
    mailer = { sendEmail: jest.fn(async () => true) };
    // Captures the handlers the service registers, so a test fires them itself
    const onCompleted: ((...args: any[]) => unknown)[] = [];
    const onFailed: ((...args: any[]) => unknown)[] = [];
    completed = async (job) => {
      await Promise.all(onCompleted.map((fn) => fn(job, true)));
    };
    failed = async (job, error) => {
      await Promise.all(onFailed.map((fn) => fn(job, error)));
    };
    processor = {
      addWorker: jest.fn((fn) => (worker = fn)),
      onCompleted: jest.fn((fn) => onCompleted.push(fn)),
      onFailed: jest.fn((fn) => onFailed.push(fn)),
      willRetry: jest.fn(() => false),
      sendJob: jest.fn(async (data, _name, options) => ({
        id: options?.jobId ?? String(++jobId),
        data
      })),
      sendBulkJobs: jest.fn()
    };
    define(mailer, Mailer);
    define({ get: () => processor }, Queue);
    jest.spyOn(logger, 'error').mockImplementation();
    configOverrides.MAILER_SENDER_ADDRESS = sender;
    service = new EmailService();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete configOverrides.MAILER_SENDER_ADDRESS;
  });

  afterAll(() => {
    resetContext();
  });

  describe('onInit', () => {
    test('starts with a sender address', async () => {
      await expect(service.onInit()).resolves.toBeUndefined();
    });

    test('fails to start without a sender address', async () => {
      delete configOverrides.MAILER_SENDER_ADDRESS;

      await expect(service.onInit()).rejects.toMatchObject({
        code: ErrorCode.ConfigurationInvalid
      });
    });
  });

  describe('sendEmail', () => {
    test('queues the email', async () => {
      await service.sendEmail(email);

      expect(processor.sendJob).toHaveBeenCalledWith(email);
    });

    test('queues the email with the sender of the config', async () => {
      await service.sendEmail({
        ...senderless,
        from: { name: 'Jane via Shop' }
      });

      expect(processor.sendJob).toHaveBeenCalledWith({
        ...email,
        from: `"Jane via Shop" <${sender}>`
      });
    });

    test('rejects an email without a sender address', async () => {
      delete configOverrides.MAILER_SENDER_ADDRESS;

      await expect(service.sendEmail(senderless)).rejects.toMatchObject({
        code: ErrorCode.MailerSenderMissing
      });
      expect(processor.sendJob).not.toHaveBeenCalled();
    });
  });

  describe('attachments', () => {
    test('queues a buffer as a base64 string, which survives the JSON of a queue', async () => {
      const content = Buffer.from([0x25, 0x50, 0x44, 0x46, 0xff]);

      await service.sendEmail({
        ...email,
        attachments: [
          { filename: 'invoice.pdf', content },
          { filename: 'note.txt', content: 'Hi' }
        ]
      });

      const [data] = processor.sendJob.mock.calls[0];
      expect(JSON.parse(JSON.stringify(data)).attachments).toEqual([
        {
          filename: 'invoice.pdf',
          content: content.toString('base64'),
          encoding: 'base64'
        },
        { filename: 'note.txt', content: 'Hi' }
      ]);
    });
  });

  describe('sendEmailBulk', () => {
    test('queues every email as a job', async () => {
      await service.sendEmailBulk([email, email]);

      expect(processor.sendBulkJobs).toHaveBeenCalledWith([
        { data: email },
        { data: email }
      ]);
    });
  });

  describe('processing', () => {
    test('sends the queued email with the mailer', async () => {
      expect(await worker({ id: '1', data: email })).toBe(true);
      expect(mailer.sendEmail).toHaveBeenCalledWith(email);
    });

    test('keeps the error of the driver', async () => {
      const error = new MailerError(ErrorCode.MailerSendFailed, 'Rejected', {
        provider: 'smtp',
        status: 550
      });
      mailer.sendEmail.mockRejectedValueOnce(error);

      await expect(worker({ id: '1', data: email })).rejects.toBe(error);
    });

    test('keeps the mailer error of a driver with its own copy of the errors', async () => {
      const error = Object.assign(new Error('Rejected'), {
        code: ErrorCode.MailerSendFailed,
        module: 'mailer',
        details: { provider: 'postmark', status: 422 }
      });
      mailer.sendEmail.mockRejectedValueOnce(error);

      await expect(worker({ id: '1', data: email })).rejects.toBe(error);
    });

    test('wraps another error of the driver in a mailer error', async () => {
      const cause = new Error('SMTP down');
      mailer.sendEmail.mockRejectedValueOnce(cause);

      await expect(worker({ id: '1', data: email })).rejects.toMatchObject({
        code: ErrorCode.MailerSendFailed,
        details: { provider: 'Object', subject: 'Welcome' },
        cause
      });
    });

    test('names the selected provider in the error', async () => {
      context.modules.providers.set(Mailer.name, 'smtp');
      mailer.sendEmail.mockRejectedValueOnce(new Error('SMTP down'));

      await expect(worker({ id: '1', data: email })).rejects.toMatchObject({
        details: { provider: 'smtp' }
      });
    });
  });

  describe('sendEmailAndWait', () => {
    test('resolves once the job of the email completes', async () => {
      const sent = service.sendEmailAndWait(email);
      await new Promise(setImmediate);

      await completed({ id: jobIdOf(), data: email });

      await expect(sent).resolves.toBe(true);
    });

    test('rejects with the error of the failed job', async () => {
      const sent = service.sendEmailAndWait(email);
      await new Promise(setImmediate);

      await failed({ id: jobIdOf(), data: email }, new Error('rejected'));

      await expect(sent).rejects.toMatchObject({
        code: ErrorCode.MailerSendFailed,
        message: 'rejected'
      });
    });

    test('keeps the code of a mailer error', async () => {
      const sent = service.sendEmailAndWait(email);
      await new Promise(setImmediate);

      await failed(
        { id: jobIdOf(), data: email },
        new MailerError(ErrorCode.MailerSenderMissing, 'No sender')
      );

      await expect(sent).rejects.toMatchObject({
        code: ErrorCode.MailerSenderMissing
      });
    });
  });

  describe('sendEmailBulkAndWait', () => {
    test('reports the result of every email', async () => {
      const sent = service.sendEmailBulkAndWait([email, email]);
      await new Promise(setImmediate);

      await completed({ id: jobIdOf(0), data: email });
      await failed({ id: jobIdOf(1), data: email }, new Error('rejected'));

      expect(await sent).toEqual([
        { success: true },
        {
          success: false,
          error: expect.objectContaining({ message: 'rejected' })
        }
      ]);
    });
  });

  describe('renderTemplateEmail', () => {
    let templates: Record<string, string>;
    let engine: { hasTemplate: jest.Mock; render: jest.Mock };

    beforeEach(() => {
      templates = {
        'emails/welcome.html': '<p>Hi <a href="https://app.test">there</a></p>',
        'emails/welcome.txt': 'Hi there',
        'emails/welcome.subject': '  Welcome\n aboard '
      };
      engine = {
        hasTemplate: jest.fn(async (name: string) => name in templates),
        render: jest.fn(async (name: string) => templates[name])
      };
      define(engine, TemplateEngine as any);
      service = new EmailService();
    });

    test('renders the body and subject templates in the locale', async () => {
      const rendered = await service.renderTemplateEmail({
        to: 'user@test.com',
        template: 'emails/welcome',
        data: { name: 'Ana' },
        locale: 'de',
        attachments: [{ filename: 'a.txt', content: 'a' }]
      });

      expect(rendered).toEqual({
        to: 'user@test.com',
        subject: 'Welcome aboard',
        html: templates['emails/welcome.html'],
        text: 'Hi there',
        attachments: [{ filename: 'a.txt', content: 'a' }]
      });
      expect(engine.render).toHaveBeenCalledWith(
        'emails/welcome.html',
        { name: 'Ana' },
        { locale: 'de' }
      );
      expect(engine.hasTemplate).toHaveBeenCalledWith(
        'emails/welcome.txt',
        'de'
      );
    });

    test('derives the text body from the HTML body', async () => {
      delete templates['emails/welcome.txt'];

      const rendered = await service.renderTemplateEmail({
        to: 'user@test.com',
        template: 'emails/welcome'
      });

      expect(rendered.text).toBe('Hi there (https://app.test)');
    });

    test('sends a text email without the HTML template', async () => {
      delete templates['emails/welcome.html'];

      const rendered = await service.renderTemplateEmail({
        to: 'user@test.com',
        template: 'emails/welcome'
      });

      expect(rendered.html).toBeUndefined();
      expect(rendered.text).toBe('Hi there');
    });

    test('uses the given subject over the subject template', async () => {
      const rendered = await service.renderTemplateEmail({
        to: 'user@test.com',
        template: 'emails/welcome',
        subject: 'Custom'
      });

      expect(rendered.subject).toBe('Custom');
      expect(engine.hasTemplate).not.toHaveBeenCalledWith(
        'emails/welcome.subject',
        undefined
      );
    });

    test('rejects an email without a body template', async () => {
      await expect(
        service.renderTemplateEmail({ to: 'a@test.com', template: 'emails/x' })
      ).rejects.toMatchObject({
        code: ErrorCode.TemplateNotFound,
        details: { template: 'emails/x.html' }
      });
    });

    test('rejects an email without a subject', async () => {
      delete templates['emails/welcome.subject'];

      await expect(
        service.renderTemplateEmail({
          to: 'a@test.com',
          template: 'emails/welcome'
        })
      ).rejects.toMatchObject({
        code: ErrorCode.TemplateNotFound,
        details: { template: 'emails/welcome.subject' }
      });
    });
  });

  describe('without a template engine', () => {
    test('rejects a template email', async () => {
      await expect(
        service.sendEmail({ to: 'user@test.com', template: 'emails/welcome' })
      ).rejects.toMatchObject({ code: ErrorCode.ConfigurationInvalid });
      expect(processor.sendJob).not.toHaveBeenCalled();
    });

    test('sends a plain email', async () => {
      await service.sendEmail(email);

      expect(processor.sendJob).toHaveBeenCalledWith(email);
    });
  });

  describe('with template emails', () => {
    const rendered = {
      to: 'user@test.com',
      from: sender,
      subject: 'Welcome',
      text: 'Hi',
      html: undefined,
      attachments: undefined
    };
    const templateEmail = { to: 'user@test.com', template: 'emails/welcome' };

    beforeEach(() => {
      define(
        {
          hasTemplate: async (name: string) =>
            name.startsWith('emails/welcome') && !name.endsWith('.html'),
          render: async (name: string) =>
            name.endsWith('.subject') ? 'Welcome' : 'Hi'
        },
        TemplateEngine as any
      );
      service = new EmailService();
    });

    test('sendEmail queues the rendered email', async () => {
      await service.sendEmail(templateEmail);

      expect(processor.sendJob).toHaveBeenCalledWith(rendered);
    });

    test('sendEmailBulk renders the template emails beside the plain ones', async () => {
      await service.sendEmailBulk([templateEmail, email]);

      expect(processor.sendBulkJobs).toHaveBeenCalledWith([
        { data: rendered },
        { data: email }
      ]);
    });

    test('sendEmailBulk logs an email failing to render and queues the others', async () => {
      await service.sendEmailBulk([
        email,
        { to: 'user@test.com', template: 'emails/missing' },
        templateEmail
      ]);

      expect(processor.sendBulkJobs).toHaveBeenCalledWith([
        { data: email },
        { data: rendered }
      ]);
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ code: ErrorCode.TemplateNotFound }),
        "E-mail 'emails/missing' could not be queued"
      );
    });

    test('sendEmailBulk queues nothing when no email renders', async () => {
      await service.sendEmailBulk([
        { to: 'user@test.com', template: 'emails/missing' }
      ]);

      expect(processor.sendBulkJobs).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledTimes(1);
    });

    test('sendEmailAndWait waits for the rendered email', async () => {
      const sent = service.sendEmailAndWait(templateEmail);
      await new Promise(setImmediate);

      expect(processor.sendJob).toHaveBeenCalledWith(
        rendered,
        undefined,
        expect.objectContaining({ jobId: expect.any(String) })
      );
      await completed({ id: jobIdOf(), data: rendered });
      await expect(sent).resolves.toBe(true);
    });

    test('sendEmailBulkAndWait reports an email failing to render', async () => {
      const sent = service.sendEmailBulkAndWait([
        templateEmail,
        { to: 'user@test.com', template: 'emails/missing' }
      ]);
      await new Promise(setImmediate);

      await completed({ id: jobIdOf(), data: rendered });

      expect(await sent).toEqual([
        { success: true },
        {
          success: false,
          error: expect.objectContaining({ code: ErrorCode.TemplateNotFound })
        }
      ]);
    });
  });

  describe('telemetry', () => {
    let telemetry: TelemetryRecorder;

    beforeEach(() => {
      telemetry = recordTelemetry();
    });

    afterEach(async () => {
      await telemetry.stop();
      delete configOverrides.TELEMETRY_INSTRUMENTATIONS_MAILER;
    });

    test('sends an email in a client span', async () => {
      await worker({
        id: '1',
        data: { ...email, to: ['a@test.com', 'b@test.com'] }
      });

      const span = telemetry.span('mailer send');
      expect(span.kind).toBe(SpanKind.CLIENT);
      expect(span.attributes).toEqual({
        'appweaver.mailer.provider': 'Object',
        'appweaver.mailer.recipients': 2
      });
    });

    test('fails the span of an email that is not sent', async () => {
      mailer.sendEmail.mockRejectedValue(new Error('connection refused'));

      await expect(worker({ id: '1', data: email })).rejects.toMatchObject({
        code: ErrorCode.MailerSendFailed
      });

      expect(telemetry.span('mailer send').status.code).toBe(
        SpanStatusCode.ERROR
      );
    });

    test('sends without a span with the instrumentation off', async () => {
      configOverrides.TELEMETRY_INSTRUMENTATIONS_MAILER = false;

      expect(await worker({ id: '1', data: email })).toBe(true);
      expect(telemetry.spans()).toHaveLength(0);
    });
  });
});
