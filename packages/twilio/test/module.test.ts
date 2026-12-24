import path from 'node:path';
import { MessageChannel, SmsSender } from '@appweaver/common';
import { sourceLoggerNames } from '@appweaver/testing';
import manifest from '../module';
import { TwilioChannel } from '../twilio-channel';
import { TwilioSms } from '../twilio-sms';

describe('module', () => {
  test('lists every logger of the package', () => {
    expect([...(manifest.loggers ?? [])].sort()).toEqual(
      sourceLoggerNames(path.join(__dirname, '..'))
    );
  });

  test('provides the twilio driver of the text messages and of the messaging channels', async () => {
    expect(manifest.requires).toBeUndefined();
    expect(manifest.providers).toEqual([
      { contract: SmsSender, name: 'twilio', load: expect.any(Function) },
      { contract: MessageChannel, name: 'twilio', load: expect.any(Function) }
    ]);
    await expect(manifest.providers![0].load()).resolves.toMatchObject({
      TwilioSms
    });
    await expect(manifest.providers![1].load()).resolves.toMatchObject({
      TwilioChannel
    });
  });

  test('exports one driver class from the file of its channel', async () => {
    const exported = Object.values(
      (await manifest.providers![1].load()) as Record<string, unknown>
    ).filter((value) => typeof value === 'function');

    expect(exported).toEqual([TwilioChannel]);
  });
});
