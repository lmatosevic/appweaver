import { createPolicy, createService } from '@appweaver/data';

export { default as sentMessage } from './sent-message/model';

export const sentMessageService = createService({ modelName: 'SentMessage' });

/** The sent messages are written by the module only, and read by the code of the application. */
export const sentMessagePolicy = createPolicy({
  modelName: 'SentMessage',
  checkAccess: () => false
});
