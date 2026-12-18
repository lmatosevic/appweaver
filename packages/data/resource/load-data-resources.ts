import {
  AudioProcessor,
  ImageProcessor,
  createLogger,
  ModuleSetupContext
} from '@appweaver/common';
import { isDefined } from '@appweaver/core';
import { context } from '@appweaver/core/internal';
import { LoadResourcePaths, loadResources } from './resource-loader';

const logger = createLogger('resource');

/**
 * The setup of `@appweaver/data`: loads the models, services and policies of the application, then the resources of
 * the modules, unless the `autoLoadResources` parameter of `createApp` is `false`.
 *
 * @param {ModuleSetupContext} setupContext - The setup context.
 */
export async function loadDataResources(
  setupContext: ModuleSetupContext
): Promise<void> {
  if (setupContext.params.autoLoadResources === false) {
    return;
  }

  await loadResources(
    setupContext.scanPath,
    setupContext.params.resourcePaths as LoadResourcePaths | undefined,
    setupContext.modules.flatMap((module) =>
      module.resources ? [module.resources] : []
    )
  );

  warnUnprocessedImages();
  warnUnprocessedAudio();
}

/**
 * Warns about the file fields transforming their images (`image`) when no image processor is provided, since their
 * images are then stored as they are uploaded.
 */
export function warnUnprocessedImages(): void {
  if (isDefined(ImageProcessor)) {
    return;
  }

  const fields = fileFieldsWith('image');
  if (fields.length > 0) {
    logger.warn(
      { fields },
      'The images of these file fields are stored unprocessed, since no image processor is provided: install ' +
        '@appweaver/sharp, or select one in IMAGE_PROVIDER'
    );
  }
}

/**
 * Warns about the file fields transcoding their audio (`audio`) when no audio processor is provided, since their
 * audio is then stored as it is uploaded.
 */
export function warnUnprocessedAudio(): void {
  if (isDefined(AudioProcessor)) {
    return;
  }

  const fields = fileFieldsWith('audio');
  if (fields.length > 0) {
    logger.warn(
      { fields },
      'The audio of these file fields is stored unprocessed, since no audio processor is provided: install ' +
        '@appweaver/ffmpeg, or select one in AUDIO_PROVIDER'
    );
  }
}

/** The file fields of every model with a processing option, as `Model.field`. */
function fileFieldsWith(option: 'image' | 'audio'): string[] {
  return [...context.resource.models.values()].flatMap((model) =>
    Object.entries(model.config.files ?? {})
      .filter(([, field]) => field?.[option])
      .map(([name]) => `${model.name}.${name}`)
  );
}
