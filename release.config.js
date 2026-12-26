require('dotenv/config');

// In the publish order, every package after the ones it depends on
const packages = [
  'common',
  'core',
  'ai',
  'openai',
  'data',
  'web',
  'redis',
  'bullmq',
  'cron',
  'nodemailer',
  'handlebars',
  'sharp',
  'ffmpeg',
  'skill',
  'twilio',
  'opentelemetry',
  'realtime',
  'mcp',
  'payments',
  'stripe',
  'blockchain',
  'ethereum',
  'messaging',
  'imap',
  'slack',
  'testing',
  'tooling',
  'create',
  'cli',
  'client'
];

const preset = 'conventionalcommits';

module.exports = {
  branches: ['main'],
  repositoryUrl: 'https://github.com/lmatosevic/appweaver.git',
  plugins: [
    // 1) Analyze commits to determine version bump
    [
      '@semantic-release/commit-analyzer',
      {
        preset
      }
    ],

    // 2) Generate release notes from commits
    [
      '@semantic-release/release-notes-generator',
      {
        preset
      }
    ],

    // 3) Generate changelog
    [
      '@semantic-release/changelog',
      {
        changelogFile: 'CHANGELOG.md'
      }
    ],

    // 4) Update root package version without publishing
    [
      '@semantic-release/npm',
      {
        pkgRoot: '.',
        npmPublish: false
      }
    ],
    // 5) Update versions for all packages without publishing
    ...packages.map((pkg) => [
      '@semantic-release/npm',
      {
        pkgRoot: `packages/${pkg}`,
        npmPublish: false
      }
    ]),

    // 6) Copy packages with updated versions
    [
      '@semantic-release/exec',
      {
        prepareCmd: 'node ./tools/copy-packages.js'
      }
    ],

    // 7) Publish all packages, skipping a version already published, so a
    // release failing halfway publishes the rest when run again
    ...packages.map((pkg) => [
      '@semantic-release/exec',
      {
        publishCmd: `node ./tools/publish-package.js ${pkg} \${nextRelease.version}`
      }
    ]),

    // 8) Commit updated files to the repository
    [
      '@semantic-release/git',
      {
        assets: [
          'CHANGELOG.md',
          'package.json',
          'package-lock.json',
          ...packages.map((pkg) => `packages/${pkg}/package.json`)
        ],
        message:
          'chore(release): version ${nextRelease.version}\n\n${nextRelease.notes}'
      }
    ],

    // 9) Update GitHub repository content
    [
      '@semantic-release/github',
      {
        assets: [],
        // No "included in version" comments on the released pull requests and issues
        successComment: false
      }
    ],

    // 10) Lock the samples to the published packages, committed separately
    // since the release commit is made before the packages are published
    [
      '@semantic-release/exec',
      {
        successCmd:
          'node ./tools/lock-samples.js ${nextRelease.version} --commit'
      }
    ]
  ]
};
