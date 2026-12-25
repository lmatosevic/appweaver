import { createModel } from '@appweaver/data';
import { audit, body, channel, text } from '../model-util';

// A message sent on a channel storing its sent messages, with what its provider answered or why it failed
export default createModel({
  name: 'SentMessage',
  id: { type: 'string', generator: 'uuid(7)' },
  audit,
  scalars: {
    channel,
    toAddress: { type: 'string', maxLength: 512 },
    // The sender the message named, otherwise the address of its channel
    fromAddress: text(512),
    subject: text(1000),
    bodyText: body,
    bodyHtml: body,
    // The files of the message without their content
    media: { type: 'json', required: false },
    providerOptions: { type: 'json', required: false },
    // `queued` until its provider took it (`sent`) or the last attempt failed (`failed`)
    status: {
      type: 'enum',
      values: ['queued', 'sent', 'failed'],
      default: 'queued'
    },
    attempts: { type: 'int', default: 0, minimum: 0 },
    // The ID of the message at its provider and the state it accepted it in
    providerMessageId: text(512),
    providerStatus: text(64),
    providerData: { type: 'json', required: false },
    lastError: text(2000),
    sentAt: { type: 'dateTime', required: false }
  },
  index: [
    ['channel', 'createdAt'],
    ['channel', 'providerMessageId']
  ]
});
