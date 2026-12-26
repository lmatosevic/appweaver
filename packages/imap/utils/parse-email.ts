import PostalMime from 'postal-mime';
import {
  InboundMessage,
  MessageAddress,
  MessageAttachmentContent
} from '@appweaver/common';

/** A parsed email with the content of its files. */
export type ParsedEmail = {
  message: Omit<
    InboundMessage,
    'channel' | 'providerMessageId' | 'receivedAt'
  > & {
    /** The `Date` header, when the email has a valid one */
    sentAt?: Date;
  };
  files: MessageAttachmentContent[];
};

/** The `Precedence` values of the emails a program sends to many. */
const BULK_PRECEDENCE = ['bulk', 'junk', 'list', 'auto_reply'];

/**
 * Parses the source of an email (RFC 5322) into the parts of a received message. The files get the IDs `1`, `2`, ...
 * in the order of the source, so a file is found again by parsing the same source.
 *
 * @param {Buffer} source - The source of the email.
 * @return {Promise<ParsedEmail>} The message without the values of its mailbox, and its files.
 */
export async function parseEmail(source: Buffer): Promise<ParsedEmail> {
  const email = await PostalMime.parse(source, {
    attachmentEncoding: 'arraybuffer'
  });
  const headers: Record<string, string> = {};
  for (const { key, value } of email.headers) {
    // The name is written by the sender: one of the prototype of an object is no header it already has
    if (key === '__proto__') {
      continue;
    }
    const decoded = PostalMime.decodeWords(value);
    // A header given more than once keeps every value, a line each
    headers[key] = Object.hasOwn(headers, key)
      ? `${headers[key]}\n${decoded}`
      : decoded;
  }
  const references = (email.references ?? '').split(/\s+/).filter(Boolean);
  const files = email.attachments.map(
    (attachment, index): MessageAttachmentContent => {
      const content = toBuffer(attachment.content);
      return {
        id: String(index + 1),
        contentType: attachment.mimeType,
        size: content.length,
        ...(attachment.filename ? { filename: attachment.filename } : {}),
        ...(attachment.contentId ? { contentId: attachment.contentId } : {}),
        content
      };
    }
  );
  const sentAt = email.date ? new Date(email.date) : undefined;
  const from = addresses(email.from ? [email.from] : [])[0];
  const cc = addresses(email.cc);
  const replyTo = addresses(email.replyTo);

  return {
    message: {
      kind: 'email',
      from: from ?? { address: email.returnPath ?? '' },
      to: addresses(email.to),
      ...(threadId(email.messageId, email.inReplyTo, references)
        ? { threadId: threadId(email.messageId, email.inReplyTo, references) }
        : {}),
      ...(email.subject !== undefined ? { subject: email.subject } : {}),
      ...(email.text !== undefined ? { text: email.text } : {}),
      ...(email.html !== undefined ? { html: email.html } : {}),
      ...(files.length
        ? {
            attachments: files.map(({ content: _content, ...file }) => file)
          }
        : {}),
      email: {
        ...(email.messageId ? { messageId: email.messageId } : {}),
        ...(email.inReplyTo ? { inReplyTo: email.inReplyTo } : {}),
        ...(references.length ? { references } : {}),
        ...(cc.length ? { cc } : {}),
        ...(replyTo.length ? { replyTo } : {}),
        headers,
        autoSubmitted: isAutoSubmitted(headers)
      },
      ...(sentAt && !Number.isNaN(sentAt.getTime()) ? { sentAt } : {})
    },
    files
  };
}

/** The addresses of a header, the ones of a group among them. */
function addresses(
  values: PostalMime.Address[] | undefined = []
): MessageAddress[] {
  return values
    .flatMap((value) => value.group ?? [value])
    .filter(({ address }) => address)
    .map(({ address, name }) => ({ address, ...(name ? { name } : {}) }));
}

/** The first email of the conversation: of its references, else the one it answers, else itself. */
function threadId(
  messageId: string | undefined,
  inReplyTo: string | undefined,
  references: string[]
): string | undefined {
  return references[0] ?? inReplyTo ?? messageId;
}

/** Tells whether a program sent the email: an auto-reply, a bounce, a mailing list (RFC 3834). */
function isAutoSubmitted(headers: Record<string, string>): boolean {
  const autoSubmitted = headers['auto-submitted']?.trim().toLowerCase();
  return (
    (autoSubmitted !== undefined && autoSubmitted !== 'no') ||
    BULK_PRECEDENCE.includes(headers.precedence?.trim().toLowerCase()) ||
    ['list-id', 'x-autoreply', 'x-autorespond'].some((name) =>
      Object.hasOwn(headers, name)
    )
  );
}

function toBuffer(content: ArrayBuffer | Uint8Array | string): Buffer {
  return typeof content === 'string'
    ? Buffer.from(content)
    : Buffer.from(content as Uint8Array);
}
