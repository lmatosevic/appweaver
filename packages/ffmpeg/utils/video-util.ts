import {
  ConfigurationError,
  ErrorCode,
  parseDurationMs,
  VideoConfig
} from '@appweaver/common';
import { parseBitrate } from './audio-util';

/** The format the videos of a file field are written in. */
export type VideoFormat = {
  mimeType: string;
  extension: string;
  /** The muxer the output is written with. */
  muxer: string;
  /** The demuxer reading a video already written in the format. */
  demuxer: string;
  /** The arguments of the video encoder, for the highest bitrate of the picture when there is one. */
  videoArgs: (bitrate?: number) => string[];
  audioEncoder: string;
  /** The arguments of the muxer. */
  muxerArgs?: string[];
};

/** The video stream of an upload, read by `ffprobe`. */
export type VideoSource = {
  codec: string;
  /** The width the video is shown with, after its rotation. */
  width: number;
  /** The height the video is shown with, after its rotation. */
  height: number;
  /** Frames per second, when the format tells them. */
  fps?: number;
  /** Bits per second, when the format tells it. */
  bitrate?: number;
  /** Unknown for a recording streamed while it was made, i.e. a WebM of a browser. */
  durationMs?: number;
};

/** The video config of a file field, with its units parsed. */
export type VideoOptions = {
  format: VideoFormat;
  muted: boolean;
  keepMetadata: boolean;
  /** Bits per second of the sound. */
  audioBitrate: number;
  maxWidth?: number;
  maxHeight?: number;
  fps?: number;
  /** The highest bits per second of the picture. */
  bitrate?: number;
  maxDurationMs?: number;
};

const AUDIO_BITRATE = 128_000;

const VIDEO_FORMATS: Record<string, VideoFormat> = {
  mp4: {
    mimeType: 'video/mp4',
    extension: 'mp4',
    muxer: 'mp4',
    demuxer: 'mov',
    videoArgs: (bitrate) => [
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '23',
      ...(bitrate
        ? ['-maxrate', String(bitrate), '-bufsize', String(bitrate * 2)]
        : [])
    ],
    audioEncoder: 'aac',
    // The index at the start of the file, so it plays before it is downloaded
    muxerArgs: ['-movflags', '+faststart']
  },
  webm: {
    mimeType: 'video/webm',
    extension: 'webm',
    muxer: 'webm',
    demuxer: 'matroska',
    videoArgs: (bitrate) => [
      '-c:v',
      'libvpx-vp9',
      '-crf',
      '32',
      // A constant quality, under the bitrate when there is one
      '-b:v',
      String(bitrate ?? 0),
      '-deadline',
      'good',
      '-cpu-used',
      '5',
      '-row-mt',
      '1'
    ],
    audioEncoder: 'libopus'
  }
};

// The demuxer of each type, never guessed from the content of an upload
const VIDEO_DEMUXERS: Record<string, string> = {
  'video/mp4': 'mov',
  'video/quicktime': 'mov',
  'video/x-m4v': 'mov',
  'video/3gpp': 'mov',
  'video/3gpp2': 'mov',
  'video/webm': 'matroska',
  'video/x-matroska': 'matroska',
  'video/x-msvideo': 'avi',
  'video/avi': 'avi',
  'video/msvideo': 'avi',
  'video/mpeg': 'mpeg',
  'video/mp2t': 'mpegts'
};

/**
 * The demuxer the videos of a MIME type are read with.
 *
 * @param {string} mimeType - The MIME type, i.e. `video/quicktime`.
 * @return {string | undefined} The demuxer, `undefined` for a type that is not transcoded.
 */
export function videoDemuxer(mimeType: string): string | undefined {
  return Object.hasOwn(VIDEO_DEMUXERS, mimeType)
    ? VIDEO_DEMUXERS[mimeType]
    : undefined;
}

/**
 * The format the videos of a file field are written in, by the `format` of its video config.
 *
 * @param {VideoConfig} [config] - The video config.
 * @return {VideoFormat} The format, MP4 by default.
 * @throws {ConfigurationError} `CONFIGURATION_INVALID` for a format that is not `mp4` or `webm`.
 */
