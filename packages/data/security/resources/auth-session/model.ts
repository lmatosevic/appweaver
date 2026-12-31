import { sessionStoreConfig } from '@appweaver/core';
import { createModel } from '../../../factory/create-model';
import { keepsTable } from '../../../database/database-config';

// The database store is the one `auto` selects without a shared memory, i.e. in an environment without Redis
const shouldCreateModel =
  ['auto', 'database'].includes(sessionStoreConfig.PROVIDER) ||
  keepsTable('AuthSession');

export default shouldCreateModel
  ? createModel({
      name: 'AuthSession',
      audit: {
        createdById: false
      },
      scalars: {
        sid: {
          type: 'string',
          maxLength: 64,
          unique: true
        },
        // The ID of the user as a string, whatever the type of the IDs of the auth model
        userId: {
          type: 'string',
          maxLength: 64
        },
        // From the user agent of the sign-in, only to tell the sessions apart in their list
        label: {
          type: 'string',
          maxLength: 200,
          required: false
        },
        state: {
          type: 'json'
        },
        // Counts the updates, so one is written only over the state it read
        version: {
          type: 'int',
          default: 0
        },
        expiresAt: {
          type: 'dateTime'
        }
      },
      // Deleting the expired sessions filters by the expiration, their list by the user
      index: [['expiresAt'], ['userId']]
    })
  : undefined;
