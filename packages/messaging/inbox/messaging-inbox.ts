import {
  createLogger,
  ErrorCode,
  InboundMessage,
  isAppweaverError,
  LIFECYCLE,
  LockError,
  Memory,
  MessageAcknowledgement,
  MessageChannel,
  MessageWebhookRequest,
  MessageWebhookResult,
  OnDestroy,
  OnReady,
  OnShutdown,
  Queue,
  QueueJob
} from '@appweaver/common';
import { inject } from '@appweaver/core';
import { leaseEnd, leaseFree, withLease } from '@appweaver/core/internal';
import { runTransaction } from '@appweaver/data';
import { channelRegistry } from '../channel/channel-registry';
import { messagingConfig, messagingInboxConfig } from '../config';
import {
  listensOn,
  matchingListeners,
  messageListeners
} from '../service/message-handlers';
import { MessageCursorRecord, MessagingChannel } from '../types';
import {
  countMessageDelivery,
  countReceivedMessage,
  traceMessageDelivery,
  traceMessagingCall
} from '../utils/telemetry';
import {
  afterReceive,
  deliveryMode,
  toMessage,
  toRecord
} from '../utils/message-util';
import { errorText, MessagingStore, REDELIVER_AFTER } from './messaging-store';

const logger = createLogger('messaging');

/** The queue of the listeners naming none. */
export const MESSAGING_QUEUE = 'messaging';

/** The most reads a run takes of a channel, the rest left to the next run. */
const MAX_ROUNDS = 20;

/** How long an instance waits for the read of a channel another instance runs, before it leaves it to that one. */
const SYNC_LOCK = { expireMs: 120_000, retryCount: 20, retryDelay: 250 };

/** The most handled messages a round of the retention deletes. */
const PRUNE_BATCH = 1000;

/** How long a channel that could not be watched waits before it is tried again. */
const WATCH_RETRY = 30_000;

/** How long a stopping instance waits for a watched channel to close, and for the reads of its channels to end. */
const STOP_TIMEOUT = 5000;

type MessagingJob = { deliveryId: string };

/** A stored delivery to hand to its listener. */
type Dispatch = { id: string; listener: string };

/** How the messages of a channel reach the application, once `auto` is resolved by its driver. */
export type ResolvedReceive = 'watch' | 'poll' | 'webhook' | 'none';

/** Waits for a promise for the {@link STOP_TIMEOUT} at most, telling whether it settled within it. */
async function within(promise: Promise<unknown>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const settled = await Promise.race([
    promise.then(() => true),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), STOP_TIMEOUT);
    })
  ]);
  clearTimeout(timer);
  return settled;
}

/**
 * The stored side of the messaging module, defined with a database: the messages the channels receive for the
 * listeners of `onMessage` are stored as `InboundMessage` records with an `InboundMessageDelivery` per listener, then
 * handed to the handlers, by a job of the queue or directly, until each one handled them.
 */
export class MessagingInbox implements OnReady, OnShutdown, OnDestroy {
  static [LIFECYCLE] = true;

  /** @internal */
  private readonly _store = new MessagingStore();
  /** @internal */
  private readonly _channels = channelRegistry();
  /** @internal */
  private readonly _queue = inject(Queue, false);
  /** The queues with a worker of the inbox. @internal */
  private readonly _workers = new Set<string>();
  /** The handlers of the `direct` listeners, one message of a listener at a time. @internal */
  private readonly _chains = new Map<string, Promise<void>>();
  /** @internal */
  private readonly _running = new Map<string, Promise<number>>();
  /** @internal */
  private readonly _queued = new Map<string, Promise<number>>();
  /** @internal */
  private readonly _watchers = new Map<string, () => Promise<void>>();
  /** @internal */
  private readonly _retries = new Set<NodeJS.Timeout>();
  /** @internal */
  private _stopped = false;

  constructor() {
    this.addWorker(MESSAGING_QUEUE, messagingConfig.QUEUE_CONCURRENCY);
  }

  /** Starts the workers of the queues of the listeners, and the connections of the watched channels. */
  public async onReady(): Promise<void> {
    this._stopped = false;
    for (const listener of messageListeners().values()) {
      if (listener.queue) {
        this.addWorker(
          listener.queue,
          listener.concurrency ?? messagingConfig.QUEUE_CONCURRENCY
        );
      }
    }
    if (!this.enabled() || !messagingConfig.RECEIVE_ENABLED) {
      return;
    }
    // At once: an unreachable channel keeps the others, and the application, waiting for one timeout only
    await Promise.all(
      this.listenedChannels().map((channel) => this.watch(channel))
    );
  }

