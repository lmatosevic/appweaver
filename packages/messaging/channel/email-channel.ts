import {
  ConfigurationError,
  Email,
  EmailAttachment,
  ErrorCode,
  errorMessage,
  HealthCheckResult,
  isAppweaverError,
  Mailer,
  MessageChannel,
  MessageChannelCapability,
  MessageChannelConfig,
  MessageSendResult,
  MessagingError,
  OutboundMessage
} from '@appweaver/common';
import { completeEmail, htmlToText, inject } from '@appweaver/core';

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

  /**
   * Sends the message as an email: its `subject` is required, its text is the one of its HTML body when missing, and
   * its files with a content are attached. The `providerOptions` are the ones of the mailer.
   */
  public async send(message: OutboundMessage): Promise<MessageSendResult> {
    const { name } = this.config;
    const invalid = (reason: string, text: string) =>
      new MessagingError(
        ErrorCode.MessagingMessageInvalid,
        `Invalid message of the messaging channel '${name}': ${text}`,
        { channel: name, reason }
      );
    if (!message.subject) {
      throw invalid('subject', 'an email needs a subject');
    }
    const text =
      message.text ?? (message.html ? htmlToText(message.html) : undefined);
    if (text === undefined) {
      throw invalid('content', 'an email needs a text or an HTML body');
    }
    const attachments = (message.media ?? []).map(
      ({ content, filename, contentType }, index): EmailAttachment => {
        if (content === undefined) {
          throw invalid(
            'media',
            'a file of an email is given by its content, not by a URL'
          );
        }
        return {
          filename: filename ?? `file-${index + 1}`,
          content: Buffer.isBuffer(content)
            ? content.toString('base64')
            : content,
          encoding: 'base64',
          ...(contentType ? { contentType } : {})
        };
      }
    );
    const from = message.from ?? this.config.address;
    const email: Email = {
      to: message.to,
      subject: message.subject,
      text,
      ...(message.html ? { html: message.html } : {}),
      ...(from ? { from } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(message.providerOptions
        ? { providerOptions: message.providerOptions }
        : {})
    };

    try {
      await this._mailer.sendEmail(completeEmail(email));
    } catch (e) {
      throw new MessagingError(
        ErrorCode.MessagingSendFailed,
        `The mailer failed to send a message of the messaging channel '${name}': ${errorMessage(e)}`,
        {
          channel: name,
          driver: this.config.driver,
          ...(isAppweaverError(e) ? { providerCode: e.code } : {})
        },
        { cause: e }
      );
    }
    return { status: 'sent' };
  }
}
