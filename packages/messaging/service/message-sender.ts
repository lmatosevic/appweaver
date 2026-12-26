import {
  ConfigurationError,
  createLogger,
  ErrorCode,
  errorMessage,
  isAppweaverError,
  MessageSendResult,
  MessagingError,
  OutboundMessage,
  Queue,
  TemplateEngine,
  TemplateError,
  uuidv7
} from '@appweaver/common';
import { inject, JobErrorData, JobResults } from '@appweaver/core';
import { ChannelRegistry } from '../channel/channel-registry';
import { messagingConfig } from '../config';
import {
  ChannelMessage,
  MessageSendOutcome,
  TemplateChannelMessage
} from '../types';
import { countSentMessage, traceMessagingCall } from '../utils/telemetry';
import { OutboundMessages, StoredMessage } from './outbound-messages';

const logger = createLogger('messaging');

/** The queue of the messages to send. */
export const MESSAGING_SEND_QUEUE = 'messaging-send';

const LINE_BREAK = /[\r\n]/;

/** A message to send with its channel, as a job of the queue carries it. */
type SendJob = StoredMessage;

/**
 * Sends the messages on the channels whose driver has the `send` capability: through the `messaging-send` queue, so a
 * message failing for a transient reason is retried and any instance sends it, or straight to the provider without a
 * queue provider. A message of a channel with `storeSent` is stored with the outcome of its attempts.
 */
export class MessageSender {
  /** @internal */
  private readonly _queue = inject(Queue, false)?.get<
    SendJob,
    MessageSendResult
  >(MESSAGING_SEND_QUEUE);
  /** @internal */
  private readonly _results = this._queue
    ? new JobResults(this._queue, MESSAGING_SEND_QUEUE, { toError: sendError })
    : undefined;
  /** @internal */
  private readonly _templateEngine = inject(TemplateEngine, false);
  /** @internal */
  private readonly _outbound = new OutboundMessages();

  constructor(private readonly channels: ChannelRegistry) {
    const queue = this._queue;
    queue?.addWorker((job) => this.deliver(job.data), {
      concurrency: messagingConfig.QUEUE_CONCURRENCY
    });
    queue?.onFailed(async (job, error) => {
      const context = { err: error, channel: job?.data.channel };
      if (queue.willRetry(job)) {
        logger.warn(context, 'Sending a message failed, tried again');
      } else {
        logger.error(context, 'Sending a message failed');
        await this._outbound.gaveUp(job?.data.outboundId);
      }
    });
  }

  /** Queues a message, or sends it without a queue provider. */
  public async send(
    message: ChannelMessage | TemplateChannelMessage
  ): Promise<void> {
    const job = await this.prepare(message);
    if (this._queue) {
      await this._queue.sendJob(job);
      logger.debug({ channel: job.channel }, 'Message queued');
    } else {
      await this.deliver(job);
    }
  }

