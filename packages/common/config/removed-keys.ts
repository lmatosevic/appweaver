/** A config key of 2.x removed or renamed in 3.0. */
export type RemovedConfigKey = {
  /** The flattened name of the removed key, its environment variable. */
  key: string;
  /** Its JSON path in 2.x. */
  path: string;
  /** What replaces it. */
  use: string;
  /** The flattened key of 3.0 whose section reports the removed key when it is parsed. */
  checkedBy: string;
};

const twoFactorKeys: [string, string][] = [
  ['CODE_LENGTH', 'codeLength'],
  ['DEFAULT_METHOD', 'defaultMethod'],
  ['ENABLED', 'enabled'],
  ['FORCED', 'forced'],
  ['MAX_ATTEMPTS', 'maxAttempts'],
  ['METHODS', 'methods'],
  ['RECOVERY_CODES_COUNT', 'recoveryCodes.count'],
  ['RECOVERY_CODES_ENABLED', 'recoveryCodes.enabled'],
  ['RECOVERY_CODES_LENGTH', 'recoveryCodes.length'],
  ['RECOVERY_CODES_NOTIFY_ON_USE', 'recoveryCodes.notifyOnUse'],
  ['TOTP_DIGITS', 'totp.digits'],
  ['TOTP_ENCRYPTION_KEY', 'totp.encryptionKey'],
  ['TOTP_ISSUER', 'totp.issuer'],
  ['TOTP_PERIOD', 'totp.period'],
  ['TOTP_SETUP_TTL', 'totp.setupTtl'],
  ['TOTP_WINDOW', 'totp.window']
];

/** A key renamed to another key, read the same way. */
function renamed(
  key: string,
  path: string,
  newKey: string,
  newPath: string
): RemovedConfigKey {
  return { key, path, use: `${newKey} (config.${newPath})`, checkedBy: newKey };
}

/** A `keepDatabaseTable` key, replaced by a model name of `database.keepTables`. */
function keptTable(key: string, path: string, model: string): RemovedConfigKey {
  return {
    key,
    path,
    use: `'${model}' in DATABASE_KEEP_TABLES (config.database.keepTables)`,
    checkedBy: 'DATABASE_KEEP_TABLES'
  };
}

/** A retention timer, replaced by a maintenance job. */
function maintenanceJob(
  section: string,
  path: string,
  job: string
): RemovedConfigKey[] {
  return [
    {
      key: `${section}_RETENTION_INTERVAL`,
      path: `${path}.retentionInterval`,
      use: `config.maintenance.jobs.${job}.schedule`,
      checkedBy: 'MAINTENANCE_JOBS'
    },
    {
      key: `${section}_RETENTION_WORKER`,
      path: `${path}.retentionWorker`,
      use: `MAINTENANCE_ENABLED (config.maintenance.enabled) or config.maintenance.jobs.${job}.enabled`,
      checkedBy: 'MAINTENANCE_ENABLED'
    }
  ];
}

/**
 * The config keys of 2.x removed or renamed in 3.0, which no longer have any effect. One left in the environment or
 * a JSON file fails the start of the application and the parsing of the section replacing it, so a renamed key
 * (`SECURITY_ACCOUNT_2FA_ENABLED`) never silently falls back to the default of its new name.
 */
