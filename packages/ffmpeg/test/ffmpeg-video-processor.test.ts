import childProcess, { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { configOverrides, ErrorCode, VideoConfig } from '@appweaver/common';
import { FfmpegVideoProcessor } from '../ffmpeg-video-processor';
import { isBinaryAvailable } from '../utils/ffmpeg-util';

const available = isBinaryAvailable('ffmpeg') && isBinaryAvailable('ffprobe');
// The transcoding runs the binaries of FFmpeg, installed in the CI
const describeWithFfmpeg = available ? describe : describe.skip;

type Probe = {
  streams: {
    codec_name: string;
    codec_type: string;
    width?: number;
    height?: number;
    pix_fmt?: string;
    avg_frame_rate?: string;
    channels?: number;
    side_data_list?: unknown[];
  }[];
  format: {
    format_name: string;
    duration?: string;
    tags?: Record<string, string>;
  };
};

// Encoding the fixtures alone may take seconds on a busy machine. Over the timeout of `read`, which tells what hangs
jest.setTimeout(60_000);

let tempDir: string;

/** Reads a stream into a buffer, failing when it neither ends nor fails in time. */
function read(stream: Readable): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const timeout = setTimeout(() => reject(new Error('Not finished')), 50000);
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.on('end', () => {
      clearTimeout(timeout);
      resolve(Buffer.concat(chunks));
    });
    stream.on('error', (e) => {
      clearTimeout(timeout);
      reject(e);
    });
  });
}

