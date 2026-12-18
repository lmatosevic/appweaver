import { ErrorCode, VideoConfig } from '@appweaver/common';
import {
  parseVideoConfig,
  parseVideoSource,
  videoDemuxer,
  videoFormat,
  VideoOptions,
  videoProbeArguments,
  videoSize,
  VideoSource,
  videoTranscodeArguments
} from '../../utils/video-util';

const source = (values: Partial<VideoSource> = {}): VideoSource => ({
  codec: 'h264',
  width: 1920,
  height: 1080,
  fps: 30,
  durationMs: 10_000,
  ...values
});

const options = (config: VideoConfig = {}): VideoOptions =>
  parseVideoConfig(config);

/** The value following an argument, `undefined` when the argument is not set. */
const valueOf = (args: string[], name: string) =>
  args.includes(name) ? args[args.indexOf(name) + 1] : undefined;

const probeOutput = (
  stream: Record<string, unknown> | undefined,
  format: Record<string, unknown> = {}
) => JSON.stringify({ streams: stream ? [stream] : [], format });

describe('video-util', () => {
  describe('videoDemuxer', () => {
    test.each([
      ['video/mp4', 'mov'],
      ['video/quicktime', 'mov'],
      ['video/3gpp', 'mov'],
      ['video/webm', 'matroska'],
      ['video/x-matroska', 'matroska'],
      ['video/x-msvideo', 'avi'],
      ['video/mpeg', 'mpeg'],
      ['video/mp2t', 'mpegts']
    ])('reads %s with %s', (mimeType, demuxer) => {
      expect(videoDemuxer(mimeType)).toBe(demuxer);
    });

    test.each(['audio/mpeg', 'video/x-flv', 'constructor', '__proto__'])(
      'has none for %s',
      (mimeType) => {
        expect(videoDemuxer(mimeType)).toBeUndefined();
      }
    );
  });

  describe('videoFormat', () => {
    test('is MP4 by default', () => {
      expect(videoFormat()).toMatchObject({
        mimeType: 'video/mp4',
        extension: 'mp4',
        muxer: 'mp4',
        demuxer: 'mov'
      });
      expect(videoFormat({})).toBe(videoFormat({ format: 'mp4' }));
    });

    test('is WebM when asked for', () => {
      expect(videoFormat({ format: 'webm' })).toMatchObject({
        mimeType: 'video/webm',
        extension: 'webm',
        muxer: 'webm',
        demuxer: 'matroska'
      });
    });

    test.each(['avi', 'constructor'])('fails for the format %s', (format) => {
      expect(() => videoFormat({ format } as unknown as VideoConfig)).toThrow(
        expect.objectContaining({
          code: ErrorCode.ConfigurationInvalid,
          message: expect.stringContaining('video.format')
        })
      );
    });
  });

  describe('parseVideoConfig', () => {
    test('has the defaults of an empty config', () => {
      expect(parseVideoConfig({})).toEqual({
        format: videoFormat(),
        muted: false,
        keepMetadata: false,
        audioBitrate: 128_000,
        maxWidth: undefined,
        maxHeight: undefined,
        fps: undefined,
        bitrate: undefined,
        maxDurationMs: undefined
      });
    });

    test('parses the units of its values', () => {
      expect(
        parseVideoConfig({
          format: 'webm',
          maxWidth: 1280,
          maxHeight: 720,
          fps: 29.97,
          bitrate: '2500k',
          audioBitrate: 96_000,
          muted: true,
          keepMetadata: true,
          maxDuration: '10m'
        })
      ).toEqual({
        format: videoFormat({ format: 'webm' }),
        muted: true,
        keepMetadata: true,
        audioBitrate: 96_000,
        maxWidth: 1280,
        maxHeight: 720,
        fps: 29.97,
        bitrate: 2_500_000,
        maxDurationMs: 600_000
      });
    });

    test.each<[string, VideoConfig]>([
      ['bitrate', { bitrate: 'fast' }],
      ['audioBitrate', { audioBitrate: -1 }],
      ['maxDuration', { maxDuration: 'long' }],
      ['maxWidth', { maxWidth: 1 }],
      ['maxWidth', { maxWidth: 640.5 }],
      ['maxHeight', { maxHeight: 0 }],
      ['fps', { fps: 0 }],
      ['fps', { fps: Infinity }],
      ['format', { format: 'mkv' as 'mp4' }]
    ])('fails for an invalid %s', (key, config) => {
      expect(() => parseVideoConfig(config)).toThrow(
        expect.objectContaining({
          code: ErrorCode.ConfigurationInvalid,
          message: expect.stringContaining(`video.${key}`)
        })
      );
    });
  });

  describe('videoProbeArguments', () => {
    test('reads the first video stream of the file only, with its demuxer', () => {
      const args = videoProbeArguments('mov', '/tmp/input');

      expect(valueOf(args, '-f')).toBe('mov');
      expect(valueOf(args, '-protocol_whitelist')).toBe('file');
      expect(valueOf(args, '-select_streams')).toBe('v:0');
      expect(valueOf(args, '-i')).toBe('/tmp/input');
      expect(args.indexOf('-f')).toBeLessThan(args.indexOf('-i'));
    });
  });

  describe('parseVideoSource', () => {
    test('reads the stream of a video', () => {
      expect(
        parseVideoSource(
          probeOutput(
            {
              codec_name: 'h264',
              width: 1920,
              height: 1080,
              avg_frame_rate: '30000/1001',
              bit_rate: '4000000',
              disposition: { attached_pic: 0 }
            },
            { duration: '12.5', bit_rate: '4200000' }
          )
        )
      ).toEqual({
        codec: 'h264',
        width: 1920,
        height: 1080,
        fps: 30000 / 1001,
        bitrate: 4_000_000,
        durationMs: 12_500
      });
    });

    test('has the bitrate of the file for a stream without one, and no unknown value', () => {
      expect(
        parseVideoSource(
          probeOutput(
            {
              codec_name: 'vp9',
              width: 640,
              height: 360,
              avg_frame_rate: '0/0'
            },
            { bit_rate: '800000' }
          )
        )
      ).toEqual({
        codec: 'vp9',
        width: 640,
        height: 360,
        fps: undefined,
        bitrate: 800_000,
        durationMs: undefined
      });
    });

    test.each<[string, Record<string, unknown>]>([
      ['the side data', { side_data_list: [{}, { rotation: -90 }] }],
      ['the side data', { side_data_list: [{ rotation: 270 }] }],
      ['its tag', { tags: { rotate: '90' } }]
    ])('turns a video rotated by %s', (_name, rotation) => {
      expect(
        parseVideoSource(
          probeOutput({
            codec_name: 'hevc',
            width: 1920,
            height: 1080,
            ...rotation
          })
        )
      ).toMatchObject({ width: 1080, height: 1920 });
    });

    test.each<[string, Record<string, unknown>]>([
      ['upside down', { side_data_list: [{ rotation: 180 }] }],
      ['without a rotation', { side_data_list: 'none', tags: {} }]
    ])('keeps the size of a video %s', (_name, rotation) => {
      expect(
        parseVideoSource(
          probeOutput({
            codec_name: 'h264',
            width: 1920,
            height: 1080,
            ...rotation
          })
        )
      ).toMatchObject({ width: 1920, height: 1080 });
    });

    test.each<[string, string]>([
      ['an output that is not JSON', 'Invalid data'],
      ['a file without a video stream', probeOutput(undefined)],
      ['no stream at all', '{}'],
      ['a stream without a codec', probeOutput({ width: 640, height: 360 })],
      [
        'a stream without a size',
        probeOutput({ codec_name: 'h264', width: 0, height: '' })
      ],
      [
        'the cover of an audio file',
        probeOutput({
          codec_name: 'mjpeg',
          width: 600,
          height: 600,
          disposition: { attached_pic: 1 }
        })
      ]
    ])('is undefined for %s', (_name, output) => {
      expect(parseVideoSource(output)).toBeUndefined();
    });
  });

  describe('videoSize', () => {
    test('keeps a video within the limits at its size', () => {
      expect(videoSize(source(), options())).toBeUndefined();
      expect(
        videoSize(source(), options({ maxWidth: 1920, maxHeight: 2160 }))
      ).toBeUndefined();
    });

    test('scales down to the width, keeping the aspect ratio', () => {
      expect(videoSize(source(), options({ maxWidth: 1280 }))).toEqual({
        width: 1280,
        height: 720
      });
    });

    test('scales down to the smaller of both limits', () => {
      expect(
        videoSize(
          source({ width: 1080, height: 1920 }),
          options({ maxWidth: 1280, maxHeight: 720 })
        )
      ).toEqual({ width: 404, height: 720 });
    });

    test('gives an odd size even numbers', () => {
      expect(
        videoSize(source({ width: 1281, height: 721 }), options())
      ).toEqual({ width: 1280, height: 720 });
      expect(
        videoSize(
          source({ width: 641, height: 361 }),
          options({ maxWidth: 321 })
        )
      ).toEqual({ width: 320, height: 180 });
    });

    test('never goes under two pixels', () => {
      expect(
        videoSize(
          source({ width: 2000, height: 2 }),
          options({ maxWidth: 100 })
        )
      ).toEqual({ width: 100, height: 2 });
    });
  });

  describe('videoTranscodeArguments', () => {
    const transcode = (
      config: VideoConfig = {},
      values?: Partial<VideoSource>
    ) =>
      videoTranscodeArguments(
        'mov',
        source(values),
        options(config),
        '/tmp/input',
        '/tmp/output'
      );

    test('writes an MP4 of H.264 and AAC that plays from its start', () => {
      const args = transcode();

      expect(valueOf(args, '-f')).toBe('mov');
      expect(valueOf(args, '-protocol_whitelist')).toBe('file');
      expect(valueOf(args, '-i')).toBe('/tmp/input');
      expect(valueOf(args, '-c:v')).toBe('libx264');
      expect(valueOf(args, '-pix_fmt')).toBe('yuv420p');
      expect(valueOf(args, '-c:a')).toBe('aac');
      expect(valueOf(args, '-b:a')).toBe('128000');
      expect(valueOf(args, '-ac')).toBe('2');
      expect(valueOf(args, '-movflags')).toBe('+faststart');
      expect(args.slice(-3)).toEqual(['-f', 'mp4', '/tmp/output']);
      expect(args).not.toContain('-maxrate');
      expect(args).not.toContain('-vf');
      expect(args).not.toContain('-t');
    });

    test('maps the first video and audio streams, without tags, subtitles or chapters', () => {
      const args = transcode();

      expect(args.join(' ')).toContain('-map 0:v:0 -map 0:a:0?');
      expect(args).toEqual(expect.arrayContaining(['-sn', '-dn']));
      expect(valueOf(args, '-map_metadata')).toBe('-1');
      expect(valueOf(args, '-map_chapters')).toBe('-1');
    });

    test('keeps the tags when asked for', () => {
      expect(valueOf(transcode({ keepMetadata: true }), '-map_metadata')).toBe(
        '0'
      );
    });

    test('writes a WebM of VP9 and Opus', () => {
      const args = transcode({ format: 'webm' });

      expect(valueOf(args, '-c:v')).toBe('libvpx-vp9');
      expect(valueOf(args, '-b:v')).toBe('0');
      expect(valueOf(args, '-c:a')).toBe('libopus');
      expect(args).not.toContain('-movflags');
      expect(args.slice(-3)).toEqual(['-f', 'webm', '/tmp/output']);
    });

    test('caps the bitrate of the picture', () => {
      const mp4 = transcode({ bitrate: '2m' });
      expect(valueOf(mp4, '-maxrate')).toBe('2000000');
      expect(valueOf(mp4, '-bufsize')).toBe('4000000');

      expect(
        valueOf(transcode({ format: 'webm', bitrate: '2m' }), '-b:v')
      ).toBe('2000000');
    });

    test('removes the sound of a muted video', () => {
      const args = transcode({ muted: true });

      expect(args).toContain('-an');
      expect(args).not.toContain('0:a:0?');
      expect(args).not.toContain('-c:a');
    });

    test('scales down and lowers the frame rate', () => {
      expect(
        valueOf(transcode({ maxWidth: 1280, fps: 24 }, { fps: 60 }), '-vf')
      ).toBe('scale=1280:720,fps=24');
    });

    test('never raises the frame rate', () => {
      expect(transcode({ fps: 60 }, { fps: 30 })).not.toContain('-vf');
    });

    test('sets the frame rate of a video that does not tell its own', () => {
      expect(valueOf(transcode({ fps: 30 }, { fps: undefined }), '-vf')).toBe(
        'fps=30'
      );
    });

    test('cuts a video of an unknown duration right after the limit', () => {
      expect(
        valueOf(
          transcode({ maxDuration: '10s' }, { durationMs: undefined }),
          '-t'
        )
      ).toBe('11');
      expect(transcode({ maxDuration: '10s' })).not.toContain('-t');
    });
  });
});
