import path from 'node:path';
import { configOverrides, Database, ROUTE } from '@appweaver/common';
import { injectAll, maintenanceJobs } from '@appweaver/core';
import { resetContext, sourceLoggerNames } from '@appweaver/testing';
import * as sections from '../config';
import {
  messagingConfig,
  messagingInboxConfig,
  messagingSentHistoryConfig,
  messagingWebhooksConfig
} from '../config';
import * as api from '../index';
import manifest from '../module';
import { clearMessagingOverrides } from './fixtures/messaging-app';

describe('module', () => {
  beforeEach(() => {
    resetContext();
    clearMessagingOverrides();
  });

  afterAll(() => {
    clearMessagingOverrides();
    resetContext();
  });

  test('lists every config section of the package', () => {
    const all = Object.values(sections).filter(
      (value) => Object.isFrozen(value) && typeof value === 'object'
    );

    expect(manifest.name).toBe('@appweaver/messaging');
    expect(manifest.config).toEqual([
      messagingConfig,
      messagingInboxConfig,
      messagingSentHistoryConfig,
      messagingWebhooksConfig
    ]);
    expect(new Set(manifest.config)).toEqual(new Set(all));
  });

  test('lists every logger of the package', () => {
    expect([...(manifest.loggers ?? [])].sort()).toEqual(
      sourceLoggerNames(path.join(__dirname, '..'))
    );
  });

  test('needs no other module, the data and web ones being optional', () => {
    expect(manifest.requires).toBeUndefined();
    expect(manifest.providers).toBeUndefined();
  });

  test('loads one class from each service file, the stored one with a database only', async () => {
    const services = manifest.services ?? [];
    const names: string[] = [];
    for (const service of services) {
      const exported = Object.values(
        (await service.load()) as Record<string, unknown>
      ).filter((value) => typeof value === 'function');
      // The loader defines the first constructor of a file, so a service file exports its class only
      expect(exported).toHaveLength(1);
      names.push((exported[0] as { name: string }).name);
    }

    expect(names).toEqual(['MessagingInbox', 'MessagingService']);
    expect(services.map((service) => service.requires)).toEqual([
      [Database],
      undefined
    ]);
  });

  test('defines its maintenance jobs in its setup', async () => {
    await expect(manifest.setup!({} as never)).resolves.toBeUndefined();

    expect(
      maintenanceJobs()
        .map((job) => job.name)
        .sort()
    ).toEqual([
      'messagingPoll',
      'messagingRedeliver',
      'messagingRetention',
      'messagingSentHistoryRetention'
    ]);
  });

  test('loads the models of the inbox unless it is off, and the one of the sent messages when it is on', async () => {
    const resources = async () =>
      Object.keys((await manifest.resources!()) as object).sort();

    expect(await resources()).toEqual([
      'inboundMessage',
      'inboundMessageDelivery',
      'inboundMessageDeliveryPolicy',
      'inboundMessageDeliveryService',
      'inboundMessagePolicy',
      'inboundMessageService',
      'messageCursor',
      'messageCursorPolicy',
      'messageCursorService'
    ]);

    configOverrides.MESSAGING_INBOX_ENABLED = false;
    expect(await resources()).toEqual([]);

    configOverrides.MESSAGING_SENT_HISTORY_ENABLED = true;
    expect(await resources()).toEqual([
      'outboundMessage',
      'outboundMessagePolicy',
      'outboundMessageService'
    ]);
  });

  test('registers the webhooks at the root of the server', async () => {
    await manifest.web!();

    const routes = injectAll<{ apiPrefix?: boolean }>(ROUTE);
    expect(routes).toHaveLength(1);
    expect(typeof routes[0]).toBe('function');
    expect(routes[0].apiPrefix).toBe(false);
  });

  test('names the directory of its tasks', () => {
    expect(manifest.tasks).toBe(path.join(__dirname, '..', 'tasks'));
  });

  test('exports its API from the entry point of the package', () => {
    expect(Object.keys(api).sort()).toEqual([
      'CHANNEL_NAME_MAX_LENGTH',
      'ChannelRegistry',
      'EMAIL_CHANNEL',
      'LISTENER_NAME_MAX_LENGTH',
      'MEMORY_CHANNEL',
      'MESSAGING_SEND_QUEUE',
      'MemoryMailbox',
      'MemoryMessageChannel',
      'MessageDeliveryMode',
      'MessageReceiveMode',
      'MessageStartFrom',
      'MessagingService',
      'SMS_CHANNEL',
      'channelRegistry',
      'matchesFilter',
      'memoryMailbox',
      'messageChannelSchema',
      'messageChannelToken',
      'messagingConfig',
      'messagingInboxConfig',
      'messagingSentHistoryConfig',
      'messagingWebhooksConfig',
      'onMessage',
      'registerMessageChannel',
      'removeMessageListener',
      'setMessageChannelTokenProvider'
    ]);
  });
});
