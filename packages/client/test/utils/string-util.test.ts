import { capitalize } from '../../utils/string-util';

describe('string-util', () => {
  describe('capitalize', () => {
    test('writes the first character in upper case', () => {
      expect(capitalize('relationCreate')).toBe('RelationCreate');
      expect(capitalize('')).toBe('');
    });
  });
});
