import { expandEnvVariables, parseEnvFile } from '../../config/env-file';
import { ConfigurationError } from '../../errors';

describe('env-file', () => {
  describe('parseEnvFile', () => {
    test('reads the variables of the lines declaring one', () => {
      const variables = parseEnvFile(
        [
          '# comment',
          'PLAIN=value',
          'SPACED = spaced value  ',
          'export EXPORTED=1',
          'COLON: yaml style',
          'EMPTY=',
          '  INDENTED=yes',
          'dotted.key-1=x',
          'not a variable',
          '=novalue',
          'SPACE KEY=1'
        ].join('\n')
      );

      expect(variables).toEqual({
        PLAIN: 'value',
        SPACED: 'spaced value',
        EXPORTED: '1',
        COLON: 'yaml style',
        EMPTY: '',
        INDENTED: 'yes',
        'dotted.key-1': 'x'
      });
      expect(Object.keys(variables)[0]).toBe('PLAIN');
    });

    test('ends an unquoted value at a comment', () => {
      expect(
        parseEnvFile(
          [
            'INLINE=text # comment',
            'HASH="a#b" # comment',
            'URL=http://host/path?a=b#frag'
          ].join('\n')
        )
      ).toEqual({ INLINE: 'text', HASH: 'a#b', URL: 'http://host/path?a=b' });
    });

    test('reads a quoted value without its quotes, over several lines too', () => {
      expect(
        parseEnvFile(
          [
            "SINGLE='single \\n $A'",
            'BACKTICK=`it\'s "quoted"`',
            'MULTI="first',
            'second"',
            'ESCAPED="say \\"hi\\""',
            'UNCLOSED="abc'
          ].join('\n')
        )
      ).toEqual({
        SINGLE: 'single \\n $A',
        BACKTICK: 'it\'s "quoted"',
        MULTI: 'first\nsecond',
        ESCAPED: 'say \\"hi\\"',
        UNCLOSED: '"abc'
      });
    });

    test('reads the line breaks written in a double quoted value only', () => {
      expect(
        parseEnvFile('DOUBLE="line\\nbreak\\rcr"\nPLAIN=line\\nbreak')
      ).toEqual({ DOUBLE: 'line\nbreak\rcr', PLAIN: 'line\\nbreak' });
    });

    test('reads the lines of any line ending', () => {
      expect(parseEnvFile('A=1\r\nB=2\rC=3\n')).toEqual({
        A: '1',
        B: '2',
        C: '3'
      });
    });

    test('keeps the last value of a variable given twice', () => {
      expect(parseEnvFile('A=1\nB=2\nA=3')).toEqual({ A: '3', B: '2' });
    });

    test('returns no variable for an empty file', () => {
      expect(parseEnvFile('')).toEqual({});
    });
  });

  describe('expandEnvVariables', () => {
    test('expands the references to the variables of the environment', () => {
      expect(
        expandEnvVariables(
          { URL: 'http://${HOST}:$PORT/${NAME}' },
          { HOST: 'h', PORT: '80' }
        )
      ).toEqual({ URL: 'http://h:80/' });
    });

    test('expands the references to the variables before them', () => {
      expect(
        expandEnvVariables(
          { FIRST: 'one', SECOND: '${FIRST}-two', THIRD: '$SECOND-three' },
          {}
        )
      ).toEqual({ FIRST: 'one', SECOND: 'one-two', THIRD: 'one-two-three' });
    });

    test('expands the references of the value a reference leads to', () => {
      const variables = { A: '${B}', B: '${C}', C: 'end' };

      expect(expandEnvVariables(variables, { ...variables })).toEqual({
        A: 'end',
        B: 'end',
        C: 'end'
      });
    });

    test('takes the default of an unset or empty variable', () => {
      expect(
        expandEnvVariables(
          {
            A: '${UNSET:-def}',
            B: '${UNSET-def}',
            C: '${EMPTY:-def}',
            D: '${SET:-def}',
            E: '${UNSET:-a-b:-c}',
            F: '${UNSET:-${SET}}'
          },
          { EMPTY: '', SET: 's' }
        )
      ).toEqual({ A: 'def', B: 'def', C: 'def', D: 's', E: 'a-b:-c', F: 's' });
    });

    test('takes the alternative of a set variable', () => {
      expect(
        expandEnvVariables(
          {
            A: '${SET:+alt}',
            B: '${UNSET:+alt}',
            C: '${SET+alt}',
            D: '${EMPTY:+alt}'
          },
          { EMPTY: '', SET: 's' }
        )
      ).toEqual({ A: 'alt', B: '', C: 'alt', D: '' });
    });

    test('keeps an escaped reference and a `$` starting none', () => {
      expect(
        expandEnvVariables(
          { A: '\\$HOME', B: '\\${HOME}', C: 'cost: $', D: 'a$' },
          { HOME: '/h' }
        )
      ).toEqual({ A: '$HOME', B: '${HOME}', C: 'cost: $', D: 'a$' });
    });

    test('takes another value of the environment as it is', () => {
      expect(
        expandEnvVariables(
          { A: 'file $X', B: '${A}!' },
          { A: 'from env $X', X: 'x' }
        )
      ).toEqual({ A: 'from env $X', B: 'from env x!' });
    });

    test('expands a variable the environment holds the same value of', () => {
      const variables = { A: '$X-1', B: '${A}-2' };

      expect(expandEnvVariables(variables, { ...variables, X: 'x' })).toEqual({
        A: 'x-1',
        B: 'x-1-2'
      });
      expect(variables).toEqual({ A: '$X-1', B: '${A}-2' });
    });

    test('expands a variable referring to itself to nothing', () => {
      const self = { A: '$A:/x', B: '$A' };
      const mutual = { A: '${B}', B: '${A}' };

      expect(expandEnvVariables(self, { ...self })).toEqual({
        A: ':/x',
        B: ':/x'
      });
      expect(expandEnvVariables(mutual, { ...mutual })).toEqual({
        A: '',
        B: ''
      });
    });

    test('expands a reference to a variable with null in its name', () => {
      expect(
        expandEnvVariables(
          { URL: '${nullable_host}:$null_port' },
          { nullable_host: 'h', null_port: '80' }
        )
      ).toEqual({ URL: 'h:80' });
    });

    test('throws for a reference that never ends', () => {
      const variables = { A: '$A:/x', B: '$A/bin' };

      expect(() => expandEnvVariables(variables, { ...variables })).toThrow(
        ConfigurationError
      );
      expect(() => expandEnvVariables(variables, { ...variables })).toThrow(
        'Invalid config: B is a reference of the .env files that never ends'
      );
    });

    test('throws for a reference that grows without an end', () => {
      const variables = { A: '$A$&$&', B: '$A$A-' };

      expect(() => expandEnvVariables(variables, { ...variables })).toThrow(
        ConfigurationError
      );
    });
  });
});