export const removedConfigKeys: readonly RemovedConfigKey[] = [
  ...twoFactorKeys.map(([key, path]) =>
    renamed(
      `SECURITY_ACCOUNT_2FA_${key}`,
      `security.account.2fa.${path}`,
      `SECURITY_ACCOUNT_TWO_FACTOR_${key}`,
      `security.account.twoFactor.${path}`
    )
  ),
  renamed(
    'SECURITY_ACCOUNT_2FA_OTT_TTL',
    'security.account.2fa.ottTtl',
    'SECURITY_ACCOUNT_TWO_FACTOR_CHALLENGE_TTL',
    'security.account.twoFactor.challengeTtl'
  ),
  renamed(
    'SECURITY_AUTH_OTT_TTL',
    'security.authOttTtl',
    'SECURITY_EXCHANGE_TOKEN_TTL',
    'security.exchangeTokenTtl'
  ),
  renamed(
    'SECURITY_ACCOUNT_VERIFY_EMAIL_OTT_TTL',
    'security.account.verifyEmailOttTtl',
    'SECURITY_ACCOUNT_VERIFY_EMAIL_TOKEN_TTL',
    'security.account.verifyEmailTokenTtl'
  ),
  renamed(
    'SECURITY_ACCOUNT_RESET_PASSWORD_OTT_TTL',
    'security.account.resetPasswordOttTtl',
    'SECURITY_ACCOUNT_RESET_PASSWORD_TOKEN_TTL',
    'security.account.resetPasswordTokenTtl'
  ),
  renamed(
    'SECURITY_ACCOUNT_VERIFY_PHONE_OTT_TTL',
    'security.account.verifyPhoneOttTtl',
    'SECURITY_ACCOUNT_VERIFY_PHONE_CODE_TTL',
    'security.account.verifyPhoneCodeTtl'
  ),
  renamed(
    'EXPORT_CSV_ADD_SEP_ROW',
    'export.csvAddSepRow',
    'EXPORT_CSV_ADD_SEPARATOR_ROW',
    'export.csvAddSeparatorRow'
  ),
  {
    ...renamed(
      'QUEUE_KEEP_COMPLETED_SECONDS',
      'queue.keepCompletedSeconds',
      'QUEUE_KEEP_COMPLETED',
      'queue.keepCompleted'
    ),
    use: `QUEUE_KEEP_COMPLETED (config.queue.keepCompleted), a duration like '7d'`
  },
  {
    ...renamed(
      'QUEUE_KEEP_FAILED_SECONDS',
      'queue.keepFailedSeconds',
      'QUEUE_KEEP_FAILED',
      'queue.keepFailed'
    ),
    use: `QUEUE_KEEP_FAILED (config.queue.keepFailed), a duration like '7d'`
  },
  renamed(
    'REALTIME_STREAM_INPUT_MAX_BYTES',
    'realtime.streamInputMaxBytes',
    'REALTIME_STREAM_INPUT_MAX_SIZE',
    'realtime.streamInputMaxSize'
  ),
  ...(['CREATE', 'UPDATE', 'DELETE'] as const).map((action) => ({
    key: `RESOURCE_BULK_${action}_ENABLED`,
    path: `resource.bulk${action[0]}${action.slice(1).toLowerCase()}Enabled`,
    use: `the bulk actions in the actions of createRoutes, exposure being code`,
    checkedBy: 'RESOURCE_COUNT_LIMIT'
  })),
  keptTable(
    'SECURITY_API_KEY_KEEP_DATABASE_TABLE',
    'security.apiKey.keepDatabaseTable',
    'ApiKey'
  ),
  keptTable(
    'SECURITY_STORE_KEEP_DATABASE_TABLE',
    'security.store.keepDatabaseTable',
    'OneTimeToken'
  ),
  keptTable(
    'SECURITY_OAUTH2_CONNECTED_ACCOUNTS_KEEP_DATABASE_TABLE',
    'security.oauth2.connectedAccountsKeepDatabaseTable',
    'ConnectedAccount'
  ),
  keptTable(
    'SECURITY_ACCOUNT_2FA_KEEP_DATABASE_TABLE',
    'security.account.2fa.keepDatabaseTable',
    'TwoFactorMethod'
  ),
  keptTable('AUDIT_KEEP_DATABASE_TABLE', 'audit.keepDatabaseTable', 'AuditLog'),
  ...maintenanceJob('AUDIT', 'audit', 'auditRetention'),
  ...maintenanceJob(
    'TIMESERIES_DATABASE',
    'timeseries.database',
    'timeseriesRetention'
  ),
  {
    key: 'STORAGE_VERSIONS_PRUNE_INTERVAL',
    path: 'storage.versions.pruneInterval',
    use: 'config.maintenance.jobs.fileVersionsPrune.schedule',
    checkedBy: 'MAINTENANCE_JOBS'
  }
];