  public async onShutdown(): Promise<void> {
    this._stopped = true;
    for (const timer of this._retries) {
      clearTimeout(timer);
    }
    this._retries.clear();
    const watchers = [...this._watchers];
    this._watchers.clear();
    // At once and for a while only: a provider that went silent does not keep the application from stopping
    await Promise.all(
      watchers.map(async ([channel, stop]) => {
        const closed = await within(
          stop().catch((error) =>
            logger.warn(
              { err: error, channel },
              'Closing a watched channel failed'
            )
          )
        );
        if (!closed) {
          logger.warn(
            { channel },
            'A watched channel did not close in time, left to the end of the process'
          );
        }
      })
    );
  }

  /**
   * Waits for the handlers running in this instance, and a while for the reads of its channels: a read a silent
   * provider keeps waiting is left, its messages read again by the next start. The messages still waiting for a
   * `direct` handler are left to the next start too, which hands them out again.
   */
  public async onDestroy(): Promise<void> {
    const read = await within(
      Promise.allSettled([...this._running.values(), ...this._queued.values()])
    );
    if (!read) {
      logger.warn(
        { channels: [...this._running.keys()] },
        'The read of a messaging channel did not end in time, left to the next start'
      );
    }
    await this.idle();
  }

  /** Tells whether the messages are stored: `messaging.inbox.enabled` with their tables. */
  public enabled(): boolean {
    return messagingInboxConfig.ENABLED && this._store.exists();
  }

  /**
   * Returns the channels a listener listens on.
   *
   * @return {string[]} The names of the channels.
   */
  public listenedChannels(): string[] {
    const listeners = [...messageListeners().values()];
    return this._channels
      .names()
      .filter((name) =>
        listeners.some((listener) => listensOn(listener, name))
      );
  }

  /**
   * Returns how the messages of a channel reach the application: its `receive` config, `auto` being the fastest way
   * of its driver.
   *
   * @param {string} channel - The name of the channel.
   * @return {Promise<ResolvedReceive>} `watch`, `poll`, `webhook` or `none`.
   */
  public async receiveMode(channel: string): Promise<ResolvedReceive> {
    const { receive } = this._channels.channel(channel);
    if (receive !== 'auto') {
      return receive;
    }
    const driver = await this._channels.driver(channel);
    return driver.supports('watch') && driver.supports('poll')
      ? 'watch'
      : driver.supports('webhook')
        ? 'webhook'
        : driver.supports('poll')
          ? 'poll'
          : 'none';
  }

  /**
   * Reads the new messages of a channel from its cursor, stores the ones of the listeners and hands them out. A call
   * while the channel is read waits for that read, then reads once more. A stopping instance reads nothing.
   *
   * @param {string} channel - The name of the channel.
   * @return {Promise<number>} The number of messages stored.
   */
  public sync(channel: string): Promise<number> {
    // A stopping instance starts no read, i.e. of a poll running while it stops
    if (this._stopped) {
      return Promise.resolve(0);
    }
    const queued = this._queued.get(channel);
    if (queued) {
      return queued;
    }
    const running = this._running.get(channel);
    if (!running) {
      return this.startSync(channel);
    }
    const next = running
      .catch(() => 0)
      .then(() => {
        this._queued.delete(channel);
        return this.startSync(channel);
      });
    this._queued.set(channel, next);
    return next;
  }

  /**
   * Reads the new messages of every channel a listener listens on that is polled or watched, one failing channel not
   * keeping the others from theirs.
   *
   * @return {Promise<number>} The number of messages stored.
   */
  public async poll(): Promise<number> {
    if (!this.enabled()) {
      return 0;
    }
    let stored = 0;
    for (const channel of this.listenedChannels()) {
      try {
        const mode = await this.receiveMode(channel);
        if (mode === 'poll' || mode === 'watch') {
          stored += await this.sync(channel);
        }
      } catch (e) {
        logger.warn(
          { err: e, channel },
          'Reading the messages of a channel failed'
        );
      }
    }
    return stored;
  }

