import { createPolicy, createService } from '@appweaver/data';

export { default as inboundMessage } from './inbound-message/model';
export { default as inboundMessageDelivery } from './inbound-message-delivery/model';
export { default as messageCursor } from './message-cursor/model';

export const inboundMessageService = createService({
  modelName: 'InboundMessage'
});
export const inboundMessageDeliveryService = createService({
  modelName: 'InboundMessageDelivery'
});
export const messageCursorService = createService({
  modelName: 'MessageCursor'
});

/** The messages, their deliveries and the cursors are written by the module only, and read by the code of the application. */
export const inboundMessagePolicy = createPolicy({
  modelName: 'InboundMessage',
  checkAccess: () => false
});
export const inboundMessageDeliveryPolicy = createPolicy({
  modelName: 'InboundMessageDelivery',
  checkAccess: () => false
});
export const messageCursorPolicy = createPolicy({
  modelName: 'MessageCursor',
  checkAccess: () => false
});
