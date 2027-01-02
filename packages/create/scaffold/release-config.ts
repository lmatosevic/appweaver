import { ReleasePlatform } from './types';

/** The platform of a release module added without one. */
export const defaultReleasePlatform: ReleasePlatform = 'github';

/** The config file of semantic-release, whose presence marks the release module as enabled. */
export const releaseConfigFile = '.releaserc.yml';

/** The pipeline file of each platform, written for that platform only. */
export const releasePipelineFiles: Record<string, ReleasePlatform> = {
  '.github/workflows/release.yml': 'github',
  '.gitlab-ci.yml': 'gitlab'
};

/**
 * The packages a pipeline runs semantic-release with, besides the plugins it brings itself, at their major versions.
 * They are run with npx, out of the dependencies of the project, so the pipeline templates hold the same versions.
 */
export const releasePackages: Record<string, string> = {
  'semantic-release': '26',
  '@semantic-release/exec': '8',
  'conventional-changelog-conventionalcommits': '10'
};

/** The plugin publishing the release of each platform, with its options, and its version unless semantic-release brings it. */
const releasePlugins: Record<
  Exclude<ReleasePlatform, 'none'>,
  { name: string; label: string; config: string; version?: string }
> = {
  github: {
    name: '@semantic-release/github',
    label: 'GitHub',
    config: '  - "@semantic-release/github"\n'
  },
  gitlab: {
    name: '@semantic-release/gitlab',
    label: 'GitLab',
    config: '  - - "@semantic-release/gitlab"\n    - useJobToken: true\n',
    version: '14'
  }
};

/**
 * Finds the platform a project is released on, from the plugin publishing its releases.
 *
 * @param {string | undefined} config - The content of the semantic-release config file of the project.
 * @return {ReleasePlatform | undefined} The platform, `none` without such a plugin, or `undefined` without the file.
 */
export function detectReleasePlatform(
  config: string | undefined
): ReleasePlatform | undefined {
  if (config === undefined) {
    return undefined;
  }
  const platforms = Object.keys(
    releasePlugins
  ) as (keyof typeof releasePlugins)[];
  return (
    platforms.find((platform) =>
      config.includes(releasePlugins[platform].name)
    ) ?? 'none'
  );
}

/**
 * The command running semantic-release with the plugins of the config file, the one of the platform included.
 *
 * @param {ReleasePlatform} platform - The platform of the release.
 * @return {string} The command.
 */
export function releaseCommand(platform: ReleasePlatform): string {
  const plugin = platform === 'none' ? undefined : releasePlugins[platform];
  const { 'semantic-release': core, ...plugins } = {
    ...releasePackages,
    ...(plugin?.version && { [plugin.name]: plugin.version })
  };
  return [
    'npx --yes',
    `--package semantic-release@${core}`,
    ...Object.keys(plugins)
      .sort()
      .map((name) => `--package ${name}@${plugins[name]}`),
    'semantic-release'
  ].join(' ');
}

/**
 * The variables of the semantic-release config file: what runs it, and the plugin publishing the release.
 *
 * @param {ReleasePlatform} platform - The platform of the release.
 * @return {Record<string, string>} The values of the variables, keyed by name.
 */
export function releaseVariables(
  platform: ReleasePlatform
): Record<string, string> {
  if (platform === 'none') {
    return { RELEASE_RUNNER: '', RELEASE_PLUGIN: '' };
  }
  const { label, config } = releasePlugins[platform];
  return {
    RELEASE_RUNNER: `, run by the release job of ${pipelineFile(platform)}`,
    RELEASE_PLUGIN: `\n  # Publishes the ${label} release of the v<version> tag, with the release notes\n${config}`
  };
}

/**
 * The section of the agent guidelines of a project on the commit messages its releases are worked out from.
 *
 * @param {ReleasePlatform} platform - The platform of the release.
 * @return {string} The section, after an empty line.
 */
export function releaseGuidelines(platform: ReleasePlatform): string {
  const [released, registry] =
    platform === 'none'
      ? [
          `the releases are made by semantic-release (\`${releaseConfigFile}\`)`,
          'the registry of `RELEASE_IMAGE`'
        ]
      : [
          `every push to \`main\` is released by semantic-release (\`${pipelineFile(platform)}\`, \`${releaseConfigFile}\`)`,
          `the ${releasePlugins[platform].label} container registry`
        ];
  return (
    '\n## Commits and releases\n\n' +
    wrap(
      `Write [conventional commit](https://www.conventionalcommits.org) messages: ${released}, which bumps the ` +
        'version by them (`fix:` patch, `feat:` minor, a `!` after the type or a `BREAKING CHANGE:` footer major), ' +
        `pushes the Docker image of that version to ${registry} and tags the commit \`v<version>\`. Never bump the ` +
        '`version` of `package.json` by hand.'
    )
  );
}

/**
 * What is left to do by hand once the release module is added: the permission the pipeline of the platform needs, or
 * what a pipeline of another platform has to provide.
 *
 * @param {ReleasePlatform} platform - The platform of the release.
 * @return {string[]} The steps.
 */
export function releaseNextSteps(platform: ReleasePlatform): string[] {
  const branch = `Set the branch of ${releaseConfigFile}`;
  switch (platform) {
    case 'github':
      return [
        'Write conventional commit messages: every push to main with a fix: or feat: commit is released by ' +
          `${pipelineFile(platform)}, which pushes the Docker image to ghcr.io/<owner>/<repository> and tags the ` +
          `commit v<version>. ${branch} and of the workflow when the default one is not main.`
      ];
    case 'gitlab':
      return [
        'Allow the CI job token to push the release tags, once: Settings > CI/CD > Job token permissions > Allow Git ' +
          'push requests to the repository.',
        'Write conventional commit messages: every push to the default branch with a fix: or feat: commit is released ' +
          `by ${pipelineFile(platform)}, which pushes the Docker image to the container registry of the project and ` +
          `tags the commit v<version>. ${branch} when the default one is not main.`
      ];
    default:
      return [
        `Run "${releaseCommand(platform)}" in the pipeline of the release branch, with the whole git history (no ` +
          'shallow clone), Docker logged in to the registry, RELEASE_IMAGE set to the name of the image without a ' +
          `tag, and the permission to push the v<version> tags. ${branch} when it is not main.`
      ];
  }
}

/** Breaks a paragraph into lines of the width of the guidelines files, keeping each inline code on one line. */
function wrap(text: string, width = 120): string {
  const lines: string[] = [];
  for (const word of text.match(/(?:`[^`]*`|\S)+/g) ?? []) {
    const line = lines.at(-1);
    if (line === undefined || line.length + word.length + 1 > width) {
      lines.push(word);
    } else {
      lines[lines.length - 1] = `${line} ${word}`;
    }
  }
  return `${lines.join('\n')}\n`;
}

/** The pipeline file of a platform. */
function pipelineFile(platform: ReleasePlatform): string {
  return Object.keys(releasePipelineFiles).find(
    (file) => releasePipelineFiles[file] === platform
  )!;
}
