import {
  ConfigurationError,
  createLogger,
  ErrorCode,
  InboundMessage
} from '@appweaver/common';
import { LISTENER_NAME_MAX_LENGTH } from '../config';
import {
  MessageDelivery,
  MessageDeliveryContext,
  ReceivedMessage
} from '../types';

const logger = createLogger('messaging');

/**
 * What a value of a message is matched by: a regular expression, or a text compared without its case. A text with
 * a `*` matches any characters in its place, i.e. `*@amazon.com`.
 */
export type MessageMatch = string | RegExp;

/** The rules a message passes to reach a listener, every given rule having to match. */
export type MessageFilter = {
  /** The kind of the message, i.e. `email` or `sms` */
  kind?: string | string[];
  /** The address of the sender: the whole address, its domain (`amazon.com`, with its subdomains), or a pattern */
  from?: MessageMatch | MessageMatch[];
  /** The address of a recipient: the whole address, its domain, or a pattern */
  to?: MessageMatch | MessageMatch[];
  /** A part of the subject, or a pattern with `*`, or a regular expression */
  subject?: MessageMatch | MessageMatch[];
  /** A part of the plain text body, or a pattern with `*`, or a regular expression */
  text?: MessageMatch | MessageMatch[];
  /** Only the messages with files, or without them */
  hasAttachments?: boolean;
  /** Leave out the messages a program sent (auto-replies, bounces, mailing lists) */
  skipAutoSubmitted?: boolean;
  /** Any other rule. It runs when the message is received, so it must not depend on what changes afterwards */
  match?: (message: InboundMessage) => boolean;
};

/** What a listener receives the messages of. */
export type MessageListenerOptions = {
  /** The name of the listener, unique: the messages handed to it are stored under it */
  name: string;
  /** The channels listened on. Default: every channel */
  channel?: string | string[];
  /** The rules of the messages. Default: every message */
  filter?: MessageFilter;
  /** How the handler runs: `queue` (a job, on any instance), `direct` (in the instance that received the message,
   * one message at a time) or `auto`. Default: `messaging.inbox.delivery` */
  delivery?: MessageDelivery;
  /** The queue of the jobs of a `queue` listener. Default: `messaging` */
  queue?: string;
  /** The jobs of its own `queue` a worker runs at once. Default: `messaging.queueConcurrency` */
  concurrency?: number;
  /** The attempts of handing it a message before the message is marked as failed. Default: `messaging.inbox.maxAttempts` */
  attempts?: number;
};

/** Handles a stored message, retried when it throws, so it may run more than once for a message. */
export type MessageHandler = (
  message: ReceivedMessage,
  context: MessageDeliveryContext
) => unknown | Promise<unknown>;

/** A listener with its handler. */
export type MessageListener = MessageListenerOptions & {
  handler: MessageHandler;
};

const LISTENERS = Symbol.for('appweaver.MessageListeners');
const globals = globalThis as {
  [LISTENERS]?: Map<string, MessageListener>;
};
const listeners = (globals[LISTENERS] ??= new Map<string, MessageListener>());

/**
 * Listens to the messages received on the channels of the `messaging` config: a message passing the filter is stored
 * as an `InboundMessage` record and handed to the handler at least once, also after a restart, by a job of the queue
 * or directly. The `id` of the message is the same on every delivery, so a handler doing something once checks it.
 * Needs the `@appweaver/data` module and `messaging.inbox.enabled`. Register it when the application starts, i.e. in
 * a file of its `main` part.
 *
 * @example
 * onMessage(
 *   { name: 'shipped-orders', channel: 'inbox', filter: { from: '*@amazon.com', subject: /shipped/i } },
 *   async (message) => orders.markShipped(message.subject!, message.receivedAt)
 * );
 *
 * @param {MessageListenerOptions} options - The name of the listener, its channels, its filter and its delivery.
 * @param {MessageHandler} handler - Handles a message. A thrown error has the message handed to it again.
 * @return {Function} Removes the listener, its stored messages kept.
 * @throws {ConfigurationError} `CONFIGURATION_INVALID` for a name another listener has, an empty one or one longer
 * than 255 characters.
 */
export function onMessage(
  options: MessageListenerOptions,
  handler: MessageHandler
): () => void {
  if (!options.name || options.name.length > LISTENER_NAME_MAX_LENGTH) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `The name of the message listener '${options.name}' is empty or longer than ${LISTENER_NAME_MAX_LENGTH} characters`
    );
  }
  if (listeners.has(options.name)) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `The message listener '${options.name}' is already registered, name each listener differently`
    );
  }
  listeners.set(options.name, { ...options, handler });
  return () => removeMessageListener(options.name);
}