  /**
   * Tells whether a channel has a webhook: its driver receives by one, and its `receive` is not `none`. A channel
   * whose driver cannot be created has none.
   *
   * @param {string} channel - The name of the channel.
   * @return {Promise<boolean>} `true` for a channel taking the requests of its provider.
   */
  public async hasWebhook(channel: string): Promise<boolean> {
    if (this._channels.channel(channel).receive === 'none') {
      return false;
    }
    try {
      return (await this._channels.driver(channel)).supports('webhook');
    } catch (e) {
      logger.warn(
        { err: e, channel },
        'The driver of a messaging channel could not be created for its webhook'
      );
      return false;
    }
  }

  /**
   * Takes a request of the webhook of a channel: its messages are stored for the listeners and handed out once the
   * provider is answered.
   *
   * @param {string} channel - The name of the channel.
   * @param {MessageWebhookRequest} request - The request as it was received.
   * @return {Promise<Object | undefined>} What the provider is answered, `200` without a body when missing.
   * @throws {MessagingError} `MESSAGING_WEBHOOK_INVALID` for a request that is not of the provider.
   */
  public async receiveWebhook(
    channel: string,
    request: MessageWebhookRequest
  ): Promise<MessageWebhookResult['response']> {
    const config = this._channels.channel(channel);
    const driver = await this._channels.driver(channel);
    const { messages, response } = await traceMessagingCall(
      config,
      'handleWebhook',
      () => driver.handleWebhook(request)
    );
    const stored = await this.store(channel, messages);
    await this.acknowledge(driver, config, stored?.messages);
    // Not awaited by the provider: a handler never delays its answer
    void this.dispatchAll(stored?.deliveries);
    return response;
  }

  /**
   * Hands a stored message to the handler of a listener, and marks its delivery as processed. A failing handler is
   * counted, the delivery marked as failed after the attempts of the listener.
   *
   * @param {string} deliveryId - The ID of the `InboundMessageDelivery` record.
   * @throws The error of the handler while attempts are left, for the queue to retry the job.
   */
  public async deliver(deliveryId: string): Promise<void> {
    const delivery = await this._store.deliveries.findById(deliveryId);
    if (!delivery || delivery.status !== 'pending') {
      return;
    }
    const listener = messageListeners().get(delivery.listener);
    if (!listener) {
      // Kept as pending, for a listener registered again
      return;
    }
    const record = await this._store.messages.findById(delivery.messageId);
    const held = { id: deliveryId, status: 'pending' };
    const taken = await this._store.deliveries.updateWhere(
      { ...held, ...leaseFree() },
      { leasedUntil: leaseEnd() }
    );
    if (!taken) {
      // The handler of another job or instance runs it
      return;
    }
    const attempts = delivery.attempts + 1;
    const { channel } = delivery;
    try {
      if (!record) {
        throw new Error(`The message '${delivery.messageId}' is not stored`);
      }
      await withLease(
        (leasedUntil) =>
          this._store.deliveries.updateWhere(held, { leasedUntil }),
        () =>
          traceMessageDelivery(
            { channel, listener: listener.name, messageId: record.id },
            async () =>
              listener.handler(toMessage(record), {
                listener: listener.name,
                attempt: attempts
              })
          )
      );
    } catch (e) {
      const failed =
        !record ||
        attempts >= (listener.attempts ?? messagingInboxConfig.MAX_ATTEMPTS);
      await this._store.deliveries.updateWhere(held, {
        attempts,
        lastError: errorText(e),
        leasedUntil: null,
        ...(failed
          ? { status: 'failed' as const, processedAt: new Date() }
          : {})
      });
      countMessageDelivery(
        channel,
        listener.name,
        failed ? 'failed' : 'retried'
      );
      if (failed) {
        logger.error(
          { err: e, deliveryId, listener: listener.name, channel },
          'Handling a message failed, its delivery is marked as failed'
        );
        await this.settle(delivery.messageId);
        return;
      }
      throw e;
    }
    await this._store.deliveries.updateWhere(held, {
      status: 'processed',
      attempts,
      leasedUntil: null,
      processedAt: new Date()
    });
    countMessageDelivery(channel, listener.name, 'processed');
    await this.settle(delivery.messageId);
  }

