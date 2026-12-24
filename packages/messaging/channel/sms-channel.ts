import {
  ConfigurationError,
  ErrorCode,
  errorMessage,
  HealthCheckResult,
  isAppweaverError,
  MessageChannel,
  MessageChannelCapability,
  MessageChannelConfig,
  MessageSendResult,
  MessagingError,
  OutboundMessage,
  SmsSender
} from '@appweaver/common';
import { inject, smsConfig } from '@appweaver/core';

/**
 * The built-in `sms` driver: sends a message as a text message through the `SmsSender` of the application, so a text
 * message is sent like a message of any other channel. Its sender is the `address` of the channel, the `sms.sender`
 * config by default. It only sends: the text messages are received by a channel of the `twilio` driver.
 */
export class SmsMessageChannel extends MessageChannel {
  readonly capabilities: readonly MessageChannelCapability[] = ['send'];

  /** @internal */
  private readonly _sender: SmsSender;

  /**
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` without an SMS sender.
   */
  constructor(config: MessageChannelConfig) {
    super(config);
    const sender = inject(SmsSender, false);
    if (!sender) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `The messaging channel '${config.name}' sends text messages through the SMS sender, which has no provider (SMS_PROVIDER)`
      );
    }
    this._sender = sender;
  }

  public checkHealth(): Promise<HealthCheckResult> {
    return this._sender.checkHealth();
  }

  /** Sends the text of the message, the `providerOptions` being the ones of the SMS sender. */
  public async send(message: OutboundMessage): Promise<MessageSendResult> {
    const { name } = this.config;
    if (!message.text) {
      throw new MessagingError(
        ErrorCode.MessagingMessageInvalid,
        `Invalid message of the messaging channel '${name}': a text message needs a text`,
        { channel: name, reason: 'content' }
      );
    }
    const from = message.from ?? this.config.address ?? smsConfig.SENDER;

    try {
      await this._sender.sendSms({
        to: message.to,
        text: message.text,
        ...(from ? { from } : {}),
        ...(message.providerOptions
          ? { providerOptions: message.providerOptions }
          : {})
      });
    } catch (e) {
      throw new MessagingError(
        ErrorCode.MessagingSendFailed,
        `The SMS sender failed to send a message of the messaging channel '${name}': ${errorMessage(e)}`,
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
