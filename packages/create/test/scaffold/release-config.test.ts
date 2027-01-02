import fs from 'node:fs';
import path from 'node:path';
import {
  detectReleasePlatform,
  releaseCommand,
  releaseGuidelines,
  releaseNextSteps,
  releasePackages,
  releasePipelineFiles,
  releaseVariables
} from '../../scaffold/release-config';
import { releasePlatforms } from '../../scaffold/types';

describe('release-config', () => {
  describe('detectReleasePlatform', () => {
    test('finds the platform of the plugin publishing the releases', () => {
      for (const platform of releasePlatforms) {
        expect(
          detectReleasePlatform(
            `plugins:\n  - "@semantic-release/exec"\n${releaseVariables(platform).RELEASE_PLUGIN}`
          )
        ).toBe(platform);
      }
    });

    test('finds no platform without the config file', () => {
      expect(detectReleasePlatform(undefined)).toBeUndefined();
    });
  });

  describe('releaseCommand', () => {
    test('runs semantic-release with the plugins it does not bring', () => {
      expect(releaseCommand('none')).toBe(
        'npx --yes --package semantic-release@26 --package @semantic-release/exec@8 ' +
          '--package conventional-changelog-conventionalcommits@10 semantic-release'
      );
      expect(releaseCommand('github')).toBe(releaseCommand('none'));
      expect(releaseCommand('gitlab')).toContain(
        ' --package @semantic-release/exec@8 --package @semantic-release/gitlab@14 --package conventional'
      );
    });

    test.each(Object.entries(releasePipelineFiles))(
      'is the command of %s',
      (file, platform) => {
        const pipeline = fs.readFileSync(
          path.join(__dirname, '../../templates/modules/release', file),
          'utf8'
        );

        // Folded over several lines in the pipeline
        expect(pipeline.replace(/\s+/g, ' ')).toContain(
          releaseCommand(platform)
        );
        expect(Object.keys(releasePackages)).toContain('semantic-release');
      }
    );
  });

  describe('releaseVariables', () => {
    test('names the pipeline and the plugin of the platform', () => {
      expect(releaseVariables('gitlab')).toEqual({
        RELEASE_RUNNER: ', run by the release job of .gitlab-ci.yml',
        RELEASE_PLUGIN:
          '\n  # Publishes the GitLab release of the v<version> tag, with the release notes\n' +
          '  - - "@semantic-release/gitlab"\n    - useJobToken: true\n'
      });
      expect(releaseVariables('github').RELEASE_PLUGIN).toContain(
        '  - "@semantic-release/github"\n'
      );
    });

    test('leaves both out without a platform', () => {
      expect(releaseVariables('none')).toEqual({
        RELEASE_RUNNER: '',
        RELEASE_PLUGIN: ''
      });
    });
  });

  describe('releaseGuidelines', () => {
    test.each(releasePlatforms)(
      'tells of the conventional commits on %s, in lines of the guidelines width',
      (platform) => {
        const guidelines = releaseGuidelines(platform);

        expect(guidelines).toMatch(/^\n## Commits and releases\n\nWrite /);
        expect(guidelines.replace(/\n/g, ' ')).toContain(
          '`fix:` patch, `feat:` minor'
        );
        expect(guidelines).toMatch(/by hand\.\n$/);
        for (const line of guidelines.split('\n')) {
          expect(line.length).toBeLessThanOrEqual(120);
        }
      }
    );

    test('names the pipeline and the registry of the platform', () => {
      expect(releaseGuidelines('github')).toContain(
        'the GitHub container registry'
      );
      expect(releaseGuidelines('gitlab')).toContain('`.gitlab-ci.yml`');
      expect(releaseGuidelines('none')).toContain(
        'the registry of `RELEASE_IMAGE`'
      );
    });
  });

  describe('releaseNextSteps', () => {
    test('tells of the job token permission of GitLab first', () => {
      expect(releaseNextSteps('gitlab')).toEqual([
        expect.stringContaining('Allow Git push requests to the repository'),
        expect.stringContaining('is released by .gitlab-ci.yml')
      ]);
    });

    test('tells of the registry of GitHub', () => {
      expect(releaseNextSteps('github')).toEqual([
        expect.stringContaining('ghcr.io/<owner>/<repository>')
      ]);
    });

    test('tells what a pipeline of another platform provides', () => {
      expect(releaseNextSteps('none')).toEqual([
        expect.stringMatching(
          /^Run "npx --yes .* semantic-release" in the pipeline of the release branch, with the whole git history/
        )
      ]);
    });
  });
});
