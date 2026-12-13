import { findReplacedPackages } from '../../upgrade/replaced-packages';

describe('replaced-packages', () => {
  describe('findReplacedPackages', () => {
    test('selects a replaced package with its replacement', () => {
      expect(
        findReplacedPackages({ '@sinclair/typebox': '0.34.49', other: '1.0.0' })
      ).toEqual([{ name: '@sinclair/typebox', replacement: 'typebox' }]);
    });

    test('selects nothing without a replaced package', () => {
      expect(findReplacedPackages({ typebox: '1.4.7' })).toEqual([]);
    });
  });
});