/** A test picture with a tone, written to a file by the arguments of its format. */
function video(
  args: string[],
  { size = '320x240', seconds = 1, sound = true } = {}
): Buffer {
  const file = path.join(os.tmpdir(), `appweaver-fixture-${process.pid}`);
  try {
    execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `testsrc=duration=${seconds}:size=${size}:rate=30`,
      ...(sound
        ? ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`]
        : []),
      ...args,
      file
    ]);
    return fs.readFileSync(file);
  } finally {
    fs.rmSync(file, { force: true });
  }
}

const H264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'];
const mov = (args: string[] = [], options?: Parameters<typeof video>[1]) =>
  video([...H264, '-c:a', 'aac', ...args, '-f', 'mov'], options);

/** A video with the rotation a phone gives a portrait recording, its frames left as they are. */
function rotated(content: Buffer): Buffer {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-fixture-'));
  const input = path.join(dir, 'input.mov');
  const output = path.join(dir, 'output.mov');
  const rotate = (before: string[], after: string[]) =>
    execFileSync(
      'ffmpeg',
      [
        '-loglevel',
        'error',
        '-y',
        ...before,
        '-i',
        input,
        '-c',
        'copy',
        ...after,
        '-f',
        'mov',
        output
      ],
      { stdio: 'ignore' }
    );
  try {
    fs.writeFileSync(input, content);
    try {
      rotate(['-display_rotation', '90'], []);
    } catch {
      // FFmpeg before 6.0 has no such option, and takes the rotation as a tag
      rotate([], ['-metadata:s:v:0', 'rotate=90']);
    }
    return fs.readFileSync(output);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The streams, the format and the tags of a video content. */
function probe(content: Buffer): Probe {
  const file = path.join(os.tmpdir(), `appweaver-probe-${process.pid}`);
  try {
    fs.writeFileSync(file, content);
    return JSON.parse(
      execFileSync('ffprobe', [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_name,codec_type,width,height,pix_fmt,avg_frame_rate,channels:stream_side_data=rotation' +
          ':format=format_name,duration:format_tags',
        '-of',
        'json',
        file
      ]).toString()
    );
  } finally {
    fs.rmSync(file, { force: true });
  }
}

const streamOf = (content: Probe, type: string) =>
  content.streams.find((stream) => stream.codec_type === type);

describe('ffmpeg-video-processor', () => {
  test('runs the transcoding tests in the CI', () => {
    expect(available || !process.env.CI).toBe(true);
  });

  describe('assertAvailable', () => {
    afterEach(() => {
      jest.restoreAllMocks();
      delete configOverrides.FFMPEG_PROBE_PATH;
    });

    test('fails for a binary that cannot be run, which an instance not transcoding does without', () => {
      configOverrides.FFMPEG_PROBE_PATH = '/missing/ffprobe';
      // The run of ffmpeg is stubbed, so the one of ffprobe is reached without FFmpeg installed
      jest.spyOn(childProcess, 'execFileSync').mockImplementation((binary) => {
        if (binary === '/missing/ffprobe') {
          throw new Error(`spawnSync ${binary} ENOENT`);
        }
        return Buffer.alloc(0);
      });

      const processor = new FfmpegVideoProcessor();

      expect(processor.supports('video/quicktime')).toBe(true);
      expect(processor.output('video/quicktime')).toEqual({
        mimeType: 'video/mp4',
        extension: 'mp4'
      });
      expect(() => processor.assertAvailable()).toThrow(
        expect.objectContaining({
          code: ErrorCode.ConfigurationInvalid,
          message: expect.stringMatching(
            /video processor.*FFMPEG_PROBE_PATH.*VIDEO_PROVIDER=none/
          )
        })
      );
    });
  });
});

describeWithFfmpeg('ffmpeg-video-processor', () => {
  let processor: FfmpegVideoProcessor;

  const transcode = (content: Buffer, mimeType: string, config?: VideoConfig) =>
    read(processor.process(Readable.from([content]), mimeType, config));

  beforeAll(() => {
    processor = new FfmpegVideoProcessor();
  });

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-ffmpeg-test-'));
    configOverrides.FFMPEG_TEMP_DIR = tempDir;
  });

  afterEach(() => {
    // Every upload removes its temporary files, whether it is transcoded or fails
    const left = fs.readdirSync(tempDir);
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (left.length > 0) {
      throw new Error(`Temporary files left: ${left.join(', ')}`);
    }

    delete configOverrides.FFMPEG_TEMP_DIR;
    delete configOverrides.FFMPEG_PATH;
  });

  describe('supports', () => {
    test('supports the video types it reads', () => {
      expect(processor.supports('video/mp4')).toBe(true);
      expect(processor.supports('video/quicktime')).toBe(true);
      expect(processor.supports('video/x-msvideo')).toBe(true);
      expect(processor.supports('video/x-flv')).toBe(false);
      expect(processor.supports('audio/webm')).toBe(false);
    });
  });

  describe('output', () => {
    test('is the type of the format of the config', () => {
      expect(processor.output('video/quicktime')).toEqual({
        mimeType: 'video/mp4',
        extension: 'mp4'
      });
      expect(processor.output('video/mp4', { format: 'webm' })).toEqual({
        mimeType: 'video/webm',
        extension: 'webm'
      });
    });

    test('fails for a format it does not write', () => {
      expect(() =>
        processor.output('video/mp4', { format: 'avi' as 'mp4' })
      ).toThrow(
        expect.objectContaining({ code: ErrorCode.ConfigurationInvalid })
      );
    });
  });

  describe('process', () => {
    test('leaves an unsupported type as it is', () => {
      const stream = Readable.from([Buffer.from('text')]);

      expect(processor.process(stream, 'text/plain')).toBe(stream);
    });

    test('writes a MOV as an MP4 of H.264 and AAC, without its tags', async () => {
      const output = await transcode(
        mov(['-metadata', 'title=Holiday']),
        'video/quicktime'
      );

      const content = probe(output);
      expect(content.format.format_name).toContain('mp4');
      expect(content.format.tags?.title).toBeUndefined();
      expect(Number(content.format.duration)).toBeCloseTo(1, 0);
      expect(streamOf(content, 'video')).toMatchObject({
        codec_name: 'h264',
        width: 320,
        height: 240,
        pix_fmt: 'yuv420p'
      });
      expect(streamOf(content, 'audio')).toMatchObject({
        codec_name: 'aac',
        channels: 2
      });
      // The index before the content, so the video plays while it is downloaded
      expect(output.indexOf('moov')).toBeLessThan(output.indexOf('mdat'));
    });

    test('scales down, lowers the frame rate and keeps the tags by its config', async () => {
      const output = await transcode(
        mov(['-metadata', 'title=Holiday'], { size: '640x480' }),
        'video/quicktime',
        { maxWidth: 320, maxHeight: 320, fps: 15, keepMetadata: true }
      );

      const content = probe(output);
      expect(content.format.tags?.title).toBe('Holiday');
      expect(streamOf(content, 'video')).toMatchObject({
        width: 320,
        height: 240,
        avg_frame_rate: '15/1'
      });
    });

    test('turns a portrait recording of a phone the way it is shown', async () => {
      const content = rotated(mov([], { size: '640x360' }));

      const output = probe(
        await transcode(content, 'video/quicktime', { maxHeight: 320 })
      );

      // The fixture is rotated, whatever the version of FFmpeg that wrote it
      expect(streamOf(probe(content), 'video')?.side_data_list).toBeDefined();
      expect(streamOf(output, 'video')).toMatchObject({
        width: 180,
        height: 320
      });
      expect(streamOf(output, 'video')?.side_data_list).toBeUndefined();
    });

    test('writes a WebM of VP9 and Opus', async () => {
      const output = probe(
        await transcode(mov(), 'video/mp4', { format: 'webm', bitrate: '500k' })
      );

      expect(output.format.format_name).toContain('webm');
      expect(streamOf(output, 'video')?.codec_name).toBe('vp9');
      expect(streamOf(output, 'audio')?.codec_name).toBe('opus');
    });

    test('writes a video without sound, and removes the sound of a muted one', async () => {
      const silent = probe(
        await transcode(mov([], { sound: false }), 'video/quicktime', {
          bitrate: '500k'
        })
      );
      expect(silent.streams.map((stream) => stream.codec_type)).toEqual([
        'video'
      ]);

      const muted = probe(
        await transcode(mov(), 'video/quicktime', { muted: true })
      );
      expect(muted.streams.map((stream) => stream.codec_type)).toEqual([
        'video'
      ]);
    });

    test('reads an AVI and a size of odd numbers', async () => {
      const avi = video(['-c:v', 'mpeg4', '-c:a', 'mp3', '-f', 'avi'], {
        size: '321x241'
      });

      const output = probe(await transcode(avi, 'video/x-msvideo'));

      expect(streamOf(output, 'video')).toMatchObject({
        codec_name: 'h264',
        width: 320,
        height: 240
      });
    });

    test('reads the output of an earlier attempt under the type of its upload', async () => {
      const processed = await transcode(mov(), 'video/quicktime');

      const output = probe(await transcode(processed, 'video/x-msvideo'));

      expect(streamOf(output, 'video')?.codec_name).toBe('h264');
    });

    test('fails for a video longer than the limit', async () => {
      await expect(
        transcode(mov([], { seconds: 3 }), 'video/quicktime', {
          maxDuration: '1s'
        })
      ).rejects.toMatchObject({
        code: ErrorCode.FileProcessingFailed,
        details: {
          mimeType: 'video/quicktime',
          reason: 'duration',
          maxDurationMs: 1000
        }
      });
    });

    test('measures a recording that does not tell its duration', async () => {
      // A WebM streamed while it is recorded, as a browser writes it
      const recording = (seconds: number) =>
        execFileSync(
          'ffmpeg',
          [
            '-loglevel',
            'error',
            '-f',
            'lavfi',
            '-i',
            `testsrc=duration=${seconds}:size=160x120:rate=10`,
            '-c:v',
            'libvpx',
            '-deadline',
            'realtime',
            '-f',
            'webm',
            'pipe:1'
          ],
          { maxBuffer: 64 * 1024 * 1024 }
        );

      const output = probe(
        await transcode(recording(1), 'video/webm', { maxDuration: '2s' })
      );
      expect(Number(output.format.duration)).toBeCloseTo(1, 0);

      await expect(
        transcode(recording(4), 'video/webm', { maxDuration: '1s' })
      ).rejects.toMatchObject({
        code: ErrorCode.FileProcessingFailed,
        details: { reason: 'duration', maxDurationMs: 1000 }
      });
    });

    // Each content is made in its test: the table is read even when the tests are skipped for lack of FFmpeg
    test.each<[string, () => Buffer, string]>([
      [
        'a file that is not a video',
        () => Buffer.from('not a video'),
        'video/mp4'
      ],
      ['an empty file', () => Buffer.alloc(0), 'video/webm'],
      [
        'a video of another format',
        () => video(['-c:v', 'mpeg4', '-f', 'avi'], { sound: false }),
        'video/webm'
      ]
    ])('fails for %s', async (_name, content, mimeType) => {
      await expect(transcode(content(), mimeType, {})).rejects.toMatchObject({
        code: ErrorCode.FileProcessingFailed,
        details: { mimeType, reason: 'content' }
      });
    });

    test('fails for an invalid config', async () => {
      await expect(
        transcode(mov(), 'video/quicktime', { maxWidth: -1 })
      ).rejects.toMatchObject({ code: ErrorCode.ConfigurationInvalid });
    });

    test('fails when the transcoding fails', async () => {
      // Node rejects the arguments of ffmpeg
      configOverrides.FFMPEG_PATH = process.execPath;

      await expect(
        transcode(mov(), 'video/quicktime', {})
      ).rejects.toMatchObject({
        code: ErrorCode.FileProcessorError,
        message: expect.stringContaining('failed to transcode the video')
      });
    });

    test('fails when the upload fails', async () => {
      const upload = new PassThrough();
      const output = processor.process(upload, 'video/mp4', {});
      const result = read(output);

      upload.write(mov().subarray(0, 100));
      upload.destroy(new Error('Upload aborted'));

      await expect(result).rejects.toThrow('Upload aborted');
    });

    test('stops when its output is no longer read', async () => {
      const output = processor.process(
        Readable.from([mov([], { size: '1280x720', seconds: 20 })]),
        'video/quicktime',
        { format: 'webm' }
      );
      const closed = new Promise((resolve) => output.once('close', resolve));

      output.once('data', () => undefined);
      await new Promise((resolve) => setTimeout(resolve, 300));
      const stopped = performance.now();
      output.destroy();
      await closed;

      // Long before the video would be transcoded, with its files removed
      expect(performance.now() - stopped).toBeLessThan(3000);
      expect(fs.readdirSync(tempDir)).toEqual([]);
    });
  });
});
