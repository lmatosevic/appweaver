import {
  ConfigurationError,
  ErrorCode,
  errorMessage,
  HealthCheckResult,
  MessageChannel,
  MessageChannelCapability,
  MessageChannelConfig,
  MessageSendResult,
  MessagingError,
  OutboundMessage,
  SmsSender
} from '@appweaver/common';
import { inject, smsConfig } from '@appweaver/core';
import { providerCodeOf } from '../utils/message-util';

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

  public validate(message: OutboundMessage): void {
    if (!message.text) {
      throw this.invalid('content', 'a text message needs a text');
    }
    if (message.media?.length) {
      throw this.invalid(
        'media',
        'the SMS sender sends no files, use a channel of a driver that does'
      );
    }
  }

  /** Sends the text of the message, the `providerOptions` being the ones of the SMS sender. */
  public async send(message: OutboundMessage): Promise<MessageSendResult> {
    this.validate(message);
    const { name } = this.config;
    const from = message.from ?? this.config.address ?? smsConfig.SENDER;

    try {
      await this._sender.sendSms({
        to: message.to,
        text: message.text!,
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
          providerCode: providerCodeOf(e)
        },
        { cause: e }
      );
    }
    return { status: 'sent' };
  }
}
