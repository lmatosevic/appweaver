import { createPolicy, createService } from '@appweaver/data';

export { default as blockchainEvent } from './blockchain-event/model';
export { default as blockchainCursor } from './blockchain-cursor/model';

export const blockchainEventService = createService({
  modelName: 'BlockchainEvent'
});
export const blockchainCursorService = createService({
  modelName: 'BlockchainCursor'
});

/** The events and the cursors are written by the module only, and read by the code of the application. */
export const blockchainEventPolicy = createPolicy({
  modelName: 'BlockchainEvent',
  checkAccess: () => false
});
export const blockchainCursorPolicy = createPolicy({
  modelName: 'BlockchainCursor',
  checkAccess: () => false
});
