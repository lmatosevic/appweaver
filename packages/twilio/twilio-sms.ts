import {
  ConfigurationError,
  createLogger,
  ErrorCode,
  errorMessage,
  HealthCheckResult,
  SmsError,
  SmsMessage,
  SmsSender
} from '@appweaver/common';
import { smsConfig } from '@appweaver/core';
import { twilioConfig } from './config';
import {
  createTwilioClient,
  isTwilioRestError,
  TwilioClient,
  twilioStatus
} from './twilio-client';

const logger = createLogger('sms');

/** Sends the text messages with the Messages resource of the Twilio API, through the Twilio SDK. */
export class TwilioSms extends SmsSender {
  /** @internal */
  private readonly _client: TwilioClient;

  /**
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` if the account SID or the auth token is missing, or neither a
   * sender nor a messaging service is configured.
   */
  constructor() {
    super();

    const { ACCOUNT_SID, AUTH_TOKEN, MESSAGING_SERVICE_SID } = twilioConfig;
    if (!ACCOUNT_SID || !AUTH_TOKEN) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        'The Twilio SMS sender needs the `sms.twilio.accountSid` and `sms.twilio.authToken` config (SMS_TWILIO_ACCOUNT_SID, SMS_TWILIO_AUTH_TOKEN), or disable it with SMS_PROVIDER=none'
      );
    }
    if (!smsConfig.SENDER && !MESSAGING_SERVICE_SID) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        'The Twilio SMS sender needs a sender number in the `sms.sender` config (SMS_SENDER), or a messaging service in `sms.twilio.messagingServiceSid` (SMS_TWILIO_MESSAGING_SERVICE_SID)'
      );
    }

    this._client = createClient(ACCOUNT_SID, AUTH_TOKEN);
  }

  /**
   * Sends a text message, from its own sender, the `sms.sender` config or the messaging service. The `providerOptions`
   * are the other parameters of the Messages resource the SDK knows, i.e. `{ statusCallback: 'https://...' }`, also
   * by the name of the API (`StatusCallback`).
   *
   * @throws {SmsError} `SMS_SEND_FAILED` if the request fails or Twilio rejects the message.
   */
  public async sendSms(message: SmsMessage): Promise<boolean> {
    const { to, text, providerOptions } = message;
    const messagingServiceSid = twilioConfig.MESSAGING_SERVICE_SID;
    // Without a messaging service, Twilio needs a sender
    const from =
      message.from ?? (messagingServiceSid ? undefined : smsConfig.SENDER);

    try {
      const { sid, status } = await this._client.messages.create({
        ...sdkOptions(providerOptions),
        to,
        body: text,
        ...(from ? { from } : {}),
        ...(messagingServiceSid ? { messagingServiceSid } : {})
      });
      logger.debug({ sid, status }, 'Twilio message accepted');
    } catch (e) {
      if (isTwilioRestError(e)) {
        throw new SmsError(
          ErrorCode.SmsSendFailed,
          `Twilio rejected the message: ${maskNumber(e.message, to)}`,
          { provider: 'twilio', status: e.status, providerCode: e.code }
        );
      }
      throw new SmsError(
        ErrorCode.SmsSendFailed,
        `Twilio request failed: ${errorMessage(e)}`,
        { provider: 'twilio' },
        { cause: e }
      );
    }

    return true;
  }

  /**
   * Checks the status of the Twilio platform on its status page, without a request to the account, so the probes cost
   * nothing. A major or critical outage reports the sender as down.
   */
  async checkHealth(): Promise<HealthCheckResult> {
    return twilioStatus();
  }
}

/** @throws {ConfigurationError} `CONFIGURATION_INVALID` for an account the SDK refuses, i.e. a SID not of an account. */
function createClient(accountSid: string, authToken: string): TwilioClient {
  try {
    return createTwilioClient({ accountSid, authToken });
  } catch (e) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `The Twilio SMS sender cannot use the \`sms.twilio.accountSid\` config (SMS_TWILIO_ACCOUNT_SID): ${errorMessage(e)}`
    );
  }
}

/** The options by the names of the SDK, which are the ones of the API with a lowercase first letter. */
function sdkOptions(
  options: Record<string, unknown> = {}
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(options).map(([key, value]) => [
      key.charAt(0).toLowerCase() + key.slice(1),
      value
    ])
  );
}

/** Masks the recipient number in an error message of Twilio, which is logged, i.e. `+385*******67`. */
function maskNumber(message: string, number: string): string {
  return number.length > 6
    ? message.replaceAll(
        number,
        `${number.slice(0, 4)}${'*'.repeat(number.length - 6)}${number.slice(-2)}`
      )
    : message;
}
