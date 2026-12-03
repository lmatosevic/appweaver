import { uncapitalize } from '@appweaver/common';
import { createModel } from '../../../factory/create-model';
import { isTwoFactorEnabled, resourceAuthModel } from '../../helper';

const authModel = resourceAuthModel();

// A device a user passed 2FA on, skipping the code there until it expires or is forgotten
export default isTwoFactorEnabled()
  ? createModel({
      name: 'TrustedDevice',
      // Cascades from the auth model, so it is soft deleted together with it
      softDelete: !!authModel?.config.softDelete,
      audit: {
        updatedAt: false,
        createdById: false
      },
      scalars: {
        // The SHA-256 of the device token, whose 256 random bits make a slow hash unnecessary
        tokenHash: {
          type: 'string',
          maxLength: 64,
          unique: true,
          hidden: true
        },
        // From the user agent of the sign-in, only to tell the devices apart in their list
        label: {
          type: 'string',
          maxLength: 200,
          required: false
        },
        lastUsedAt: {
          type: 'dateTime',
          required: false
        },
        expiresAt: {
          type: 'dateTime'
        }
      },
      ...(authModel
        ? {
            relations: {
              [uncapitalize(authModel.name)]: {
                model: authModel.name,
                type: 'manyToOne',
                mappedBy: 'trustedDevices',
                // A device is meaningless without its user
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
        : {})
    })
  : undefined;
