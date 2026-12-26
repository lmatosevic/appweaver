import { createPolicy, createService } from '@appweaver/data';

export { default as outboundMessage } from './outbound-message/model';

export const outboundMessageService = createService({
  modelName: 'OutboundMessage'
});

/** The sent messages are written by the module only, and read by the code of the application. */
export const outboundMessagePolicy = createPolicy({
  modelName: 'OutboundMessage',
  checkAccess: () => false
});
