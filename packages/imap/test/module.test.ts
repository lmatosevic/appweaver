import path from 'node:path';
import { MessageChannel } from '@appweaver/common';
import { sourceLoggerNames } from '@appweaver/testing';
import { ImapChannel } from '../imap-channel';
import * as api from '../index';
import manifest from '../module';

describe('module', () => {
  test('lists every logger of the package', () => {
    expect([...(manifest.loggers ?? [])].sort()).toEqual(
      sourceLoggerNames(path.join(__dirname, '..'))
    );
  });

  test('provides the imap driver of the messaging channels', async () => {
    expect(manifest.name).toBe('@appweaver/imap');
    expect(manifest.requires).toEqual(['@appweaver/messaging']);
    expect(manifest.providers).toEqual([
      { contract: MessageChannel, name: 'imap', load: expect.any(Function) }
    ]);
    const exported = Object.values(
      (await manifest.providers![0].load()) as Record<string, unknown>
    ).filter((value) => typeof value === 'function');
    // The registry takes the first class of the file as its driver
    expect(exported).toEqual([ImapChannel]);
  });

  test('exports the driver and the parser of an email', () => {
    expect(Object.keys(api).sort()).toEqual(['ImapChannel', 'parseEmail']);
  });
});
