import { createModel } from '@appweaver/data';
import { audit, body, channel, text } from '../model-util';

// A message received on a channel for a listener, stored once and handed to the handlers by its deliveries
export default createModel({
  name: 'InboundMessage',
  id: { type: 'string', generator: 'uuid(7)' },
  audit,
  scalars: {
    channel,
    // The kind of the message, i.e. `email` or `sms`
    kind: { type: 'string', maxLength: 32 },
    // The ID of the message at its provider, unique within its channel
    providerMessageId: { type: 'string', maxLength: 512 },
    threadId: text(512),
    fromAddress: { type: 'string', maxLength: 512 },
    fromName: text(512),
    // The recipients, as `{ address, name? }` objects
    recipients: { type: 'json', required: false },
    subject: text(1000),
    bodyText: body,
    bodyHtml: body,
    // The files of the message without their content, read from the provider on demand
    attachments: { type: 'json', required: false },
    // What only an email carries: its headers, its thread, its mailbox
    details: { type: 'json', required: false },
    providerData: { type: 'json', required: false },
    receivedAt: { type: 'dateTime' },
    status: {
      type: 'enum',
      values: ['received', 'processed', 'failed'],
      default: 'received'
    },
    processedAt: { type: 'dateTime', required: false }
  },
  unique: [['channel', 'providerMessageId']],
  index: [
    ['status', 'processedAt'],
    ['channel', 'receivedAt']
  ]
});
