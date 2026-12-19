import { ErrorCode } from '@appweaver/common';
import {
  audioFormat,
  AudioOptions,
  AudioSource,
  parseAudioConfig,
  parseAudioSource,
  parseBitrate,
  probeArguments,
  transcodeArguments
} from '../../utils/audio-util';

const options = (values: Partial<AudioOptions> = {}): AudioOptions => ({
  normalize: false,
  keepMetadata: false,
  ...values
});

const source = (values: Partial<AudioSource> = {}): AudioSource => ({
  codec: 'mp3',
  sampleRate: 44100,
  channels: 2,
  bitrate: 192000,
  durationMs: 3000,
  ...values
});

/** The value following an argument, `undefined` for an argument that is not given. */
const argument = (args: string[], name: string) =>
  args.includes(name) ? args[args.indexOf(name) + 1] : undefined;

const transcode = (
  mimeType: string,
  from: Partial<AudioSource> = {},
  to: Partial<AudioOptions> = {}
) =>
  transcodeArguments(
    audioFormat(mimeType)!,
    source(from),
    options(to),
    '/tmp/input',
    '/tmp/output'
  );

describe('audio-util', () => {
  describe('audioFormat', () => {
    test.each([
      ['audio/mpeg', 'mp3'],
      ['audio/mp4', 'ipod'],
      ['audio/x-m4a', 'ipod'],
      ['audio/aac', 'adts'],
      ['audio/ogg', 'ogg'],
      ['audio/opus', 'ogg'],
      ['audio/webm', 'webm'],
      ['audio/wav', 'wav'],
      ['audio/flac', 'flac']
    ])('writes %s with the %s muxer', (mimeType, muxer) => {
      expect(audioFormat(mimeType)?.muxer).toBe(muxer);
    });

    test.each(['audio/midi', 'video/mp4', 'constructor', '__proto__'])(
      'has no format for %s',
      (mimeType) => {
        expect(audioFormat(mimeType)).toBeUndefined();
      }
    );
  });

  describe('parseBitrate', () => {
    test.each([
      [64000, 64000],
      ['64000', 64000],
      ['64k', 64000],
      [' 128 K ', 128000],
      ['1.5m', 1500000]
    ])('parses %p', (value, bitrate) => {
      expect(parseBitrate(value)).toBe(bitrate);
    });

    test.each([0, -1, NaN, '', 'fast', '64kb', '0k', null, undefined, {}])(
      'rejects %p',
      (value) => {
        expect(parseBitrate(value)).toBeUndefined();
      }
    );
  });

  describe('parseAudioConfig', () => {
    test('parses the units of a config', () => {
      expect(
        parseAudioConfig({
          bitrate: '64k',
          channels: 1,
          sampleRate: 22050,
          normalize: true,
          maxDuration: '10m',
          keepMetadata: true
        })
      ).toEqual({
        bitrate: 64000,
        channels: 1,
        sampleRate: 22050,
        normalize: true,
        maxDurationMs: 600000,
        keepMetadata: true
      });
    });

    test('leaves the options of an empty config unset', () => {
      expect(parseAudioConfig({})).toEqual({
        normalize: false,
        keepMetadata: false
      });
    });

    test.each([
      [{ bitrate: 'fast' }, 'audio.bitrate'],
      [{ maxDuration: 'long' }, 'audio.maxDuration'],
      [{ maxDuration: 0 }, 'audio.maxDuration'],
      [{ channels: 0 }, 'audio.channels'],
      [{ channels: 1.5 }, 'audio.channels'],
      [{ sampleRate: -44100 }, 'audio.sampleRate']
    ])('rejects the config %p', (config, key) => {
      expect(() => parseAudioConfig(config)).toThrow(
        expect.objectContaining({
          code: ErrorCode.ConfigurationInvalid,
          message: expect.stringContaining(key)
        })
      );
    });
  });

  describe('probeArguments', () => {
    test('reads the file in its format only', () => {
      const args = probeArguments(audioFormat('audio/mp4')!, '/tmp/input');

      expect(argument(args, '-f')).toBe('mov');
      expect(argument(args, '-protocol_whitelist')).toBe('file');
      expect(argument(args, '-i')).toBe('/tmp/input');
    });
  });

  describe('parseAudioSource', () => {
    test('reads the audio stream', () => {
      expect(
        parseAudioSource(
          JSON.stringify({
            streams: [
              {
                codec_name: 'mp3',
                sample_rate: '44100',
                channels: 2,
                bit_rate: '192000'
              }
            ],
            format: { duration: '3.030204', bit_rate: '193848' }
          })
        )
      ).toEqual({
        codec: 'mp3',
        sampleRate: 44100,
        channels: 2,
        bitrate: 192000,
        durationMs: 3030
      });
    });

    test('takes the bitrate of the file for a stream without one', () => {
      const audio = parseAudioSource(
        JSON.stringify({
          streams: [
            { codec_name: 'vorbis', sample_rate: '48000', channels: 1 }
          ],
          format: { bit_rate: '96000' }
        })
      );

      expect(audio?.bitrate).toBe(96000);
    });

    test('leaves the duration and the bitrate of a recording unknown', () => {
      expect(
        parseAudioSource(
          JSON.stringify({
            streams: [
              { codec_name: 'opus', sample_rate: '48000', channels: 1 }
            ],
            format: {}
          })
        )
      ).toEqual({
        codec: 'opus',
        sampleRate: 48000,
        channels: 1,
        bitrate: undefined,
        durationMs: undefined
      });
    });

    test.each([
      ['no stream', { streams: [], format: {} }],
      ['no streams at all', {}],
      [
        'a stream of another format',
        { streams: [{ codec_name: 'mp3', sample_rate: '0', channels: 0 }] }
      ],
      ['a stream without a codec', { streams: [{ sample_rate: '8000' }] }],
      [
        'a stream without a rate',
        { streams: [{ codec_name: 'mp3', sample_rate: ' ', channels: 2 }] }
      ]
    ])('finds no audio in %s', (_name, probe) => {
      expect(parseAudioSource(JSON.stringify(probe))).toBeUndefined();
    });

    test('finds no audio in an output that is not JSON', () => {
      expect(parseAudioSource('')).toBeUndefined();
    });
  });

  describe('transcodeArguments', () => {
    test('reads the upload and writes the output in its format', () => {
      const args = transcode('audio/mpeg');

      expect(argument(args, '-f')).toBe('mp3');
      expect(argument(args, '-i')).toBe('/tmp/input');
      expect(argument(args, '-map')).toBe('0:a:0');
      expect(argument(args, '-c:a')).toBe('libmp3lame');
      expect(args.slice(-3)).toEqual(['-f', 'mp3', '/tmp/output']);
    });

    test('removes the tags unless they are kept', () => {
      expect(argument(transcode('audio/mpeg'), '-map_metadata')).toBe('-1');
      expect(
        argument(
          transcode('audio/mpeg', {}, { keepMetadata: true }),
          '-map_metadata'
        )
      ).toBe('0');
    });

    test('keeps the bitrate, the channels and the rate of the upload', () => {
      const args = transcode('audio/mpeg');

      expect(argument(args, '-b:a')).toBe('192000');
      expect(args).not.toContain('-ac');
      expect(args).not.toContain('-ar');
      expect(args).not.toContain('-af');
      expect(args).not.toContain('-t');
    });

    test('lowers the bitrate, the channels and the rate', () => {
      const args = transcode(
        'audio/mpeg',
        {},
        { bitrate: 64000, channels: 1, sampleRate: 22050 }
      );

      expect(argument(args, '-b:a')).toBe('64000');
      expect(argument(args, '-ac')).toBe('1');
      expect(argument(args, '-ar')).toBe('22050');
    });

    test('never raises the bitrate, the channels and the rate', () => {
      const args = transcode(
        'audio/mpeg',
        { bitrate: 64000, channels: 1, sampleRate: 22050 },
        { bitrate: 320000, channels: 2, sampleRate: 48000 }
      );

      expect(argument(args, '-b:a')).toBe('64000');
      expect(args).not.toContain('-ac');
      expect(args).not.toContain('-ar');
    });

    test('leaves the bitrate to the encoder when none is known', () => {
      expect(
        transcode('audio/webm', { codec: 'opus', bitrate: undefined })
      ).not.toContain('-b:a');
    });

    test('sets no bitrate for a lossless format', () => {
      expect(
        transcode('audio/flac', { codec: 'flac' }, { bitrate: 64000 })
      ).not.toContain('-b:a');
    });

    test('takes the next rate an encoder accepts', () => {
      expect(
        argument(transcode('audio/mpeg', {}, { sampleRate: 10000 }), '-ar')
      ).toBe('11025');
      expect(
        argument(
          transcode(
            'audio/webm',
            { codec: 'vorbis', sampleRate: 96000 },
            { sampleRate: 64000 }
          ),
          '-ar'
        )
      ).toBe('48000');
      expect(
        argument(
          transcode('audio/wav', { codec: 'pcm_s16le' }, { sampleRate: 10000 }),
          '-ar'
        )
      ).toBe('10000');
    });

    test('normalizes the loudness at the rate of the upload', () => {
      const args = transcode('audio/mpeg', {}, { normalize: true });

      expect(argument(args, '-af')).toMatch(/^loudnorm=/);
      expect(argument(args, '-ar')).toBe('44100');
    });

    test('cuts an upload of an unknown duration after the limit', () => {
      expect(
        argument(
          transcode(
            'audio/webm',
            { codec: 'opus', durationMs: undefined },
            { maxDurationMs: 60000 }
          ),
          '-t'
        )
      ).toBe('61');
      expect(
        transcode('audio/mpeg', {}, { maxDurationMs: 60000 })
      ).not.toContain('-t');
    });

    test.each([
      ['audio/ogg', 'opus', 'libopus'],
      ['audio/ogg', 'vorbis', 'libvorbis'],
      ['audio/ogg', 'flac', 'libvorbis'],
      ['audio/opus', 'vorbis', 'libopus'],
      ['audio/webm', 'vorbis', 'libopus'],
      ['audio/mp4', 'alac', 'aac'],
      ['audio/aac', 'aac', 'aac'],
      ['audio/wav', 'pcm_s24le', 'pcm_s24le'],
      ['audio/wav', 'adpcm_ms', 'pcm_s16le'],
      ['audio/flac', 'flac', 'flac']
    ])('encodes %s of the codec %s with %s', (mimeType, codec, encoder) => {
      expect(argument(transcode(mimeType, { codec }), '-c:a')).toBe(encoder);
    });

    test('writes the index of an M4A at its start', () => {
      expect(argument(transcode('audio/mp4'), '-movflags')).toBe('+faststart');
    });
  });
});
