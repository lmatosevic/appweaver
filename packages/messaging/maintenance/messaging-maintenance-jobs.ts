import { defineMaintenanceJob, inject } from '@appweaver/core';
import { messagingConfig, messagingInboxConfig } from '../config';
import type { MessagingInbox } from '../inbox/messaging-inbox';
import { OutboundMessages } from '../service/outbound-messages';

const INBOX = 'MessagingInbox';

/**
 * Registers the maintenance jobs of the messaging module, running with a database: reading the polled and watched
 * channels, handing out the stored messages no handler finished, and the retention of the handled and of the sent
 * ones.
 */
export function defineMessagingMaintenanceJobs(): void {
  const inbox = () => inject<MessagingInbox, false>(INBOX, false);
  const sent = new OutboundMessages();

  defineMaintenanceJob({
    name: 'messagingPoll',
    description:
      'Reads the new messages of the polled channels, and of the watched ones in case their connection missed one.',
    schedule: messagingConfig.POLLING_INTERVAL,
    // Only in the instances receiving the messages, so one of them runs it
    applies: () =>
      inbox()?.enabled() === true && messagingConfig.RECEIVE_ENABLED,
    run: () => inbox()!.poll()
  });

  defineMaintenanceJob({
    name: 'messagingRedeliver',
    description:
      'Hands the stored messages no handler finished to their listeners again.',
    schedule: messagingConfig.POLLING_INTERVAL,
    applies: () => inbox()?.enabled() === true,
    run: ({ now, batchSize }) => inbox()!.redeliver(now, batchSize)
  });

  defineMaintenanceJob({
    name: 'messagingRetention',
    description:
      'Deletes the handled messages and their deliveries older than their retention.',
    schedule: '1h',
    applies: () =>
      inbox()?.enabled() === true && messagingInboxConfig.RETENTION > 0,
    run: ({ now }) => inbox()!.prune(now)
  });

  defineMaintenanceJob({
    name: 'messagingSentHistoryRetention',
    description:
      'Deletes the stored sent messages older than their retention, and the oldest ones over the number kept of a channel.',
    schedule: '1h',
    applies: () => sent.enabled(),
    run: ({ now }) => sent.prune(now)
  });
}