  /**
   * Hands the stored messages no handler finished to their listeners again.
   *
   * @param {Date} now - The time of the run.
   * @param {number} batchSize - The most deliveries handed at once.
   * @return {Promise<number>} The number of deliveries handed.
   */
  public async redeliver(now: Date, batchSize: number): Promise<number> {
    const listeners = [...messageListeners().keys()];
    if (!this.enabled() || !listeners.length) {
      return 0;
    }
    const deliveries = await this._store.deliveries.list(
      {
        status: 'pending',
        listener: { in: listeners },
        updatedAt: { lt: new Date(now.getTime() - REDELIVER_AFTER) },
        // Not the ones whose handler runs
        ...leaseFree(now)
      },
      { orderBy: { createdAt: 'asc' }, take: batchSize }
    );
    await this.dispatchAll(deliveries);
    return deliveries.length;
  }

  /**
   * Hands the failed deliveries to their listeners again, with their attempts counted from the start: every failed
   * one, or the ones of a message.
   *
   * @param {string} [messageId] - The ID of an `InboundMessage` record, every message when missing.
   * @return {Promise<number>} The number of deliveries handed.
   */
  public async replay(messageId?: string): Promise<number> {
    if (!this.enabled()) {
      return 0;
    }
    const deliveries = await this._store.deliveries.list(
      { status: 'failed', ...(messageId ? { messageId } : {}) },
      { orderBy: { createdAt: 'asc' }, take: 1000 }
    );
    const replayed: Dispatch[] = [];
    for (const delivery of deliveries) {
      const reset = await this._store.deliveries.updateWhere(
        { id: delivery.id, status: 'failed' },
        { status: 'pending', attempts: 0, lastError: null, processedAt: null }
      );
      if (reset) {
        await this._store.messages.updateWhere(
          { id: delivery.messageId },
          { status: 'received', processedAt: null }
        );
        replayed.push(delivery);
      }
    }
    await this.dispatchAll(replayed);
    return replayed.length;
  }

