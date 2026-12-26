import { createModel } from '@appweaver/data';
import { LISTENER_NAME_MAX_LENGTH } from '../../config';
import { audit, channel, text } from '../model-util';

// A stored message handed to one listener, until its handler finished or gave up
export default createModel({
  name: 'InboundMessageDelivery',
  id: { type: 'string', generator: 'uuid(7)' },
  audit,
  scalars: {
    // The ID of the `InboundMessage` record
    messageId: { type: 'string', maxLength: 36 },
    channel,
    // The name of the listener the message is handed to
    listener: { type: 'string', maxLength: LISTENER_NAME_MAX_LENGTH },
    status: {
      type: 'enum',
      values: ['pending', 'processed', 'failed'],
      default: 'pending'
    },
    attempts: { type: 'int', default: 0, minimum: 0 },
    lastError: text(2000),
    // Until when the worker running its handler holds the record, renewed while the handler runs
    leasedUntil: { type: 'dateTime', required: false },
    processedAt: { type: 'dateTime', required: false }
  },
  unique: [['messageId', 'listener']],
  index: [['status', 'updatedAt']]
});
