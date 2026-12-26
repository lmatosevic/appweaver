import {
  ConfigurationError,
  Email,
  EmailAttachment,
  ErrorCode,
  errorMessage,
  HealthCheckResult,
  Mailer,
  MessageChannel,
  MessageChannelCapability,
  MessageChannelConfig,
  MessageSendResult,
  MessagingError,
  OutboundMessage
} from '@appweaver/common';
import { formatSender, htmlToText, inject } from '@appweaver/core';
import { providerCodeOf } from '../utils/message-util';

/**
 * The built-in `email` driver: sends a message as an email through the `Mailer` of the application, so an email is
 * sent like a message of any other channel. Its sender is the `address` of the channel, the `mailer.senderAddress`
 * config by default. It only sends: the emails are received by a channel of the `imap` driver.
 */
export class EmailMessageChannel extends MessageChannel {
  readonly capabilities: readonly MessageChannelCapability[] = ['send'];

  /** @internal */
  private readonly _mailer: Mailer;

  /**
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` without a mailer.
   */
  constructor(config: MessageChannelConfig) {
    super(config);
    const mailer = inject(Mailer, false);
    if (!mailer) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `The messaging channel '${config.name}' sends emails through the mailer, which has no provider (MAILER_PROVIDER)`
      );
    }
    this._mailer = mailer;
  }

  public checkHealth(): Promise<HealthCheckResult> {
    return this._mailer.checkHealth();
  }

  public validate(message: OutboundMessage): void {
    if (!message.subject) {
      throw this.invalid('subject', 'an email needs a subject');
    }
    if (message.text === undefined && !message.html) {
      throw this.invalid('content', 'an email needs a text or an HTML body');
    }
    if (message.media?.some(({ content }) => content === undefined)) {
      throw this.invalid(
        'media',
        'a file of an email is given by its content, not by a URL'
      );
    }
  }

  /**
   * Sends the message as an email: its `subject` is required, its text is the one of its HTML body when missing, and
   * its files with a content are attached. The `providerOptions` are the ones of the mailer.
   */
  public async send(message: OutboundMessage): Promise<MessageSendResult> {
    this.validate(message);
    const { name } = this.config;
    const attachments = (message.media ?? []).map(
      ({ content, filename, contentType }, index): EmailAttachment => ({
        filename: filename ?? `file-${index + 1}`,
        content: Buffer.isBuffer(content)
          ? content.toString('base64')
          : content!,
        encoding: 'base64',
        ...(contentType ? { contentType } : {})
      })
    );
    const from = message.from ?? this.config.address;
    const email: Email = {
      to: message.to,
      subject: message.subject!,
      text: message.text ?? htmlToText(message.html!),
      ...(message.html ? { html: message.html } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(message.providerOptions
        ? { providerOptions: message.providerOptions }
        : {})
    };

    try {
      // Like an email of `EmailService`: the mailer completes its body
      await this._mailer.sendEmail({ ...email, from: formatSender(from) });
    } catch (e) {
      throw new MessagingError(
        ErrorCode.MessagingSendFailed,
        `The mailer failed to send a message of the messaging channel '${name}': ${errorMessage(e)}`,
        {
          channel: name,
          driver: this.config.driver,
          providerCode: providerCodeOf(e)
        },
        { cause: e }
      );
    }
    return { status: 'sent' };
  }
}
