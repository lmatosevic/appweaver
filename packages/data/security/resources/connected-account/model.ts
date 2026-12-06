import { uncapitalize } from '@appweaver/common';
import { createModel } from '../../../factory/create-model';
import { resourceAuthModel, usesConnectedAccounts } from '../../helper';
import { keepsTable } from '../../../database/database-config';

const authModel = resourceAuthModel();

const shouldCreateModel =
  usesConnectedAccounts() || keepsTable('ConnectedAccount');

export default shouldCreateModel
  ? createModel({
      name: 'ConnectedAccount',
      // Cascades from the auth model, so it is soft deleted together with it
      softDelete: !!authModel?.config.softDelete,
      audit: {
        createdById: false
      },
      scalars: {
        provider: {
          type: 'string',
          maxLength: 255
        },
        providerAccountId: {
          type: 'string',
          maxLength: 255
        },
        scope: {
          type: 'string',
          required: false
        },
        lastLoginAt: {
          type: 'dateTime'
        }
      },
      ...(authModel
        ? {
            relations: {
              [uncapitalize(authModel.name)]: {
                model: authModel.name,
                type: 'manyToOne',
                mappedBy: 'connectedAccounts',
                // Connected accounts are meaningless without their user
                onDelete: 'cascade',
                input: {
                  type: 'none'
                },
                output: {
                  type: 'none'
                }
              }
            }
          }
        : {}),
      // A provider account may only ever be linked to a single user
      unique: [['provider', 'providerAccountId']]
    })
  : undefined;
