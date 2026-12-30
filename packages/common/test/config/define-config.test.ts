import { Type } from 'typebox';
import { CONFIG_NAME } from '../../constants';
import { ConfigurationError } from '../../errors';
import { Duration, Size } from '../../utils';
import { WrittenNumber } from '../../config/config-file';
import {
  configOverrides,
  configSections,
  configSource,
  defineConfig,
  readConfig,
  readConfigText,
  readRawConfig,
  sectionPrefix,
  setConfigDefaults,
  setRawConfig,
  splitRecordEntry
} from '../../config/define-config';

/** Prefixes the flattened keys the way the loader stores them. */
const raw = (values: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      `_${CONFIG_NAME}_${key}`,
      value
    ])
  ) as Record<string, any>;

let sectionId = 0;

/** A section path no other case defines, since a key belongs to one section only. */
const uniqueSection = (name: string) => `${name}${++sectionId}`;

describe('define-config', () => {
  afterEach(() => {
    setRawConfig({}, {});
    setConfigDefaults({});
    for (const key of Object.keys(configOverrides)) {
      delete configOverrides[key];
    }
  });

  describe('sectionPrefix', () => {
    test('flattens a dotted path into an upper snake case prefix', () => {
      expect(sectionPrefix('server')).toBe('SERVER_');
      expect(sectionPrefix('storage.gcs')).toBe('STORAGE_GCS_');
      expect(sectionPrefix('security.apiKey')).toBe('SECURITY_API_KEY_');
      expect(sectionPrefix('security.account.twoFactor')).toBe(
        'SECURITY_ACCOUNT_TWO_FACTOR_'
      );
    });
  });

  describe('defineConfig', () => {
    test('reads the values of the JSON files under the section prefix', () => {
      const section = uniqueSection('json');
      const prefix = sectionPrefix(section);
      setRawConfig(raw({ [`${prefix}NAME`]: 'From JSON' }), {});

      const values = defineConfig(section, { NAME: Type.String() });

      expect(values.NAME).toBe('From JSON');
    });

    test('prefers the environment over the JSON files', () => {
      const section = uniqueSection('env');
      const prefix = sectionPrefix(section);
      setRawConfig(
        raw({ [`${prefix}NAME`]: 'From JSON' }),
        raw({ [`${prefix}NAME`]: 'From Env' })
      );

      const values = defineConfig(section, { NAME: Type.String() });

      expect(values.NAME).toBe('From Env');
    });

    test('converts the environment strings by the schema of the key', () => {
      const section = uniqueSection('convert');
      const prefix = sectionPrefix(section);
      setRawConfig(
        {},
        raw({
          [`${prefix}PORT`]: '8080',
          [`${prefix}ENABLED`]: 'yes',
          [`${prefix}HOSTS`]: 'a,b,c'
        })
      );

      const values = defineConfig(section, {
        PORT: Type.Integer(),
        ENABLED: Type.Boolean(),
        HOSTS: Type.Array(Type.String())
      });

      expect(values).toEqual({
        PORT: 8080,
        ENABLED: true,
        HOSTS: ['a', 'b', 'c']
      });
    });

    test('reads a JSON array of the environment and rejects an ambiguous list', () => {
      const section = uniqueSection('arrays');
      const prefix = sectionPrefix(section);
      setRawConfig({}, raw({ [`${prefix}HOSTS`]: '["a,b", "c"]' }));

      expect(
        defineConfig(section, { HOSTS: Type.Array(Type.String()) }).HOSTS
      ).toEqual(['a,b', 'c']);

      const ambiguous = uniqueSection('arrays');
      setRawConfig(
        {},
        raw({ [`${sectionPrefix(ambiguous)}HOSTS`]: '"a","b"' })
      );

      expect(
        () =>
          defineConfig(ambiguous, { HOSTS: Type.Array(Type.String()) }).HOSTS
      ).toThrow('is a quoted item of the comma-separated list');
    });

    test('applies the defaults of the schema to the missing and empty values', () => {
      const section = uniqueSection('defaults');
      const prefix = sectionPrefix(section);
      setRawConfig(raw({ [`${prefix}PATH`]: '' }), {});

      const values = defineConfig(section, {
        PATH: Type.String({ default: './storage' }),
        LIMIT: Type.Integer({ default: 10 }),
        NOTE: Type.Optional(Type.String())
      });

      expect(values).toEqual({ PATH: './storage', LIMIT: 10 });
    });

    test('reads a key from the environment variable it is mapped from', () => {
      const section = uniqueSection('mapped');
      setRawConfig({}, raw({ MAPPED_SOURCE: 'staging' }));

      const values = defineConfig(section, {
        ENV: Type.String({ default: 'prod', mapFrom: 'MAPPED_SOURCE' })
      });

      expect(values.ENV).toBe('staging');
    });

    test('derives values with the transform of the section', () => {
      const section = uniqueSection('transform');

      const values = defineConfig(
        section,
        { PATTERN: Type.String({ default: '<srcPath>/*.ts' }) },
        {
          transform: (parsed) => ({
            PATTERN: parsed.PATTERN.replace('<srcPath>', './src')
          })
        }
      );

      expect(values.PATTERN).toBe('./src/*.ts');
    });

    test('parses the section once, on the first access', () => {
      const section = uniqueSection('lazy');
      const prefix = sectionPrefix(section);
      const transform = jest.fn((parsed) => parsed);

      const values = defineConfig(
        section,
        { NAME: Type.String({ default: 'first' }) },
        { transform }
      );
      expect(transform).not.toHaveBeenCalled();

      expect(values.NAME).toBe('first');
      setRawConfig({}, raw({ [`${prefix}NAME`]: 'second' }));
      expect(values.NAME).toBe('first');
      expect(transform).toHaveBeenCalledTimes(1);
    });

    test('returns the overrides of the flattened keys over the parsed values', () => {
      const section = uniqueSection('override');
      const prefix = sectionPrefix(section);
      const values = defineConfig(section, {
        NAME: Type.String({ default: 'parsed' })
      });

      configOverrides[`${prefix}NAME`] = 'overridden';
      expect(values.NAME).toBe('overridden');

      delete configOverrides[`${prefix}NAME`];
      expect(values.NAME).toBe('parsed');
    });

    test('returns a frozen object with enumerable keys', () => {
      const values = defineConfig(uniqueSection('frozen'), {
        NAME: Type.String({ default: 'value' })
      });

      expect(Object.isFrozen(values)).toBe(true);
      expect({ ...values }).toEqual({ NAME: 'value' });
    });

    test('registers the section', () => {
      const section = uniqueSection('registered');

      defineConfig(section, { NAME: Type.String({ default: 'value' }) });

      expect(configSections.get(`${section}:NAME`)).toMatchObject({
        section,
        prefix: sectionPrefix(section)
      });
    });

    test('registers both definitions of a path with their own keys', () => {
      const section = uniqueSection('shared');

      defineConfig(section, { FIRST: Type.String({ default: 'a' }) });
      defineConfig(section, { SECOND: Type.String({ default: 'b' }) });

      const definitions = [...configSections.values()].filter(
        (definition) => definition.section === section
      );
      expect(definitions).toHaveLength(2);
    });

    test('lets a section be defined again, i.e. by a reloaded module', () => {
      const section = uniqueSection('reloaded');
      defineConfig(section, { NAME: Type.String({ default: 'a' }) });

      expect(
        defineConfig(section, { NAME: Type.String({ default: 'b' }) }).NAME
      ).toBe('b');
    });

    test('rejects a key that another section already declares', () => {
      const section = uniqueSection('owner');
      defineConfig(`${section}.child`, { NAME: Type.String({ default: 'a' }) });

      expect(() =>
        defineConfig(section, { CHILD_NAME: Type.String({ default: 'b' }) })
      ).toThrow(ConfigurationError);
    });

    test('reads the durations and sizes as milliseconds and bytes, in the records and lists too', () => {
      const section = uniqueSection('units');
      const prefix = sectionPrefix(section);
      setRawConfig(
        raw({
          [`${prefix}TTL`]: '15m',
          [`${prefix}LIMITS_SMALL_SIZE`]: '64KB',
          [`${prefix}LIMITS_BIG_SIZE`]: 1024,
          [`${prefix}STEPS`]: ['1s', 250]
        }),
        raw({ [`${prefix}MAX`]: '5MB', [`${prefix}DELAY`]: '1500' })
      );

      const values = defineConfig(section, {
        TTL: Duration(),
        DELAY: Duration(),
        MAX: Size(),
        FALLBACK: Duration({ default: '2h' }),
        UNSET: Type.Optional(Duration()),
        LIMITS: Type.Record(Type.String(), Type.Object({ size: Size() })),
        STEPS: Type.Array(Duration())
      });

      expect(values.TTL).toBe(900_000);
      expect(values.DELAY).toBe(1500);
      expect(values.MAX).toBe(5 * 1024 ** 2);
      expect(values.FALLBACK).toBe(7_200_000);
      expect(values.UNSET).toBeUndefined();
      expect(values.LIMITS).toEqual({
        small: { size: 65_536 },
        big: { size: 1024 }
      });
      expect(values.STEPS).toEqual([1000, 250]);
    });

    test('names a value that is not a duration or a size, or under the minimum', () => {
      const section = uniqueSection('badunits');
      const prefix = sectionPrefix(section);
      setRawConfig(
        {},
        raw({ [`${prefix}TTL`]: 'soon', [`${prefix}MAX`]: 'big' })
      );
      const short = uniqueSection('shortunits');
      setRawConfig(
        raw({ [`${sectionPrefix(short)}TTL`]: '500ms' }),
        raw({ [`${prefix}TTL`]: 'soon', [`${prefix}MAX`]: 'big' })
      );

      const values = defineConfig(section, { TTL: Duration(), MAX: Size() });
      const tooShort = defineConfig(short, {
        TTL: Duration({ minimum: 1000 })
      });

      expect(() => values.TTL).toThrow(
        `${prefix}TTL (config.${section}.ttl): must be a duration`
      );
      expect(() => values.TTL).toThrow(
        `${prefix}MAX (config.${section}.max): must be a size`
      );
      expect(() => tooShort.TTL).toThrow('must be 1000 ms or more');
    });

    test('names the minimum of an integer under it, not the format of the unit', () => {
      const section = uniqueSection('lowunits');
      const prefix = sectionPrefix(section);
      setRawConfig(raw({ [`${prefix}TTL`]: 500, [`${prefix}MAX`]: 10 }), {});

      const values = defineConfig(section, {
        TTL: Duration({ minimum: 1000 }),
        MAX: Size({ minimum: 1024 })
      });

      expect(() => values.TTL).toThrow(
        `${prefix}TTL (config.${section}.ttl): must be 1000 ms or more`
      );
      expect(() => values.TTL).toThrow(
        `${prefix}MAX (config.${section}.max): must be 1024 bytes or more`
      );
    });

    test('converts an override, failing for one that is not a duration or under the minimum', () => {
      const section = uniqueSection('overunits');
      const prefix = sectionPrefix(section);
      const values = defineConfig(section, {
        TTL: Duration({ default: '1s', minimum: 100 }),
        MAX: Type.Optional(Size())
      });

      configOverrides[`${prefix}TTL`] = '2m';
      configOverrides[`${prefix}MAX`] = '';
      expect(values.TTL).toBe(120_000);
      expect(values.MAX).toBeUndefined();

      configOverrides[`${prefix}TTL`] = 'later';
      expect(() => values.TTL).toThrow(
        `${prefix}TTL: must be a duration, not "later"`
      );
      configOverrides[`${prefix}TTL`] = 50;
      expect(() => values.TTL).toThrow(`${prefix}TTL: must be 100 ms or more`);
    });

    test('names the environment variable and the JSON path of an invalid value', () => {
      const section = uniqueSection('invalid');
      const prefix = sectionPrefix(section);
      setRawConfig({}, raw({ [`${prefix}MAX_SIZE`]: 'many' }));

      const values = defineConfig(section, { MAX_SIZE: Type.Integer() });

      expect(() => values.MAX_SIZE).toThrow(ConfigurationError);
      expect(() => values.MAX_SIZE).toThrow(
        `${prefix}MAX_SIZE (config.${section}.maxSize)`
      );
    });

    test('names only the invalid values, not the keys with a default', () => {
      const section = uniqueSection('defaulted');
      const prefix = sectionPrefix(section);
      setRawConfig({}, raw({ [`${prefix}PORT`]: 'abc' }));

      const values = defineConfig(section, {
        PORT: Type.Integer(),
        HOST: Type.String({ default: 'localhost' })
      });

      expect(() => values.PORT).toThrow(
        `Invalid config of section "${section}": ${prefix}PORT (config.${section}.port): must be integer`
      );
    });
    describe('record keys', () => {
      const levels = Type.Record(
        Type.String(),
        Type.Union([Type.Literal('trace'), Type.Literal('error')]),
        { default: {} }
      );

      test('reads every entry of the JSON files from its own key', () => {
        const section = uniqueSection('record');
        const prefix = sectionPrefix(section);
        setRawConfig(
          raw({
            [`${prefix}LEVELS_DATABASE`]: 'trace',
            [`${prefix}LEVELS_RATE_LIMIT`]: 'error'
          }),
          {}
        );

        const values = defineConfig(section, { LEVELS: levels });

        expect(values.LEVELS).toEqual({
          database: 'trace',
          rateLimit: 'error'
        });
      });

      test('reads an entry whose name has a digit before a letter', () => {
        const section = uniqueSection('record');
        const prefix = sectionPrefix(section);
        setRawConfig(
          raw({ [`${prefix}LEVELS_GPT4O`]: 'trace' }),
          raw({ [`${prefix}LEVELS`]: 'gpt4o:error,model2x:trace' })
        );

        const values = defineConfig(section, { LEVELS: levels });

        expect(values.LEVELS).toEqual({ gpt4o: 'error', model2x: 'trace' });
      });

      test('reads the name:value pairs of the environment string', () => {
        const section = uniqueSection('record');
        const prefix = sectionPrefix(section);
        setRawConfig(
          {},
          raw({ [`${prefix}LEVELS`]: 'database:trace, rateLimit : error,bad' })
        );

        const values = defineConfig(section, { LEVELS: levels });

        expect(values.LEVELS).toEqual({
          database: 'trace',
          rateLimit: 'error'
        });
      });

      test('overrides the entries of the JSON files with the environment', () => {
        const section = uniqueSection('record');
        const prefix = sectionPrefix(section);
        setRawConfig(
          raw({
            [`${prefix}LEVELS_DATABASE`]: 'trace',
            [`${prefix}LEVELS_CACHE`]: 'trace'
          }),
          raw({
            [`${prefix}LEVELS`]: 'cache:error',
            [`${prefix}LEVELS_DATABASE`]: 'error'
          })
        );

        const values = defineConfig(section, { LEVELS: levels });

        expect(values.LEVELS).toEqual({ database: 'error', cache: 'error' });
      });

      test('defaults without an entry', () => {
        const values = defineConfig(uniqueSection('record'), {
          LEVELS: levels
        });

        expect(values.LEVELS).toEqual({});
      });

      test('rejects an invalid entry', () => {
        const section = uniqueSection('record');
        const prefix = sectionPrefix(section);
        setRawConfig({}, raw({ [`${prefix}LEVELS_CACHE`]: 'loud' }));

        const values = defineConfig(section, { LEVELS: levels });

        expect(() => values.LEVELS).toThrow(ConfigurationError);
      });

      test('tells the source of the entries', () => {
        const section = uniqueSection('record');
        const prefix = sectionPrefix(section);
        defineConfig(section, { LEVELS: levels, NAME: Type.String() });

        setRawConfig(raw({ [`${prefix}LEVELS_CACHE`]: 'trace' }), {});
        expect(configSource(`${prefix}LEVELS`)).toBe('json');

        setRawConfig({}, raw({ [`${prefix}LEVELS_CACHE`]: 'trace' }));
        expect(configSource(`${prefix}LEVELS`)).toBe('env');

        setRawConfig(raw({ [`${prefix}NAME_CACHE`]: 'x' }), {});
        expect(configSource(`${prefix}NAME`)).toBe('default');
      });

      describe('of objects', () => {
        const endpoints = Type.Record(
          Type.String(),
          Type.Object({
            preset: Type.Optional(Type.String()),
            apiKey: Type.Optional(Type.String()),
            key: Type.Optional(Type.String()),
            timeout: Type.Optional(Type.Integer()),
            capabilities: Type.Optional(Type.Array(Type.String())),
            stream: Type.Optional(Type.Boolean())
          }),
          { default: {} }
        );

        test('reads every property of an entry from its own key', () => {
          const section = uniqueSection('objects');
          const prefix = sectionPrefix(section);
          setRawConfig(
            raw({
              [`${prefix}ENDPOINTS_LOCAL_PRESET`]: 'ollama',
              [`${prefix}ENDPOINTS_OPEN_ROUTER_API_KEY`]: 'secret',
              [`${prefix}ENDPOINTS_OPEN_ROUTER_CAPABILITIES`]: ['tools']
            }),
            raw({
              [`${prefix}ENDPOINTS_LOCAL_TIMEOUT`]: '5000',
              [`${prefix}ENDPOINTS_LOCAL_CAPABILITIES`]: 'tools,images',
              [`${prefix}ENDPOINTS_LOCAL_STREAM`]: 'yes',
              [`${prefix}ENDPOINTS_UNKNOWN`]: 'ignored',
              [`${prefix}ENDPOINTS`]: 'local:ignored'
            })
          );

          const values = defineConfig(section, { ENDPOINTS: endpoints });

          expect(values.ENDPOINTS).toEqual({
            local: {
              preset: 'ollama',
              timeout: 5000,
              capabilities: ['tools', 'images'],
              stream: true
            },
            openRouter: { apiKey: 'secret', capabilities: ['tools'] }
          });
        });

        test('reads a property that is a record entry by entry', () => {
          const section = uniqueSection('objects');
          const prefix = sectionPrefix(section);
          const channels = Type.Record(
            Type.String(),
            Type.Object({
              host: Type.Optional(Type.String()),
              timeout: Type.Optional(Type.Integer()),
              options: Type.Optional(Type.Record(Type.String(), Type.Unknown()))
            }),
            { default: {} }
          );
          setRawConfig(
            raw({
              [`${prefix}CHANNELS_INBOX_HOST`]: 'imap.test',
              [`${prefix}CHANNELS_INBOX_OPTIONS_TLS_REJECT_UNAUTHORIZED`]: false,
              [`${prefix}CHANNELS_INBOX_OPTIONS_RETRIES`]: 3,
              [`${prefix}CHANNELS_SMS_OPTIONS_MESSAGING_SERVICE_SID`]: 'MG1'
            }),
            raw({
              [`${prefix}CHANNELS_INBOX_OPTIONS_RETRIES`]: '5',
              [`${prefix}CHANNELS_INBOX_OPTIONS_TIMEOUT`]: '10',
              [`${prefix}CHANNELS_SMS_OPTIONS_SANDBOX`]: 'true',
              [`${prefix}CHANNELS_SMS_TIMEOUT`]: '2000'
            })
          );

          const values = defineConfig(section, { CHANNELS: channels });

          expect(values.CHANNELS).toEqual({
            inbox: {
              host: 'imap.test',
              options: {
                tlsRejectUnauthorized: false,
                // Of the environment, which gives a text
                retries: '5',
                timeout: '10'
              }
            },
            sms: {
              timeout: 2000,
              options: { messagingServiceSid: 'MG1', sandbox: true }
            }
          });
        });
      });

      describe('splitRecordEntry', () => {
        test('names the entry of a record of values', () => {
          expect(splitRecordEntry(levels, 'RATE_LIMIT')).toEqual({
            entry: 'rateLimit'
          });
        });

        test('keeps a digit before a letter of a flattened name', () => {
          expect(splitRecordEntry(levels, 'GPT4O')).toEqual({ entry: 'gpt4o' });
          expect(splitRecordEntry(levels, 'S3_BUCKET2X')).toEqual({
            entry: 's3Bucket2x'
          });
        });

        test('takes the longest property ending the name', () => {
          const record = Type.Record(
            Type.String(),
            Type.Object({ key: Type.String(), apiKey: Type.String() })
          );

          expect(splitRecordEntry(record, 'MAIN_API_KEY')).toEqual({
            entry: 'main',
            field: 'apiKey'
          });
          expect(splitRecordEntry(record, 'MAIN_KEY')).toEqual({
            entry: 'main',
            field: 'key'
          });
          expect(splitRecordEntry(record, 'KEY')).toBeUndefined();
        });

        test('names the key of a property that is a record', () => {
          const record = Type.Record(
            Type.String(),
            Type.Object({
              timeout: Type.Optional(Type.Integer()),
              options: Type.Optional(Type.Record(Type.String(), Type.Unknown()))
            })
          );

          expect(
            splitRecordEntry(record, 'MY_INBOX_OPTIONS_TLS_REJECT_UNAUTHORIZED')
          ).toEqual({
            entry: 'myInbox',
            field: 'options',
            key: 'tlsRejectUnauthorized'
          });
          // An option named like a property stays an option
          expect(splitRecordEntry(record, 'INBOX_OPTIONS_TIMEOUT')).toEqual({
            entry: 'inbox',
            field: 'options',
            key: 'timeout'
          });
          expect(splitRecordEntry(record, 'INBOX_TIMEOUT')).toEqual({
            entry: 'inbox',
            field: 'timeout'
          });
          expect(splitRecordEntry(record, 'OPTIONS_TIMEOUT')).toEqual({
            entry: 'options',
            field: 'timeout'
          });
          // The property as a whole, which only a JSON file gives
          expect(splitRecordEntry(record, 'INBOX_OPTIONS')).toEqual({
            entry: 'inbox',
            field: 'options'
          });
        });
      });
    });
  });

  describe('null values', () => {
    test('fail the check instead of becoming the string null', () => {
      const section = uniqueSection('nulls');
      const prefix = sectionPrefix(section);
      setRawConfig(
        raw({ [`${prefix}ORIGIN`]: ['https://app.test', null] }),
        {}
      );

      const values = defineConfig(section, {
        ORIGIN: Type.Array(Type.String(), { default: [] })
      });

      expect(() => values.ORIGIN).toThrow(`${prefix}ORIGIN`);
    });
  });

  describe('setConfigDefaults', () => {
    test('replaces the default of a schema, under the JSON files and the environment', () => {
      const section = uniqueSection('moduleDefaults');
      const prefix = sectionPrefix(section);
      setRawConfig(
        raw({ [`${prefix}JSON`]: 'json', [`${prefix}BOTH`]: 'json' }),
        raw({ [`${prefix}ENV`]: 'env', [`${prefix}BOTH`]: 'env' })
      );
      const values = defineConfig(section, {
        PLAIN: Type.String({ default: 'schema' }),
        UNTOUCHED: Type.String({ default: 'schema' }),
        JSON: Type.String({ default: 'schema' }),
        ENV: Type.String({ default: 'schema' }),
        BOTH: Type.String({ default: 'schema' }),
        ENABLED: Type.Boolean({ default: false }),
        NAMES: Type.Array(Type.String(), { default: [] })
      });

      setConfigDefaults({
        [section]: {
          plain: 'module',
          json: 'module',
          env: 'module',
          both: 'module',
          enabled: true,
          names: ['a', 'b']
        }
      });

      expect({ ...values }).toEqual({
        PLAIN: 'module',
        UNTOUCHED: 'schema',
        JSON: 'json',
        ENV: 'env',
        BOTH: 'env',
        ENABLED: true,
        NAMES: ['a', 'b']
      });
      expect(readRawConfig(`${prefix}PLAIN`)).toBe('module');
      expect(configSource(`${prefix}PLAIN`)).toBe('module');
      expect(configSource(`${prefix}JSON`)).toBe('json');
      expect(configSource(`${prefix}ENV`)).toBe('env');
      expect(configSource(`${prefix}UNTOUCHED`)).toBe('default');
    });

    test('parses again a section read before the defaults were set', () => {
      const section = uniqueSection('moduleDefaults');
      const values = defineConfig(section, {
        LIMIT: Type.Integer({ default: 5 })
      });
      expect(values.LIMIT).toBe(5);

      setConfigDefaults({ [section]: { limit: 20 } });
      expect(values.LIMIT).toBe(20);
      const parsed = values.LIMIT;

      // The same defaults keep the parsed section
      setConfigDefaults({ [section]: { limit: 20 } });
      expect(values.LIMIT).toBe(parsed);

      setConfigDefaults({});
      expect(values.LIMIT).toBe(5);
    });

    test('gives the entries of a record, each overridden by the JSON files and the environment', () => {
      const section = uniqueSection('moduleDefaults');
      const prefix = sectionPrefix(section);
      setRawConfig(
        raw({ [`${prefix}LEVELS_DATABASE`]: 'error' }),
        raw({ [`${prefix}LEVELS`]: 'web:error' })
      );
      const values = defineConfig(section, {
        LEVELS: Type.Record(
          Type.String(),
          Type.Union([Type.Literal('trace'), Type.Literal('error')]),
          { default: {} }
        )
      });

      setConfigDefaults({
        [section]: { levels: { database: 'trace', app: 'trace', web: 'trace' } }
      });

      expect(values.LEVELS).toEqual({
        database: 'error',
        app: 'trace',
        web: 'error'
      });
      expect(configSource(`${prefix}LEVELS`)).toBe('env');
      setRawConfig({}, {});
      expect(configSource(`${prefix}LEVELS`)).toBe('module');
    });

    test('fails on a default its key does not accept', () => {
      const section = uniqueSection('moduleDefaults');
      const values = defineConfig(section, {
        LIMIT: Type.Integer({ default: 5 })
      });

      setConfigDefaults({ [section]: { limit: 'many' } });

      expect(() => values.LIMIT).toThrow(ConfigurationError);
    });
  });

  describe('configSource', () => {
    test('tells the source of a value', () => {
      setRawConfig(
        raw({ SRC_JSON: 'a', SRC_BOTH: 'b' }),
        raw({ SRC_BOTH: 'c' })
      );
      configOverrides.SRC_OVERRIDE = 1;

      expect(configSource('SRC_JSON')).toBe('json');
      expect(configSource('SRC_BOTH')).toBe('env');
      expect(configSource('SRC_OVERRIDE')).toBe('override');
      expect(configSource('SRC_MISSING')).toBe('default');
    });
  });

  describe('readConfig', () => {
    test('reads the parsed value of a declared key', () => {
      const section = uniqueSection('read');
      const prefix = sectionPrefix(section);
      defineConfig(section, { LIMIT: Type.Integer({ default: 5 }) });

      expect(readConfig(`${prefix}LIMIT`)).toBe(5);
    });

    test('reads the keys of a section path defined by two packages', () => {
      const section = uniqueSection('shared');
      const prefix = sectionPrefix(section);
      defineConfig(section, { FIRST: Type.Integer({ default: 1 }) });
      defineConfig(section, { SECOND: Type.Integer({ default: 2 }) });

      expect(readConfig(`${prefix}FIRST`)).toBe(1);
      expect(readConfig(`${prefix}SECOND`)).toBe(2);
    });

    test('reads the raw value of a key no section declares', () => {
      setRawConfig(raw({ CUSTOM_KEY: 'json' }), raw({ CUSTOM_KEY: 'env' }));

      expect(readConfig('CUSTOM_KEY')).toBe('env');
    });
  });

  describe('readRawConfig', () => {
    test('reads the environment over the JSON files', () => {
      setRawConfig(
        raw({ RAW_KEY: 'json', ONLY_JSON: 1 }),
        raw({ RAW_KEY: 'env' })
      );

      expect(readRawConfig('RAW_KEY')).toBe('env');
      expect(readRawConfig('ONLY_JSON')).toBe(1);
    });

    test('skips the empty values and returns the overrides first', () => {
      setRawConfig(raw({ RAW_EMPTY: 'json' }), raw({ RAW_EMPTY: '' }));
      expect(readRawConfig('RAW_EMPTY')).toBe('json');

      configOverrides.RAW_EMPTY = 'override';
      expect(readRawConfig('RAW_EMPTY')).toBe('override');
      expect(readRawConfig('RAW_MISSING')).toBeUndefined();
    });
  });

  // A YAML file reads `+385911234567` and `007` as numbers, which the loader keeps with their text
  describe('numbers written unlike their value', () => {
    const phone = new WrittenNumber(385911234567, '+385911234567');
    const code = new WrittenNumber(7, '007');
    const ratio = new WrittenNumber(1, '1.0');
    const thousand = new WrittenNumber(1000, '1e3');

    test('gives a string key the written text, any other key the number', () => {
      const section = uniqueSection('written');
      const prefix = sectionPrefix(section);
      setRawConfig(
        raw({
          [`${prefix}SENDER`]: phone,
          [`${prefix}CODE`]: code,
          [`${prefix}NAME`]: 5000,
          [`${prefix}RATIO`]: ratio,
          [`${prefix}PORT`]: thousand,
          [`${prefix}TIMEOUT`]: thousand,
          [`${prefix}MAX_SIZE`]: thousand,
          [`${prefix}MIXED`]: code,
          [`${prefix}NULLABLE`]: code
        }),
        {}
      );

      const values = defineConfig(section, {
        SENDER: Type.String(),
        CODE: Type.Optional(Type.String()),
        NAME: Type.String(),
        RATIO: Type.Number(),
        PORT: Type.Integer(),
        TIMEOUT: Duration(),
        MAX_SIZE: Size(),
        MIXED: Type.Union([Type.String(), Type.Number()]),
        NULLABLE: Type.Union([Type.String(), Type.Null()])
      });

      expect({ ...values }).toEqual({
        SENDER: '+385911234567',
        CODE: '007',
        NAME: '5000',
        RATIO: 1,
        PORT: 1000,
        TIMEOUT: 1000,
        MAX_SIZE: 1000,
        MIXED: 7,
        NULLABLE: '007'
      });
    });

    test('gives the text to the strings of a list, a record and its objects', () => {
      const section = uniqueSection('written');
      const prefix = sectionPrefix(section);
      setRawConfig(
        raw({
          [`${prefix}PHONES`]: [phone, 'none', 5],
          [`${prefix}PORTS`]: [thousand, 80],
          [`${prefix}CODES_FIRST`]: code,
          [`${prefix}LIMITS_FIRST`]: thousand,
          [`${prefix}GATEWAYS_MAIN_SENDER`]: phone,
          [`${prefix}GATEWAYS_MAIN_RETRIES`]: code,
          [`${prefix}GATEWAYS_MAIN_HEADERS_TRACE`]: code
        }),
        {}
      );

      const values = defineConfig(section, {
        PHONES: Type.Array(Type.String()),
        PORTS: Type.Array(Type.Integer()),
        CODES: Type.Record(Type.String(), Type.String()),
        LIMITS: Type.Record(Type.String(), Type.Integer()),
        GATEWAYS: Type.Record(
          Type.String(),
          Type.Object({
            sender: Type.String(),
            retries: Type.Integer(),
            headers: Type.Optional(Type.Record(Type.String(), Type.String()))
          })
        )
      });

      expect({ ...values }).toEqual({
        PHONES: ['+385911234567', 'none', '5'],
        PORTS: [1000, 80],
        CODES: { first: '007' },
        LIMITS: { first: 1000 },
        GATEWAYS: {
          main: {
            sender: '+385911234567',
            retries: 7,
            headers: { trace: '007' }
          }
        }
      });
    });

    test('reads a key no section declares as the number, or as its text', () => {
      setRawConfig(
        raw({
          WRITTEN_PHONE: phone,
          WRITTEN_LIST: [code, 8, 'x'],
          WRITTEN_PORT: 5000
        }),
        {}
      );

      expect(readRawConfig('WRITTEN_PHONE')).toBe(385911234567);
      expect(readConfig('WRITTEN_PHONE')).toBe(385911234567);
      expect(readRawConfig('WRITTEN_LIST')).toEqual([7, 8, 'x']);
      expect(readConfigText('WRITTEN_PHONE')).toBe('+385911234567');
      expect(readConfigText('WRITTEN_LIST')).toEqual(['007', 8, 'x']);
      expect(readConfigText('WRITTEN_PORT')).toBe(5000);
      expect(readConfigText('WRITTEN_MISSING')).toBeUndefined();
    });

    test('reads a declared key as its section parsed it', () => {
      const section = uniqueSection('written');
      const prefix = sectionPrefix(section);
      setRawConfig(raw({ [`${prefix}PORT`]: thousand }), {});
      defineConfig(section, { PORT: Type.Integer() });

      expect(readConfigText(`${prefix}PORT`)).toBe(1000);
    });
  });
});