export function videoFormat(config: VideoConfig = {}): VideoFormat {
  const name: string = config.format ?? 'mp4';
  if (!Object.hasOwn(VIDEO_FORMATS, name)) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `The \`video.format\` of a file field is 'mp4' or 'webm', not ${JSON.stringify(config.format)}`
    );
  }
  return VIDEO_FORMATS[name];
}

/**
 * Parses the video config of a file field.
 *
 * @param {VideoConfig} config - The video config.
 * @return {VideoOptions} The options, with the bitrates in bits per second and the duration in milliseconds.
 * @throws {ConfigurationError} `CONFIGURATION_INVALID` for a value that is not of its kind.
 */
export function parseVideoConfig(config: VideoConfig): VideoOptions {
  const invalid = (key: keyof VideoConfig, expected: string) =>
    new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `The \`video.${key}\` of a file field is ${expected}, not ${JSON.stringify(config[key])}`
    );

  const format = videoFormat(config);

  const bitrates = { bitrate: 0, audioBitrate: 0 };
  for (const key of ['bitrate', 'audioBitrate'] as const) {
    const bitrate = parseBitrate(config[key]);
    if (config[key] !== undefined && bitrate === undefined) {
      throw invalid(key, "bits per second or a string as '2500k'");
    }
    bitrates[key] = bitrate ?? 0;
  }

  const maxDurationMs = parseDurationMs(config.maxDuration);
  if (config.maxDuration !== undefined && !maxDurationMs) {
    throw invalid('maxDuration', "milliseconds or a duration string as '10m'");
  }

  for (const key of ['maxWidth', 'maxHeight'] as const) {
    const value = config[key];
    // An encoder takes no size under two pixels
    if (value !== undefined && !(Number.isInteger(value) && value >= 2)) {
      throw invalid(key, 'an integer of 2 or more');
    }
  }

  if (
    config.fps !== undefined &&
    !(Number.isFinite(config.fps) && config.fps > 0)
  ) {
    throw invalid('fps', 'a positive number');
  }

  return {
    format,
    muted: config.muted === true,
    keepMetadata: config.keepMetadata === true,
    audioBitrate: bitrates.audioBitrate || AUDIO_BITRATE,
    maxWidth: config.maxWidth,
    maxHeight: config.maxHeight,
    fps: config.fps,
    bitrate: bitrates.bitrate || undefined,
    maxDurationMs
  };
}

/**
 * The arguments of `ffprobe` reading the first video stream of a file as JSON.
 *
 * @param {string} demuxer - The demuxer the file is read with.
 * @param {string} filePath - The path of the file.
 * @return {string[]} The arguments.
 */
export function videoProbeArguments(
  demuxer: string,
  filePath: string
): string[] {
  return [
    '-v',
    'error',
    // The file only, never a URL its content refers to
    '-protocol_whitelist',
    'file',
    '-f',
    demuxer,
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=codec_name,width,height,avg_frame_rate,bit_rate:stream_disposition=attached_pic' +
      ':stream_side_data=rotation:stream_tags=rotate:format=duration,bit_rate',
    '-of',
    'json',
    '-i',
    filePath
  ];
}

/**
 * Reads the video stream from the JSON output of `ffprobe`.
 *
 * @param {string} output - The JSON written by `ffprobe`.
 * @return {VideoSource | undefined} The video stream, `undefined` for a file without one.
 */
export function parseVideoSource(output: string): VideoSource | undefined {
  let probe: {
    streams?: Record<string, any>[];
    format?: Record<string, unknown>;
  };
  try {
    probe = JSON.parse(output);
  } catch {
    return undefined;
  }

  const stream = probe.streams?.[0];
  const width = positive(stream?.width);
  const height = positive(stream?.height);
  if (
    typeof stream?.codec_name !== 'string' ||
    !width ||
    !height ||
    // The cover image of an audio file
    stream.disposition?.attached_pic === 1
  ) {
    return undefined;
  }

  // A phone records a portrait video as a landscape one with a rotation, which FFmpeg applies
  const sideData: Record<string, unknown>[] = Array.isArray(
    stream.side_data_list
  )
    ? stream.side_data_list
    : [];
  const rotation = Number(
    sideData.find((data) => data?.rotation !== undefined)?.rotation ??
      stream.tags?.rotate ??
      0
  );
  const turned = Math.abs(rotation) % 180 === 90;

  const duration = positive(probe.format?.duration);
  return {
    codec: stream.codec_name,
    width: turned ? height : width,
    height: turned ? width : height,
    fps: frameRate(stream.avg_frame_rate),
    bitrate: positive(stream.bit_rate) ?? positive(probe.format?.bit_rate),
    durationMs: duration === undefined ? undefined : Math.round(duration * 1000)
  };
}