  /**
   * Deletes the handled messages and their deliveries older than their retention.
   *
   * @param {Date} now - The time of the run.
   * @return {Promise<number>} The number of deleted records.
   */
  public async prune(now: Date): Promise<number> {
    const retention = messagingInboxConfig.RETENTION;
    if (!this.enabled() || retention <= 0) {
      return 0;
    }
    const before = { lt: new Date(now.getTime() - retention) };
    let deleted = 0;
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const ids = await this._store.messages.ids(
        { status: 'processed', processedAt: before },
        PRUNE_BATCH
      );
      if (!ids.length) {
        break;
      }
      deleted += await this._store.deliveries.deleteWhere({
        messageId: { in: ids }
      });
      deleted += await this._store.messages.deleteWhere({ id: { in: ids } });
    }
    return deleted;
  }

  /** Waits for the handlers of the `direct` listeners running in this instance. */
  public async idle(): Promise<void> {
    while (this._chains.size) {
      await Promise.all(this._chains.values());
    }
  }

  /** Runs a job of a queue of the listeners. */
  public async processJob(job: QueueJob<MessagingJob>): Promise<void> {
    await this.deliver(job.data.deliveryId);
  }

  /** @internal */
  private addWorker(name: string, concurrency: number): void {
    if (!this._queue || this._workers.has(name)) {
      return;
    }
    this._workers.add(name);
    const queue = this._queue.get<MessagingJob, void>(name);
    queue.addWorker((job) => this.processJob(job), { concurrency });
    queue.onFailed((job, error) => {
      logger.warn(
        { err: error, job: job?.data },
        'Handling a message failed, tried again'
      );
    });
  }

  /** Keeps the connection of a watched channel, reading its messages when it tells of new ones. @internal */
  private async watch(channel: string): Promise<void> {
    if (this._stopped || this._watchers.has(channel)) {
      return;
    }
    try {
      if ((await this.receiveMode(channel)) !== 'watch') {
        return;
      }
      const driver = await this._channels.driver(channel);
      const read = () =>
        void this.sync(channel).catch((error) =>
          logger.warn(
            { err: error, channel },
            'Reading the messages of a watched channel failed'
          )
        );
      const stop = await traceMessagingCall(
        this._channels.channel(channel),
        'watch',
        () => driver.watch(read)
      );
      if (this._stopped) {
        await stop();
        return;
      }
      this._watchers.set(channel, stop);
      logger.debug({ channel }, 'Messaging channel watched');
      // The messages that arrived while nothing watched
      read();
    } catch (e) {
      logger.error(
        { err: e, channel },
        'Watching a messaging channel failed, tried again later'
      );
      const timer = setTimeout(() => {
        this._retries.delete(timer);
        void this.watch(channel);
      }, WATCH_RETRY);
      timer.unref();
      this._retries.add(timer);
    }
  }

  /** @internal */
  private startSync(channel: string): Promise<number> {
    const run = this.runSync(channel).finally(() => {
      if (this._running.get(channel) === run) {
        this._running.delete(channel);
      }
    });
    this._running.set(channel, run);
    return run;
  }

  /** @internal */
  private async runSync(channel: string): Promise<number> {
    if (!this.enabled()) {
      return 0;
    }
    const config = this._channels.channel(channel);
    const driver = await this._channels.driver(channel);
    if (!driver.supports('poll')) {
      return 0;
    }
    const lock = await this.lock(channel);
    if (!lock) {
      logger.debug({ channel }, 'Messaging channel read elsewhere');
      return 0;
    }
    try {
      let cursor = await this.cursor(channel);
      let stored = 0;
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const previous = cursor.cursor;
        const pull = await traceMessagingCall(config, 'pull', () =>
          driver.pull(previous || undefined, {
            limit: messagingConfig.BATCH_SIZE,
            start: config.startFrom
          })
        );
        if (!pull.messages.length && pull.cursor === previous) {
          break;
        }
        const result = await this.store(channel, pull.messages, {
          id: cursor.id,
          previous,
          next: pull.cursor
        });
        if (!result) {
          // Another instance moved the cursor
          break;
        }
        cursor = { ...cursor, cursor: pull.cursor };
        stored += result.messages.length;
        await this.acknowledge(driver, config, result.messages);
        await this.dispatchAll(result.deliveries);
        if (!pull.more) {
          break;
        }
      }
      return stored;
    } finally {
      await lock.release().catch(() => false);
    }
  }

  /** The lock of the read of a channel, `undefined` while another instance keeps it. @internal */
  private async lock(
    channel: string
  ): Promise<{ release: () => Promise<boolean> } | undefined> {
    const memory = inject(Memory, false);
    if (!memory) {
      return { release: async () => true };
    }
    try {
      return await memory.lock(`messaging:sync:${channel}`, SYNC_LOCK);
    } catch (error) {
      if (error instanceof LockError) {
        return undefined;
      }
      throw error;
    }
  }

  /** The cursor of a channel, created empty before its first read. @internal */
  private async cursor(channel: string): Promise<MessageCursorRecord> {
    const cursor = await this._store.cursors.find({ channel });
    if (cursor) {
      return cursor;
    }
    try {
      return await this._store.cursors.create({ channel, cursor: '' });
    } catch (e) {
      // Another instance created it meanwhile
      const created = await this._store.cursors.find({ channel });
      if (!created) {
        throw e;
      }
      return created;
    }
  }

  /**
   * Stores the messages a listener takes with a delivery per listener, and moves the cursor past them, in one
   * transaction. A message no listener takes is not stored.
   *
   * @return The stored messages and their deliveries, `undefined` when the cursor was moved by another run.
   * @internal
   */
  private async store(
    channel: string,
    messages: InboundMessage[],
    cursor?: { id: string; previous: string; next: string }
  ): Promise<
    { messages: InboundMessage[]; deliveries: Dispatch[] } | undefined
  > {
    const taken = messages
      .map((message) => ({
        message: { ...message, channel },
        listeners: this.enabled()
          ? matchingListeners({ ...message, channel })
          : []
      }))
      .filter(({ listeners }) => listeners.length);
    if (!cursor && !taken.length) {
      return { messages: [], deliveries: [] };
    }
    const transaction = () =>
      runTransaction(async () => {
        if (cursor) {
          const moved = await this._store.cursors.updateWhere(
            { id: cursor.id, cursor: cursor.previous },
            { cursor: cursor.next }
          );
          if (!moved) {
            return undefined;
          }
        }
        const stored: InboundMessage[] = [];
        const deliveries: Dispatch[] = [];
        for (const { message, listeners } of taken) {
          const data = toRecord(message);
          // Looked up first, since a violated constraint would end the transaction, and by the ID as it is stored
          if (
            await this._store.messages.find({
              channel,
              providerMessageId: data.providerMessageId
            })
          ) {
            continue;
          }
          const record = await this._store.messages.create(data);
          stored.push(message);
          for (const listener of listeners) {
            const delivery = await this._store.deliveries.create({
              messageId: record.id,
              channel,
              listener: listener.name,
              status: 'pending'
            });
            deliveries.push({ id: delivery.id, listener: listener.name });
          }
        }
        return { messages: stored, deliveries };
      });
    const result = await transaction().catch((e) => {
      if (isAppweaverError(e) && e.is(ErrorCode.DatabaseUniqueViolation)) {
        // Stored by another run between the lookup and the insert, i.e. by a webhook during a read: found this time
        return transaction();
      }
      throw e;
    });
    // Counted once they are stored: a transaction rolled back stores them with its next run
    for (const message of result?.messages ?? []) {
      countReceivedMessage(channel, message.kind);
    }
    return result;
  }

  /**
   * Does what the `afterReceive` of a channel tells with the stored messages, at their provider. A message a move
   * gave another ID is stored under it, so its handlers read it, and its files, where it is now.
   *
   * @internal
   */
  private async acknowledge(
    driver: MessageChannel,
    config: MessagingChannel,
    messages: InboundMessage[] = []
  ): Promise<void> {
    const acknowledgement = afterReceive(config.afterReceive);
    if (!acknowledgement || !driver.supports('acknowledge')) {
      return;
    }
    if (!messages.length) {
      return;
    }
    try {
      const moved = await traceMessagingCall(config, 'acknowledge', () =>
        driver.acknowledge(
          messages.map(({ providerMessageId }) => providerMessageId),
          acknowledgement
        )
      );
      for (const message of messages) {
        const id = moved?.[message.providerMessageId];
        if (!id) {
          continue;
        }
        const { providerMessageId } = toRecord(message);
        const next = toRecord({
          ...message,
          providerMessageId: id,
          ...(message.email && acknowledgement.moveTo
            ? { email: { ...message.email, mailbox: acknowledgement.moveTo } }
            : {})
        });
        await this._store.messages.updateWhere(
          { channel: config.name, providerMessageId },
          { providerMessageId: next.providerMessageId, details: next.details }
        );
      }
    } catch (e) {
      // The messages are stored, so they are handled whatever their state at the provider
      logger.warn(
        { err: e, channel: config.name },
        `The '${config.afterReceive}' of the received messages failed`
      );
    }
  }

  /** @internal */
  private async dispatchAll(deliveries: Dispatch[] = []): Promise<void> {
    for (const delivery of deliveries) {
      await this.dispatch(delivery);
    }
  }

  /**
   * Hands a delivery to its listener: by a job of its queue, otherwise after the running handler of the listener. A
   * failure is logged, the delivery handed out again by the next run of the maintenance job.
   *
   * @internal
   */
  private async dispatch({ id, listener: name }: Dispatch): Promise<void> {
    const listener = messageListeners().get(name);
    if (!listener) {
      return;
    }
    if (this._queue && deliveryMode(listener, true) === 'queue') {
      try {
        await this._queue
          .get<MessagingJob, void>(listener.queue ?? MESSAGING_QUEUE)
          .sendJob({ deliveryId: id }, name, {
            attempts: listener.attempts ?? messagingInboxConfig.MAX_ATTEMPTS,
            backoff: { type: 'exponential', delay: 2000 }
          });
      } catch (e) {
        logger.warn(
          { err: e, deliveryId: id, listener: name },
          'Queueing a received message failed, handed out again later'
        );
      }
      return;
    }
    const next = (this._chains.get(name) ?? Promise.resolve())
      // A stopping instance leaves what it did not start to the next one
      .then(() => (this._stopped ? undefined : this.deliver(id)))
      .catch((error) =>
        logger.warn(
          { err: error, deliveryId: id, listener: name },
          'Handling a message failed, handed out again later'
        )
      )
      .finally(() => {
        if (this._chains.get(name) === next) {
          this._chains.delete(name);
        }
      });
    this._chains.set(name, next);
  }

  /** Marks a message as processed or failed once no listener has it pending. @internal */
  private async settle(messageId: string): Promise<void> {
    if (await this._store.deliveries.find({ messageId, status: 'pending' })) {
      return;
    }
    const failed = await this._store.deliveries.find({
      messageId,
      status: 'failed'
    });
    await this._store.messages.updateWhere(
      { id: messageId, status: 'received' },
      { status: failed ? 'failed' : 'processed', processedAt: new Date() }
    );
  }
}
