# Configuration of semantic-release (https://semantic-release.org){{RELEASE_RUNNER}}

# The branch the releases are made from
branches:
  - main

plugins:
  # Works out the next version from the commits since the last v* tag: fix: -> patch, feat: -> minor,
  # a "!" after the type or a "BREAKING CHANGE:" footer -> major, anything else -> no release
  - - "@semantic-release/commit-analyzer"
    - preset: conventionalcommits

  # Writes the release notes from the same commits
  - - "@semantic-release/release-notes-generator"
    - preset: conventionalcommits

  # Builds and pushes the Docker image before the commit is tagged, so a failed build leaves the version free.
  # RELEASE_IMAGE is the name of the image without a tag, set by the pipeline
  - - "@semantic-release/exec"
    - prepareCmd: >-
        docker build --build-arg APP_VERSION=${nextRelease.version}
        -t "$RELEASE_IMAGE:${nextRelease.version}" -t "$RELEASE_IMAGE:latest" .
        && docker push "$RELEASE_IMAGE:${nextRelease.version}"
        && docker push "$RELEASE_IMAGE:latest"
{{RELEASE_PLUGIN}}