/**
 * Removes a listener, or every listener, i.e. between the cases of a test. Its stored messages are kept.
 *
 * @param {string} [name] - The name of the listener, every one when missing.
 */
export function removeMessageListener(name?: string): void {
  if (name === undefined) {
    listeners.clear();
  } else {
    listeners.delete(name);
  }
}

/**
 * Returns the registered listeners by name.
 *
 * @return {ReadonlyMap<string, MessageListener>} The listeners.
 */
export function messageListeners(): ReadonlyMap<string, MessageListener> {
  return listeners;
}

/**
 * Returns the listeners a message is handed to: the ones of its channel whose filter it passes. A listener whose own
 * `match` throws is left out, the others still taking the message.
 *
 * @param {InboundMessage} message - The message.
 * @return {MessageListener[]} The listeners.
 */
export function matchingListeners(message: InboundMessage): MessageListener[] {
  return [...listeners.values()].filter((listener) => {
    try {
      return (
        listensOn(listener, message.channel) &&
        matchesFilter(message, listener.filter)
      );
    } catch (e) {
      logger.error(
        { err: e, channel: message.channel, listener: listener.name },
        'The filter of a message listener failed, the message is not handed to it'
      );
      return false;
    }
  });
}

/** Tells whether a listener listens on a channel. */
export function listensOn(listener: MessageListener, channel: string): boolean {
  return (
    listener.channel === undefined ||
    [listener.channel].flat().includes(channel)
  );
}

/**
 * Tells whether a message passes a filter.
 *
 * @param {InboundMessage} message - The message.
 * @param {MessageFilter} [filter={}] - The rules, every given one having to match.
 * @return {boolean} `true` when the message passes.
 */
export function matchesFilter(
  message: InboundMessage,
  filter: MessageFilter = {}
): boolean {
  const {
    kind,
    from,
    to,
    subject,
    text,
    hasAttachments,
    skipAutoSubmitted,
    match
  } = filter;
  return (
    (kind === undefined || [kind].flat().includes(message.kind)) &&
    (from === undefined || matchesAny(from, [message.from.address], true)) &&
    (to === undefined ||
      matchesAny(
        to,
        message.to.map(({ address }) => address),
        true
      )) &&
    (subject === undefined ||
      matchesAny(subject, [message.subject ?? ''], false)) &&
    (text === undefined || matchesAny(text, [message.text ?? ''], false)) &&
    (hasAttachments === undefined ||
      hasAttachments === (message.attachments?.length ?? 0) > 0) &&
    (!skipAutoSubmitted || !message.email?.autoSubmitted) &&
    (match === undefined || match(message))
  );
}

/** Tells whether one of the values matches one of the rules. */
function matchesAny(
  rules: MessageMatch | MessageMatch[],
  values: string[],
  whole: boolean
): boolean {
  return [rules]
    .flat()
    .some((rule) => values.some((value) => matchesRule(rule, value, whole)));
}

/**
 * Matches a `*` pattern by finding its parts in order. A regular expression backtracks for minutes on a long body
 * repeating the first part.
 */
function matchesPattern(
  pattern: string,
  value: string,
  whole: boolean
): boolean {
  const parts = pattern.split('*');
  const last = whole ? parts.pop()! : '';
  let position = 0;
  if (whole) {
    const first = parts.shift()!;
    if (!value.startsWith(first)) {
      return false;
    }
    position = first.length;
  }
  for (const part of parts) {
    const index = value.indexOf(part, position);
    if (index < 0) {
      return false;
    }
    position = index + part.length;
  }
  return value.length - position >= last.length && value.endsWith(last);
}

/** A text rule matches the whole value (an address) or a part of it (a subject), without the case. */
function matchesRule(
  rule: MessageMatch,
  value: string,
  whole: boolean
): boolean {
  if (rule instanceof RegExp) {
    // A global expression keeps the position of its last match
    rule.lastIndex = 0;
    return rule.test(value);
  }
  if (rule.includes('*')) {
    return matchesPattern(rule.toLowerCase(), value.toLowerCase(), whole);
  }
  const text = value.toLowerCase();
  const expected = rule.toLowerCase();
  if (!whole) {
    return text.includes(expected);
  }
  // An address rule without a mailbox is a domain, taking its subdomains too
  return expected.includes('@') || !text.includes('@')
    ? text === expected
    : text.endsWith(`@${expected}`) || text.endsWith(`.${expected}`);
}
