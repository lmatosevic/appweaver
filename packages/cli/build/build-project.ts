import { appConfig } from '@appweaver/common';
import { resolvePathAliases, rimrafPath, runProcess } from '../utils';

/**
 * Builds the project by compiling TypeScript files and replacing alias paths.
 *
 * @param {string} projectFile - The path to the TypeScript project configuration file.
 * @return {Promise<number>} A promise that resolves to the status code of the TypeScript compilation process.
 * Returns 0 if the compilation process is successful, and 1 when the alias paths of a compiled project could not be
 * replaced.
 */
export async function buildProject(projectFile: string): Promise<number> {
  await rimrafPath(appConfig.BUILD_PATH, true);

  const tscStatus = await runProcess('tsc', ['-p', projectFile]);

  // The compiler emits the files of a project with type errors too
  try {
    await resolvePathAliases(projectFile);
  } catch (e) {
    console.error((e as Error).message);
    return tscStatus || 1;
  }

  return tscStatus || 0;
}
