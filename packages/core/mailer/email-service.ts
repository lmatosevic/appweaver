import {
  ConfigurationError,
  Email,
  EmailAttachment,
  ErrorCode,
  createLogger,
  isAppweaverError,
  LIFECYCLE,
  Mailer,
  OnInit,
  Queue,
  QueueJob,
  TemplateEmail,
  TemplateEngine,
  MailerError,
  SpanKind,
  TemplateError,
  telemetryEnabled,
  withSpan
} from '@appweaver/common';
import { selectedProvider } from '../app/load-providers';
import { inject } from '../context';
import { JobErrorData, JobResults } from '../queue/job-results';
import { mailerConfig } from './mailer-config';
import { formatSender } from './utils/email-util';
import { htmlToText } from './utils/html-util';

const logger = createLogger('mailer');

export class EmailService implements OnInit {
  static [LIFECYCLE] = true;

  /** @internal */
  private readonly _mailer = inject(Mailer);
  /** @internal */
  private readonly _mailQueue = inject(Queue).get<Email, boolean>('email');
  /** @internal */
  private readonly _templateEngine = inject(TemplateEngine, false);
  /** @internal */
  private readonly _results = new JobResults(this._mailQueue, 'email', {
    toError: mailerError
  });

  constructor() {
    this._mailQueue.addWorker(this.processEmail.bind(this));
    this._mailQueue.onCompleted(this.onEmailSent.bind(this));
    this._mailQueue.onFailed(this.onEmailError.bind(this));
  }

