<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The sharp driver of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/sharp" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/sharp.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/sharp.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/sharp" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/sharp.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/sharp.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/sharp` is the image processor of [Appweaver](https://github.com/lmatosevic/appweaver): it resizes and
compresses the uploaded images with [sharp](https://sharp.pixelplumbing.com), by the `image` options of their file
field. It is a module enabled by installing it, which provides the `sharp` `ImageProcessor` provider. With `auto`, the
default of the `image.provider` config key, it is selected whenever the module is installed; without it the images are
stored as uploaded, and the application warns at startup naming the file fields whose `image` options are not applied.

## Installation

```sh
npm install @appweaver/sharp
```

A project created with `@appweaver/create` already has it, installed with its `data` module.

## Usage

Set the `image` options of a file field of a model, and every upload to it is processed before it is stored:

```ts
// src/resources/post/model.ts
import { createModel } from '@appweaver/data';

export default createModel({
  name: 'Post',
  scalars: {
    title: { type: 'string' }
  },
  files: {
    cover: {
      mimeType: 'image/*',
      maxSize: '5 MB',
      image: {
        maxWidth: 1600, // only downscales
        maxHeight: 1600,
        fit: 'inside',
        quality: 80
      }
    }
  }
});
```

It processes the JPEG, PNG, WebP, AVIF and TIFF uploads: it applies their EXIF orientation, strips their metadata
(EXIF, GPS) and writes them in the format they are uploaded in. A file that is not an image of a supported format
fails the upload. `processing: 'background'` processes an image in a job of the queue after its upload answered, and
`keepOriginal: true` keeps the upload beside the processed file.

## Documentation

- [Storage reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/storage.md) – the file fields, the image, audio and video processing, the background processing and the originals
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
