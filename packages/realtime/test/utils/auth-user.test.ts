import { ErrorCode, ResourceError } from '@appweaver/common';

const mockService: { current?: { find: jest.Mock } } = {};
jest.mock('@appweaver/data', () => ({
  ...jest.requireActual('@appweaver/data'),
  resourceAuthService: () => mockService.current
}));

import { runAs } from '@appweaver/core';
import { currentApiKeyScope, loadAuthUser } from '../../utils/auth-user';

describe('auth-user', () => {
  describe('loadAuthUser', () => {
    test('loads the user without the password hash', async () => {
      mockService.current = {
        find: jest.fn().mockResolvedValue({ id: 1, passwordHash: 'hash' })
      };

      await expect(loadAuthUser(1)).resolves.toEqual({ id: 1 });
    });

    test('answers null for a deleted user', async () => {
      mockService.current = {
        find: jest.fn().mockRejectedValue(
          new ResourceError(ErrorCode.ResourceNotFound, 'Not found', {
            model: 'User',
            id: 1
          })
        )
      };

      await expect(loadAuthUser(1)).resolves.toBeNull();
    });

    test('throws any other error', async () => {
      mockService.current = {
        find: jest.fn().mockRejectedValue(new Error('down'))
      };

      await expect(loadAuthUser(1)).rejects.toThrow('down');
    });

    test('answers undefined without an auth model', async () => {
      mockService.current = undefined;

      await expect(loadAuthUser(1)).resolves.toBeUndefined();
    });
  });

  describe('currentApiKeyScope', () => {
    test('returns the scope of the API key of the call, never its hash', () => {
      const scope = { id: 3, roles: [{ id: 2 }], permissions: [] };

      expect(
        runAs(null, currentApiKeyScope, {
          apiKey: { ...scope, keyHash: 'hash', expiresAt: null }
        })
      ).toEqual({ ...scope, expiresAt: null });
      expect(runAs(null, currentApiKeyScope)).toBeNull();
    });
  });
});