  /** Queues the messages at once, the ones that cannot be sent logged and left out. */
  public async sendBulk(
    messages: (ChannelMessage | TemplateChannelMessage)[]
  ): Promise<void> {
    const prepared = await Promise.allSettled(
      messages.map((message) => this.prepare(message))
    );
    const jobs: SendJob[] = [];
    prepared.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        jobs.push(result.value);
      } else {
        logger.error(
          { err: result.reason, channel: messages[index].channel },
          'A message could not be queued'
        );
      }
    });
    if (!jobs.length) {
      return;
    }
    if (this._queue) {
      await this._queue.sendBulkJobs(jobs.map((data) => ({ data })));
      logger.debug({ count: jobs.length }, 'Messages queued');
      return;
    }
    const sent = await Promise.allSettled(jobs.map((job) => this.deliver(job)));
    sent.forEach((result, index) => {
      if (result.status === 'rejected') {
        logger.error(
          { err: result.reason, channel: jobs[index].channel },
          'Sending a message failed'
        );
      }
    });
  }

  /** Sends a message and waits for the answer of its provider, on whichever instance its job runs. */
  public async sendAndWait(
    message: ChannelMessage | TemplateChannelMessage
  ): Promise<MessageSendResult> {
    const job = await this.prepare(message);
    const queue = this._queue;
    return queue && this._results
      ? this._results.wait((jobId) => queue.sendJob(job, undefined, { jobId }))
      : this.deliver(job);
  }

  /** Sends the messages and waits for all of them, each with its outcome. */
  public async sendBulkAndWait(
    messages: (ChannelMessage | TemplateChannelMessage)[]
  ): Promise<MessageSendOutcome[]> {
    const results = await Promise.allSettled(
      messages.map((message) => this.sendAndWait(message))
    );
    return results.map((result) =>
      result.status === 'fulfilled'
        ? { success: true, result: result.value }
        : { success: false, error: result.reason as Error }
    );
  }

  /**
   * Renders the templates of a message: `<template>.txt` its text, and when they exist `<template>.html` its HTML
   * body and `<template>.subject` its subject, unless one is given.
   *
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` if no template engine is loaded.
   * @throws {TemplateError} `TEMPLATE_NOT_FOUND` if the message has no `.txt` or `.html` template,
   * `TEMPLATE_RENDER_FAILED` if a template fails to render.
   */
  public async render(
    message: TemplateChannelMessage
  ): Promise<ChannelMessage> {
    const { template, data = {}, locale, ...envelope } = message;
    const engine = this._templateEngine;
    if (!engine) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `Message template '${template}' requires a template engine`
      );
    }
    const renderIfExists = async (name: string) =>
      (await engine.hasTemplate(name, locale))
        ? engine.render(name, data, { locale })
        : undefined;

    const [text, html, subject] = await Promise.all([
      renderIfExists(`${template}.txt`),
      renderIfExists(`${template}.html`),
      message.subject === undefined
        ? renderIfExists(`${template}.subject`)
        : message.subject
    ]);
    if (text === undefined && html === undefined) {
      throw new TemplateError(
        ErrorCode.TemplateNotFound,
        `Message template '${template}' has no '.txt' or '.html' template`,
        { template: `${template}.txt`, locale }
      );
    }
    return {
      ...envelope,
      ...(text === undefined ? {} : { text: text.trim() }),
      ...(html === undefined ? {} : { html }),
      ...(subject === undefined
        ? {}
        : { subject: subject.replace(/\s+/g, ' ').trim() })
    };
  }

  /** Stops receiving the results of the waited messages. */
  public async close(): Promise<void> {
    await this._results?.close();
  }

  /**
   * Renders and checks a message before it is queued, so a message that can never be sent fails its caller.
   *
   * @internal
   */
  private async prepare(
    message: ChannelMessage | TemplateChannelMessage
  ): Promise<SendJob> {
    const { channel, store, ...content } =
      'template' in message ? await this.render(message) : message;
    const driver = await this.channels.driver(channel);
    if (!driver.supports('send')) {
      throw new MessagingError(
        ErrorCode.MessagingCapabilityUnsupported,
        `The messaging channel '${channel}' of the driver '${driver.config.driver}' does not support 'send'`,
        { channel, capability: 'send' }
      );
    }
    const invalid = (reason: string, text: string) =>
      new MessagingError(
        ErrorCode.MessagingMessageInvalid,
        `Invalid message of the messaging channel '${channel}': ${text}`,
        { channel, reason }
      );
    if (typeof content.to !== 'string' || !content.to.trim()) {
      throw invalid('recipient', 'it has no recipient');
    }
    // No address has a line break, which would start a header of its own in an email
    if (LINE_BREAK.test(content.to)) {
      throw invalid('recipient', 'its recipient has a line break');
    }
    if (content.from !== undefined && LINE_BREAK.test(content.from)) {
      throw invalid('sender', 'its sender has a line break');
    }
    if (
      !content.text &&
      !content.html &&
      !content.media?.length &&
      !Object.keys(content.providerOptions ?? {}).length
    ) {
      throw invalid('content', 'it has no text, files or provider options');
    }
    // What its channel cannot carry, which a job would only fail on at every attempt
    driver.validate(content);
    const job: SendJob = {
      channel,
      message: {
        ...content,
        // A job is stored as JSON
        ...(content.media
          ? {
              media: content.media.map((file) =>
                Buffer.isBuffer(file.content)
                  ? { ...file, content: file.content.toString('base64') }
                  : file
              )
            }
          : {})
      }
    };
    // The ID of its record, which every attempt of its job writes to
    return this._outbound.stores(this.channels.channel(channel), store)
      ? { ...job, outboundId: uuidv7() }
      : job;
  }

  /**
   * Sends a message with the driver of its channel.
   *
   * @throws {MessagingError} The error of the driver, `MESSAGING_SEND_FAILED` for any other one.
   * @internal
   */
  private async deliver(job: SendJob): Promise<MessageSendResult> {
    const { channel, message } = job;
    const driver = await this.channels.driver(channel);
    try {
      const result = await traceMessagingCall(driver.config, 'send', () =>
        driver.send(message)
      );
      countSentMessage(channel, 'sent');
      logger.debug(
        { channel, id: result.providerMessageId, status: result.status },
        'Message sent'
      );
      await this._outbound.sent(job, result);
      return result;
    } catch (e) {
      countSentMessage(channel, 'failed');
      // Without a queue no other attempt follows, with one its failure handler tells of the last
      await this._outbound.failed(job, e, !this._queue);
      // Also of a driver package with its own copy of the common package
      if (isAppweaverError(e) && e.module === 'messaging') {
        throw e;
      }
      throw new MessagingError(
        ErrorCode.MessagingSendFailed,
        `Sending a message on the messaging channel '${channel}' failed: ${errorMessage(e)}`,
        { channel, driver: driver.config.driver },
        { cause: e }
      );
    }
  }
}

/** Creates the error of a failed job, published by the instance that ran it. */
function sendError(data: JobErrorData): MessagingError {
  const code = data.code?.startsWith('MESSAGING_')
    ? data.code
    : ErrorCode.MessagingSendFailed;
  return new MessagingError(
    code as ErrorCode.MessagingSendFailed,
    data.message,
    (data.details ?? {
      channel: '',
      driver: ''
    }) as MessagingError<ErrorCode.MessagingSendFailed>['details']
  );
}
