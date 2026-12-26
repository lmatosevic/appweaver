import {
  configOverrides,
  ErrorCode,
  MessageChannelConfig,
  SmsMessage,
  SmsError,
  SmsSender
} from '@appweaver/common';
import { define } from '@appweaver/core';
import { resetContext, testMessageChannelContract } from '@appweaver/testing';
import { SmsMessageChannel } from '../../channel/sms-channel';

const config = (
  overrides: Partial<MessageChannelConfig> = {}
): MessageChannelConfig => ({
  name: 'sms',
  driver: 'sms',
  timeout: 1000,
  options: {},
  ...overrides
});

function useSender() {
  resetContext();
  const sender = {
    sendSms: jest.fn(async (_sms: SmsMessage) => true),
    checkHealth: jest.fn(async () => ({ success: true }))
  };
  define(sender, SmsSender as never);
  return sender;
}

testMessageChannelContract(
  'SmsMessageChannel',
  () => {
    useSender();
    return new SmsMessageChannel(config());
  },
  { outbound: { to: '+385911234567', text: 'Hi' } }
);

describe('sms-channel', () => {
  let sender: ReturnType<typeof useSender>;
  let channel: SmsMessageChannel;

  beforeEach(() => {
    sender = useSender();
    channel = new SmsMessageChannel(config());
  });

  afterEach(() => {
    delete configOverrides.SMS_SENDER;
  });

  afterAll(() => {
    resetContext();
  });

  describe('SmsMessageChannel', () => {
    test('needs an SMS sender', () => {
      resetContext();

      expect(() => new SmsMessageChannel(config({ name: 'alerts' }))).toThrow(
        expect.objectContaining({
          code: ErrorCode.ConfigurationInvalid,
          message:
            "The messaging channel 'alerts' sends text messages through the SMS sender, which has no provider (SMS_PROVIDER)"
        })
      );
    });

    test('only sends, and reports the health of the SMS sender', async () => {
      expect(channel.capabilities).toEqual(['send']);
      await expect(channel.checkHealth()).resolves.toEqual({ success: true });
      expect(sender.checkHealth).toHaveBeenCalled();
    });

    describe('send', () => {
      test('sends a text message, from the default sender of the driver', async () => {
        await expect(
          channel.send({ to: '+385911234567', text: 'Code: 123456' })
        ).resolves.toEqual({ status: 'sent' });

        expect(sender.sendSms).toHaveBeenCalledWith({
          to: '+385911234567',
          text: 'Code: 123456'
        });
      });

      test('sends from the sender of the message, the address of the channel, then the SMS config', async () => {
        configOverrides.SMS_SENDER = 'Appweaver';
        await channel.send({ to: '+385911234567', text: 'One' });

        channel = new SmsMessageChannel(config({ address: '+15005550006' }));
        await channel.send({ to: '+385911234567', text: 'Two' });
        await channel.send({
          to: '+385911234567',
          from: 'Acme',
          text: 'Three',
          providerOptions: { statusCallback: 'https://app.example.com' }
        });

        expect(sender.sendSms.mock.calls.map(([sms]) => sms)).toEqual([
          { to: '+385911234567', text: 'One', from: 'Appweaver' },
          { to: '+385911234567', text: 'Two', from: '+15005550006' },
          {
            to: '+385911234567',
            text: 'Three',
            from: 'Acme',
            providerOptions: { statusCallback: 'https://app.example.com' }
          }
        ]);
      });

      test('refuses a message without a text, or with files', async () => {
        const media = [{ url: 'https://files.example.com/a.png' }];

        await expect(
          channel.send({ to: '+385911234567', media })
        ).rejects.toMatchObject({
          code: ErrorCode.MessagingMessageInvalid,
          details: { channel: 'sms', reason: 'content' }
        });
        await expect(
          channel.send({ to: '+385911234567', text: 'Hi', media })
        ).rejects.toMatchObject({
          code: ErrorCode.MessagingMessageInvalid,
          details: { channel: 'sms', reason: 'media' }
        });
        expect(sender.sendSms).not.toHaveBeenCalled();
      });

      test('reports a message the SMS sender failed to send', async () => {
        const cause = new SmsError(
          ErrorCode.SmsSendFailed,
          'Twilio rejected the message',
          { provider: 'twilio' }
        );
        sender.sendSms.mockRejectedValueOnce(cause);

        await expect(
          channel.send({ to: '+385911234567', text: 'Hi' })
        ).rejects.toMatchObject({
          code: ErrorCode.MessagingSendFailed,
          message:
            "The SMS sender failed to send a message of the messaging channel 'sms': Twilio rejected the message",
          details: {
            channel: 'sms',
            driver: 'sms',
            providerCode: 'SMS_SEND_FAILED'
          },
          cause
        });

        // The code the provider answered with, when the sender tells it
        sender.sendSms.mockRejectedValueOnce(
          new SmsError(ErrorCode.SmsSendFailed, 'Invalid number', {
            provider: 'twilio',
            status: 400,
            providerCode: 21211
          })
        );
        await expect(
          channel.send({ to: '+385911234567', text: 'Hi' })
        ).rejects.toMatchObject({ details: { providerCode: 21211 } });
        sender.sendSms.mockRejectedValueOnce(
          new SmsError(ErrorCode.SmsSendFailed, 'Refused', {
            provider: 'twilio',
            status: 400
          })
        );
        await expect(
          channel.send({ to: '+385911234567', text: 'Hi' })
        ).rejects.toMatchObject({ details: { providerCode: 400 } });

        sender.sendSms.mockRejectedValueOnce(new Error('offline'));

        await expect(
          channel.send({ to: '+385911234567', text: 'Hi' })
        ).rejects.toMatchObject({
          code: ErrorCode.MessagingSendFailed,
          details: { channel: 'sms', driver: 'sms' }
        });
      });
    });
  });
});
