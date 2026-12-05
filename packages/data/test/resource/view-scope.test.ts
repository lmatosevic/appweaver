import { createPolicy } from '../../factory/create-policy';
import { currentView, runInView, viewPolicy } from '../../resource/view-scope';
import { resetContext } from '@appweaver/testing';

describe('view-scope', () => {
  beforeEach(() => {
    resetContext();
  });

  afterAll(() => {
    resetContext();
  });

  describe('runInView', () => {
    test('runs the function as it is without a view', () => {
      expect(runInView('Post', undefined, () => currentView('Post'))).toBe(
        undefined
      );
    });
  });

  describe('currentView', () => {
    test('reads the view of the call of its model only', () => {
      runInView('post', 'public', () => {
        expect(currentView('Post')).toBe('public');
        // A nested call of another model, i.e. the author of the post, runs outside of the view
        expect(currentView('User')).toBeUndefined();
      });
      expect(currentView('Post')).toBeUndefined();
    });
  });

  describe('viewPolicy', () => {
    test('reads the policy of the view of the call of its model only', () => {
      const userPolicy = createPolicy({
        modelName: 'User',
        view: 'public',
        readRestrictions: () => ({ enabled: true })
      });

      runInView('Post', 'public', () => {
        expect(viewPolicy('User')).toBeUndefined();
      });
      runInView('User', 'public', () => {
        expect(viewPolicy('User')).toBe(userPolicy);
      });
    });
  });
});