  /**
   * Checks the default sender address, which the account emails are sent from.
   *
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` if the `mailer.senderAddress` config is not set.
   */
  public async onInit(): Promise<void> {
    if (!mailerConfig.SENDER_ADDRESS) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        'The mailer needs a default sender address, set the `mailer.senderAddress` config (MAILER_SENDER_ADDRESS) or disable the mailer with MAILER_PROVIDER=none'
      );
    }
  }

  /**
   * Sends an email by adding it to the mail queue for processing. A template email is rendered first, see
   * {@link renderTemplateEmail}.
   *
   * @param {Email | TemplateEmail} email - The email to send, or the template email to render and send.
   * @return A promise that resolves when the email is successfully added to the queue.
   * @throws {TemplateError} See {@link renderTemplateEmail}.
   * @throws {MailerError} `MAILER_SENDER_MISSING` if neither the email nor the config has a sender address.
   */
  public async sendEmail(email: Email | TemplateEmail): Promise<void> {
    const data = await this.toEmail(email);
    await this._mailQueue.sendJob(data);
    logger.debug(
      {
        subject: data.subject,
        template: 'template' in email ? email.template : undefined,
        recipients: [data.to].flat().length
      },
      'E-mail queued'
    );
  }

  /**
   * Sends bulk emails by queuing them for asynchronous processing. The template emails are rendered first, one that
   * fails to render or has no sender is logged and left out, the others are still queued.
   *
   * @param {(Email | TemplateEmail)[]} emails - The emails to send, or the template emails to render and send.
   * @return {Promise<void>} A promise that resolves when the bulk email jobs are successfully queued.
   */
  public async sendEmailBulk(emails: (Email | TemplateEmail)[]): Promise<void> {
    const results = await Promise.allSettled(
      emails.map((email) => this.toEmail(email))
    );

    const rendered: Email[] = [];
    results.forEach((result, i) => {
      if (result.status === 'fulfilled') {
        rendered.push(result.value);
      } else {
        const email = emails[i];
        const name = 'template' in email ? email.template : email.subject;
        logger.error(result.reason, `E-mail '${name}' could not be queued`);
      }
    });

    if (rendered.length) {
      await this._mailQueue.sendBulkJobs(rendered.map((e) => ({ data: e })));
      logger.debug({ count: rendered.length }, 'E-mails queued');
    }
  }

  /**
   * Sends bulk emails and waits for all of them to finish. A template email that fails to render is reported as a
   * failed result, the others are still sent.
   *
   * @param {(Email | TemplateEmail)[]} emails - The emails to send, or the template emails to render and send.
   * @return {Promise<{ success: boolean; error?: Error }[]>} A promise that resolves with an array of results, each
   * containing `success` and an optional `error`.
   */
  public async sendEmailBulkAndWait(
    emails: (Email | TemplateEmail)[]
  ): Promise<{ success: boolean; error?: Error }[]> {
    const results = await Promise.allSettled(
      emails.map((email) => this.sendEmailAndWait(email))
    );

    return results.map((result) =>
      result.status === 'fulfilled'
        ? { success: true }
        : { success: false, error: result.reason }
    );
  }

  /**
   * Sends an email and waits until it is sent, or failed after the retries of the queue, on whichever instance the
   * worker sending it runs. A template email is rendered first, see {@link renderTemplateEmail}.
   *
   * @param {Email | TemplateEmail} email - The email to send, or the template email to render and send.
   * @return A promise that resolves with `true` when the email is sent successfully, or rejects if sending fails.
   * @throws {TemplateError} See {@link renderTemplateEmail}.
   * @throws {MailerError} `MAILER_SENDER_MISSING` if neither the email nor the config has a sender address,
   * `MAILER_SEND_FAILED` if the provider rejects the email.
   */
  public async sendEmailAndWait(
    email: Email | TemplateEmail
  ): Promise<boolean> {
    const data = await this.toEmail(email);
    await this._results.wait((jobId) =>
      this._mailQueue.sendJob(data, undefined, { jobId })
    );
    return true;
  }

  /**
   * Renders the templates of an email into the email to send, which the send methods do for a template email
   * themselves. The `<template>.html` template renders the HTML body, `<template>.txt` the plain text body (derived
   * from the HTML body when missing), and `<template>.subject` the subject, unless one is given.
   *
   * @param {TemplateEmail} email - The recipient, template name, data and locale of the email.
   * @return {Promise<Email>} A promise that resolves to the rendered email.
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` if no template engine is loaded.
   * @throws {TemplateError} `TEMPLATE_NOT_FOUND` if the email has no `.html` or `.txt` template, or no subject,
   * `TEMPLATE_RENDER_FAILED` if a template fails to render.
   */
  public async renderTemplateEmail(email: TemplateEmail): Promise<Email> {
    const { template, data = {}, locale, ...envelope } = email;
    const engine = this._templateEngine;
    if (!engine) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `Email template '${template}' requires a template engine`
      );
    }

    const renderIfExists = async (name: string) =>
      (await engine.hasTemplate(name, locale))
        ? engine.render(name, data, { locale })
        : undefined;

    const [html, text, subject] = await Promise.all([
      renderIfExists(`${template}.html`),
      renderIfExists(`${template}.txt`),
      email.subject === undefined
        ? renderIfExists(`${template}.subject`)
        : email.subject
    ]);

    if (html === undefined && text === undefined) {
      throw new TemplateError(
        ErrorCode.TemplateNotFound,
        `Email template '${template}' has no '.html' or '.txt' template`,
        { template: `${template}.html`, locale }
      );
    }
    if (subject === undefined) {
      throw new TemplateError(
        ErrorCode.TemplateNotFound,
        `Email template '${template}' has no '.subject' template`,
        { template: `${template}.subject`, locale }
      );
    }

    return {
      ...envelope,
      subject: subject.replace(/\s+/g, ' ').trim(),
      text: text ?? htmlToText(html!),
      html
    };
  }

  /** @internal */
  private async toEmail(email: Email | TemplateEmail): Promise<Email> {
    const rendered =
      'template' in email ? await this.renderTemplateEmail(email) : email;
    return {
      ...rendered,
      from: formatSender(rendered.from),
      ...(rendered.attachments
        ? { attachments: rendered.attachments.map(toQueued) }
        : {})
    };
  }

  /** @internal */
  private async processEmail(job: QueueJob<Email, boolean>): Promise<boolean> {
    try {
      if (!telemetryEnabled('mailer')) {
        return await this._mailer.sendEmail(job.data);
      }
      return await withSpan(
        'mailer send',
        {
          kind: SpanKind.CLIENT,
          attributes: {
            'appweaver.mailer.provider': this._mailer.constructor.name,
            'appweaver.mailer.recipients': [job.data.to].flat().length
          }
        },
        () => this._mailer.sendEmail(job.data)
      );
    } catch (e) {
      // Also of a driver package with its own copy of the common package
      if (isAppweaverError(e) && e.module === 'mailer') {
        throw e;
      }
      throw new MailerError(
        ErrorCode.MailerSendFailed,
        `E-mail '${job.data.subject}' sending failed`,
        {
          provider: selectedProvider(Mailer) ?? this._mailer.constructor.name,
          subject: job.data.subject
        },
        { cause: e }
      );
    }
  }

  /** @internal */
  private onEmailSent(job: QueueJob<Email, boolean>): void {
    logger.debug(
      { jobId: job.id, subject: job.data.subject },
      'E-mail sent successfully'
    );
  }

  /** @internal */
  private onEmailError(
    job: QueueJob<Email, boolean> | undefined,
    error: Error
  ): void {
    logger.error(error, `E-mail '${job?.data.subject}' sending failed`);
  }
}

/** A buffer does not survive the JSON of a queue, so it is sent as a base64 string. */
function toQueued(attachment: EmailAttachment): EmailAttachment {
  const { content } = attachment;
  return typeof content === 'string'
    ? attachment
    : {
        ...attachment,
        content: Buffer.from(content).toString('base64'),
        encoding: 'base64'
      };
}

/** Creates the error of a failed email job, published by the instance that ran it. */
function mailerError(data: JobErrorData): MailerError {
  const code = data.code?.startsWith('MAILER_')
    ? data.code
    : ErrorCode.MailerSendFailed;
  return new MailerError(
    code as ErrorCode.MailerSendFailed,
    data.message,
    (data.details ?? {
      provider: ''
    }) as MailerError<ErrorCode.MailerSendFailed>['details']
  );
}