/**
 * The size a video is scaled to: within the `maxWidth` and the `maxHeight` of its config with its aspect ratio kept,
 * never larger than it is, and of even numbers, which the encoders need.
 *
 * @param {VideoSource} source - The video stream of the upload.
 * @param {VideoOptions} options - The parsed video config of the file field.
 * @return {{ width: number; height: number } | undefined} The size, `undefined` for a video kept at its own.
 */
export function videoSize(
  source: VideoSource,
  options: VideoOptions
): { width: number; height: number } | undefined {
  const ratio = Math.min(
    1,
    (options.maxWidth ?? Infinity) / source.width,
    (options.maxHeight ?? Infinity) / source.height
  );
  const even = (value: number) =>
    Math.max(2, Math.floor((value * ratio) / 2) * 2);
  const width = even(source.width);
  const height = even(source.height);
  return width === source.width && height === source.height
    ? undefined
    : { width, height };
}

/**
 * The arguments of `ffmpeg` transcoding a video to the format of its config: the first video stream and the first
 * audio stream, without subtitles, data or chapters.
 *
 * @param {string} demuxer - The demuxer the upload is read with.
 * @param {VideoSource} source - The video stream of the upload.
 * @param {VideoOptions} options - The parsed video config of the file field.
 * @param {string} inputPath - The path of the upload.
 * @param {string} outputPath - The path the output is written to.
 * @return {string[]} The arguments.
 */
export function videoTranscodeArguments(
  demuxer: string,
  source: VideoSource,
  options: VideoOptions,
  inputPath: string,
  outputPath: string
): string[] {
  const { format } = options;
  const args = [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    'error',
    '-y',
    '-protocol_whitelist',
    'file',
    '-f',
    demuxer,
    '-i',
    inputPath,
    '-map',
    '0:v:0'
  ];

  if (options.muted) {
    args.push('-an');
  } else {
    // A video without sound has no audio stream to map
    args.push('-map', '0:a:0?');
  }

  args.push(
    '-sn',
    '-dn',
    '-map_metadata',
    options.keepMetadata ? '0' : '-1',
    '-map_chapters',
    '-1'
  );

  const filters: string[] = [];
  const size = videoSize(source, options);
  if (size) {
    filters.push(`scale=${size.width}:${size.height}`);
  }
  if (
    options.fps !== undefined &&
    (source.fps === undefined || source.fps > options.fps)
  ) {
    filters.push(`fps=${options.fps}`);
  }
  if (filters.length > 0) {
    args.push('-vf', filters.join(','));
  }

  // 8 bits and 4:2:0, the only pixels every player decodes
  args.push(...format.videoArgs(options.bitrate), '-pix_fmt', 'yuv420p');

  if (!options.muted) {
    args.push(
      '-c:a',
      format.audioEncoder,
      '-b:a',
      String(options.audioBitrate),
      // Stereo, since the encoders do not take every surround layout
      '-ac',
      '2'
    );
  }

  // An upload of an unknown duration is cut right after the limit, then rejected by the duration of its output
  if (options.maxDurationMs !== undefined && source.durationMs === undefined) {
    args.push('-t', String(options.maxDurationMs / 1000 + 1));
  }

  args.push(...(format.muxerArgs ?? []), '-f', format.muxer, outputPath);
  return args;
}

// The rate of a stream, written as a fraction (`30000/1001`)
function frameRate(value: unknown): number | undefined {
  const [frames, seconds = 1] =
    typeof value === 'string' ? value.split('/').map(Number) : [];
  const rate = frames / seconds;
  return Number.isFinite(rate) && rate > 0 ? rate : undefined;
}

function positive(value: unknown): number | undefined {
  const number =
    typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) && number > 0
    ? number
    : undefined;
}
