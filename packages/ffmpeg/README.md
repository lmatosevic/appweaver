<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The FFmpeg driver of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/ffmpeg" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/ffmpeg.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/ffmpeg.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/ffmpeg" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/ffmpeg.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/ffmpeg.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/ffmpeg` is the audio and video processor of [Appweaver](https://github.com/lmatosevic/appweaver): it
transcodes the uploaded audio and videos with [FFmpeg](https://ffmpeg.org), by the `audio` and `video` options of
their file field. It is a module enabled by installing it, which provides the `ffmpeg` `AudioProcessor` and
`VideoProcessor` providers. With `auto`, the default of the `audio.provider` and `video.provider` config keys, they
are selected whenever the module is installed; without it the audio and the videos are stored as uploaded.

## Installation

```sh
npm install @appweaver/ffmpeg
```

or `weaver module add @appweaver/ffmpeg` in a project created with `@appweaver/create`.

The package carries no binary: it runs the `ffmpeg` and `ffprobe` installed on the machine or in the container image,
found in the `PATH` or at the `ffmpeg.path` and `ffmpeg.probePath` config keys.

```sh
apt-get install -y ffmpeg   # Debian, Ubuntu
apk add ffmpeg              # Alpine
brew install ffmpeg         # macOS
```

An instance transcoding the audio or the videos of a file field fails to start without them. One leaving them all to
a worker instance (`storage.processing.worker: false`, every such field processed in the background) needs the
package only, not the binaries.

## Usage

Set the `audio` or `video` options of a file field of a model, and every upload to it is transcoded.

### Audio

The uploaded audio (MP3, M4A, AAC, Ogg, Opus, WebM, WAV, FLAC) is transcoded in the format it is uploaded in:

```ts
// src/resources/message/model.ts
import { createModel } from '@appweaver/data';

export default createModel({
  name: 'Message',
  scalars: {
    text: { type: 'string', required: false }
  },
  files: {
    voiceNote: {
      mimeType: 'audio/(mpeg|mp4|ogg|webm|wav)',
      maxSize: '20 MB',
      audio: {
        bitrate: '64k',
        channels: 1,
        normalize: true,
        maxDuration: '10m'
      }
    }
  }
});
```

### Video

The uploaded videos (MP4, MOV, M4V, 3GP, WebM, MKV, AVI, MPEG) are all transcoded to one format: an MP4 of H.264 and
AAC by default, or a WebM of VP9 and Opus. A video is transcoded by a job of the queue after its upload answered, its
`processingStatus` going from `pending` to `ready`:

```ts
const files = {
  clip: {
    mimeType: 'video/*',
    maxSize: '500 MB',
    video: {
      maxWidth: 1280,
      maxHeight: 720,
      bitrate: '2500k',
      maxDuration: '5m',
      keepOriginal: true // the upload is kept beside the transcoded file
    }
  }
};
```

## Documentation

- [Storage reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/storage.md) – the file fields, the image, audio and video processing, the background processing and the originals
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
