/**
 * Every error the framework raises, identified by a stable string. The API
 * returns it as the `code` of a problem details response, so the clients can
 * tell the cases apart without parsing the messages.
 *
 * A value starts with the prefix of the module raising it, i.e. `RESOURCE_`,
 * which the module error classes narrow their accepted codes by.
 */
export enum ErrorCode {
  // Request
  InternalError = 'INTERNAL_ERROR',
  ValidationFailed = 'VALIDATION_FAILED',
  MalformedRequest = 'MALFORMED_REQUEST',
  UnsupportedMediaType = 'UNSUPPORTED_MEDIA_TYPE',
  PayloadTooLarge = 'PAYLOAD_TOO_LARGE',
  RouteNotFound = 'ROUTE_NOT_FOUND',
  RateLimited = 'RATE_LIMITED',
  RequestFailed = 'REQUEST_FAILED',
  RequestTimeout = 'REQUEST_TIMEOUT',

  // Configuration and application context
  ConfigurationInvalid = 'CONFIGURATION_INVALID',
  ContextDefinitionMissing = 'CONTEXT_DEFINITION_MISSING',
  ContextDefinitionDuplicate = 'CONTEXT_DEFINITION_DUPLICATE',
  ContextServerUnavailable = 'CONTEXT_SERVER_UNAVAILABLE',
  ContextShutdownTimeout = 'CONTEXT_SHUTDOWN_TIMEOUT',

  // Modules
  ModuleInvalid = 'MODULE_INVALID',
  ModuleMissing = 'MODULE_MISSING',
  ModuleDuplicate = 'MODULE_DUPLICATE',
  ModuleIncompatible = 'MODULE_INCOMPATIBLE',
  ModuleProviderMissing = 'MODULE_PROVIDER_MISSING',
  ModuleProviderAmbiguous = 'MODULE_PROVIDER_AMBIGUOUS',

  // Database
  DatabaseUniqueViolation = 'DATABASE_UNIQUE_VIOLATION',
  DatabaseForeignKeyViolation = 'DATABASE_FOREIGN_KEY_VIOLATION',
  DatabaseNullViolation = 'DATABASE_NULL_VIOLATION',
  DatabaseValueTooLong = 'DATABASE_VALUE_TOO_LONG',
  DatabaseValueOutOfRange = 'DATABASE_VALUE_OUT_OF_RANGE',
  DatabaseInvalidValue = 'DATABASE_INVALID_VALUE',
  DatabaseRecordNotFound = 'DATABASE_RECORD_NOT_FOUND',
  DatabaseWriteConflict = 'DATABASE_WRITE_CONFLICT',
  DatabaseInvalidTransaction = 'DATABASE_INVALID_TRANSACTION',
  DatabaseUnavailable = 'DATABASE_UNAVAILABLE',
  DatabaseOperationFailed = 'DATABASE_OPERATION_FAILED',

  // Resource
  ResourceNotFound = 'RESOURCE_NOT_FOUND',
  ResourceForbidden = 'RESOURCE_FORBIDDEN',
  ResourceInvalidSort = 'RESOURCE_INVALID_SORT',
  ResourceFilterTooComplex = 'RESOURCE_FILTER_TOO_COMPLEX',
  ResourceInvalidAggregate = 'RESOURCE_INVALID_AGGREGATE',
  ResourceInvalidCursor = 'RESOURCE_INVALID_CURSOR',
  ResourceOffsetTooLarge = 'RESOURCE_OFFSET_TOO_LARGE',
  ResourcePreconditionFailed = 'RESOURCE_PRECONDITION_FAILED',
  ResourceInvalidQueryParameter = 'RESOURCE_INVALID_QUERY_PARAMETER',
  ResourceInvalidRelation = 'RESOURCE_INVALID_RELATION',
  ResourceDeleteRestricted = 'RESOURCE_DELETE_RESTRICTED',

  // Authentication and authorization
  AuthUnauthorized = 'AUTH_UNAUTHORIZED',
  AuthInvalidCredentials = 'AUTH_INVALID_CREDENTIALS',
  AuthInvalidHeader = 'AUTH_INVALID_HEADER',
  AuthInvalidToken = 'AUTH_INVALID_TOKEN',
  AuthTokenExpired = 'AUTH_TOKEN_EXPIRED',
  AuthRefreshTokenReused = 'AUTH_REFRESH_TOKEN_REUSED',
  AuthForbidden = 'AUTH_FORBIDDEN',
  AuthScopeForbidden = 'AUTH_SCOPE_FORBIDDEN',
  AuthCsrfInvalid = 'AUTH_CSRF_INVALID',
  AuthUserNotFound = 'AUTH_USER_NOT_FOUND',
  AuthPasswordDisabled = 'AUTH_PASSWORD_DISABLED',
  AuthPasswordInvalid = 'AUTH_PASSWORD_INVALID',
  AuthPasswordWeak = 'AUTH_PASSWORD_WEAK',
  AuthPasswordRequired = 'AUTH_PASSWORD_REQUIRED',
  AuthApiKeyMissing = 'AUTH_API_KEY_MISSING',
  AuthApiKeyInvalid = 'AUTH_API_KEY_INVALID',
  AuthApiKeyExpired = 'AUTH_API_KEY_EXPIRED',
  AuthApiKeyPermissionDenied = 'AUTH_API_KEY_PERMISSION_DENIED',
  AuthProxyAuthenticationRequired = 'AUTH_PROXY_AUTHENTICATION_REQUIRED',
  AuthInvalidRedirectUrl = 'AUTH_INVALID_REDIRECT_URL',

  // Account
  AccountFeatureUnavailable = 'ACCOUNT_FEATURE_UNAVAILABLE',
  AccountEmailAlreadyVerified = 'ACCOUNT_EMAIL_ALREADY_VERIFIED',
  AccountPasswordNotSet = 'ACCOUNT_PASSWORD_NOT_SET',
  AccountEmailNotVerified = 'ACCOUNT_EMAIL_NOT_VERIFIED',
  AccountPhoneNotVerified = 'ACCOUNT_PHONE_NOT_VERIFIED',
  AccountPhoneAlreadyVerified = 'ACCOUNT_PHONE_ALREADY_VERIFIED',
  AccountPhoneNotSet = 'ACCOUNT_PHONE_NOT_SET',
  AccountTwoFactorMethodUnavailable = 'ACCOUNT_TWO_FACTOR_METHOD_UNAVAILABLE',
  AccountTwoFactorMethodNotEnabled = 'ACCOUNT_TWO_FACTOR_METHOD_NOT_ENABLED',
  AccountTwoFactorMethodAlreadyEnabled = 'ACCOUNT_TWO_FACTOR_METHOD_ALREADY_ENABLED',
  AccountTwoFactorCodeInvalid = 'ACCOUNT_TWO_FACTOR_CODE_INVALID',
  AccountTwoFactorTooManyAttempts = 'ACCOUNT_TWO_FACTOR_TOO_MANY_ATTEMPTS',

  // OAuth2
  OAuth2ProviderError = 'OAUTH2_PROVIDER_ERROR',
  OAuth2EmailUnavailable = 'OAUTH2_EMAIL_UNAVAILABLE',
  OAuth2EmailUnverified = 'OAUTH2_EMAIL_UNVERIFIED',
  OAuth2RegistrationDisabled = 'OAUTH2_REGISTRATION_DISABLED',
  OAuth2AccountConflict = 'OAUTH2_ACCOUNT_CONFLICT',
  OAuth2UserRejected = 'OAUTH2_USER_REJECTED',

  // reCAPTCHA
  RecaptchaMissing = 'RECAPTCHA_MISSING',
  RecaptchaInvalid = 'RECAPTCHA_INVALID',
  RecaptchaActionMismatch = 'RECAPTCHA_ACTION_MISMATCH',
  RecaptchaLowScore = 'RECAPTCHA_LOW_SCORE',
  RecaptchaUnavailable = 'RECAPTCHA_UNAVAILABLE',

  // Turnstile
  TurnstileMissing = 'TURNSTILE_MISSING',
  TurnstileInvalid = 'TURNSTILE_INVALID',
  TurnstileActionMismatch = 'TURNSTILE_ACTION_MISMATCH',
  TurnstileUnavailable = 'TURNSTILE_UNAVAILABLE',

  // File storage
  FileNotFound = 'FILE_NOT_FOUND',
  FileForbidden = 'FILE_FORBIDDEN',
  FileFieldNotFound = 'FILE_FIELD_NOT_FOUND',
  FileUnsupportedType = 'FILE_UNSUPPORTED_TYPE',
  FileTooLarge = 'FILE_TOO_LARGE',
  FileLimitExceeded = 'FILE_LIMIT_EXCEEDED',
  FileInvalidPath = 'FILE_INVALID_PATH',
  FileNoneProvided = 'FILE_NONE_PROVIDED',
  FileUploadFailed = 'FILE_UPLOAD_FAILED',
  FileDeleteFailed = 'FILE_DELETE_FAILED',
  FileStorageError = 'FILE_STORAGE_ERROR',
  FileVersionNotFound = 'FILE_VERSION_NOT_FOUND',
  FileVersioningDisabled = 'FILE_VERSIONING_DISABLED',
  FileReplaceTargetInvalid = 'FILE_REPLACE_TARGET_INVALID',
  FileProcessingFailed = 'FILE_PROCESSING_FAILED',
  FileProcessorError = 'FILE_PROCESSOR_ERROR',
  FileNotReady = 'FILE_NOT_READY',

  // Export
  ExportFailed = 'EXPORT_FAILED',

  // Queue
  QueueClosed = 'QUEUE_CLOSED',
  QueueUnavailable = 'QUEUE_UNAVAILABLE',
  QueueJobTimeout = 'QUEUE_JOB_TIMEOUT',

  // Mailer
  MailerSendFailed = 'MAILER_SEND_FAILED',
  MailerSenderMissing = 'MAILER_SENDER_MISSING',

  // SMS
  SmsSendFailed = 'SMS_SEND_FAILED',

  // Templates
  TemplateNotFound = 'TEMPLATE_NOT_FOUND',
  TemplateRenderFailed = 'TEMPLATE_RENDER_FAILED',
  TemplateLoadFailed = 'TEMPLATE_LOAD_FAILED',
  TemplatePreviewNotFound = 'TEMPLATE_PREVIEW_NOT_FOUND',

  // Locales
  LocaleLoadFailed = 'LOCALE_LOAD_FAILED',

  // Locks
  LockNotAcquired = 'LOCK_NOT_ACQUIRED',

  // Memory
  MemoryUnavailable = 'MEMORY_UNAVAILABLE',
  MemoryValueInvalid = 'MEMORY_VALUE_INVALID',

  // Time series
  TimeSeriesNotEnabled = 'TIMESERIES_NOT_ENABLED',
  TimeSeriesInvalidField = 'TIMESERIES_INVALID_FIELD',
  TimeSeriesInvalidValue = 'TIMESERIES_INVALID_VALUE',
  TimeSeriesInvalidTime = 'TIMESERIES_INVALID_TIME',
  TimeSeriesInvalidRange = 'TIMESERIES_INVALID_RANGE',
  TimeSeriesInvalidBucket = 'TIMESERIES_INVALID_BUCKET',
  TimeSeriesInvalidAggregate = 'TIMESERIES_INVALID_AGGREGATE',
  TimeSeriesTooManyPoints = 'TIMESERIES_TOO_MANY_POINTS',
  TimeSeriesTooManyResources = 'TIMESERIES_TOO_MANY_RESOURCES',
  TimeSeriesForbidden = 'TIMESERIES_FORBIDDEN',
  TimeSeriesUnsupported = 'TIMESERIES_UNSUPPORTED',

  // Spatial
  SpatialInvalidGeometry = 'SPATIAL_INVALID_GEOMETRY',
  SpatialInvalidFilter = 'SPATIAL_INVALID_FILTER',
  SpatialTooManyCandidates = 'SPATIAL_TOO_MANY_CANDIDATES',

  // Realtime
  RealtimeTicketInvalid = 'REALTIME_TICKET_INVALID',
  RealtimeChannelUnknown = 'REALTIME_CHANNEL_UNKNOWN',
  RealtimeSubscriptionDenied = 'REALTIME_SUBSCRIPTION_DENIED',
  RealtimeSubscriptionLimit = 'REALTIME_SUBSCRIPTION_LIMIT',
  RealtimeActionUnknown = 'REALTIME_ACTION_UNKNOWN',
  RealtimeActionDenied = 'REALTIME_ACTION_DENIED',
  RealtimePayloadInvalid = 'REALTIME_PAYLOAD_INVALID',
  RealtimeMessageInvalid = 'REALTIME_MESSAGE_INVALID',
  RealtimeConnectionLimit = 'REALTIME_CONNECTION_LIMIT',
  RealtimeRateLimited = 'REALTIME_RATE_LIMITED',
  RealtimeTransportDisabled = 'REALTIME_TRANSPORT_DISABLED',
  RealtimeStreamNotFound = 'REALTIME_STREAM_NOT_FOUND',
  RealtimeStreamEnded = 'REALTIME_STREAM_ENDED',
  RealtimeStreamLost = 'REALTIME_STREAM_LOST',
  RealtimeStreamAccept = 'REALTIME_STREAM_ACCEPT',
  RealtimeInputLimit = 'REALTIME_INPUT_LIMIT',
  RealtimeShuttingDown = 'REALTIME_SHUTTING_DOWN',

  // AI
  AiModelUnknown = 'AI_MODEL_UNKNOWN',
  AiRequestInvalid = 'AI_REQUEST_INVALID',
  AiCapabilityUnsupported = 'AI_CAPABILITY_UNSUPPORTED',
  AiRequestFailed = 'AI_REQUEST_FAILED',
  AiAuthFailed = 'AI_AUTH_FAILED',
  AiRateLimited = 'AI_RATE_LIMITED',
  AiTimeout = 'AI_TIMEOUT',
  AiProviderUnavailable = 'AI_PROVIDER_UNAVAILABLE',
  AiContextLengthExceeded = 'AI_CONTEXT_LENGTH_EXCEEDED',
  AiOutputInvalid = 'AI_OUTPUT_INVALID',

  // MCP
  McpOriginDenied = 'MCP_ORIGIN_DENIED',
  McpInputInvalid = 'MCP_INPUT_INVALID',
  McpResultTooLarge = 'MCP_RESULT_TOO_LARGE',
  McpRateLimited = 'MCP_RATE_LIMITED',

  // Payments
  PaymentGatewayUnknown = 'PAYMENT_GATEWAY_UNKNOWN',
  PaymentGatewayFailed = 'PAYMENT_GATEWAY_FAILED',
  PaymentGatewayUnavailable = 'PAYMENT_GATEWAY_UNAVAILABLE',
  PaymentRequestInvalid = 'PAYMENT_REQUEST_INVALID',
  PaymentCapabilityUnsupported = 'PAYMENT_CAPABILITY_UNSUPPORTED',
  PaymentDeclined = 'PAYMENT_DECLINED',
  PaymentNotFound = 'PAYMENT_NOT_FOUND',
  PaymentInvalidState = 'PAYMENT_INVALID_STATE',
  PaymentAmountInvalid = 'PAYMENT_AMOUNT_INVALID',
  PaymentCurrencyUnsupported = 'PAYMENT_CURRENCY_UNSUPPORTED',
  PaymentRefundExceeded = 'PAYMENT_REFUND_EXCEEDED',
  PaymentMethodNotFound = 'PAYMENT_METHOD_NOT_FOUND',
  PaymentPlanUnknown = 'PAYMENT_PLAN_UNKNOWN',
  PaymentSubscriptionNotFound = 'PAYMENT_SUBSCRIPTION_NOT_FOUND',
  PaymentSubscriptionsDisabled = 'PAYMENT_SUBSCRIPTIONS_DISABLED',
  PaymentWebhookInvalid = 'PAYMENT_WEBHOOK_INVALID',

  // Blockchain
  BlockchainNetworkUnknown = 'BLOCKCHAIN_NETWORK_UNKNOWN',
  BlockchainWalletUnknown = 'BLOCKCHAIN_WALLET_UNKNOWN',
  BlockchainContractUnknown = 'BLOCKCHAIN_CONTRACT_UNKNOWN',
  BlockchainCapabilityUnsupported = 'BLOCKCHAIN_CAPABILITY_UNSUPPORTED',
  BlockchainRequestInvalid = 'BLOCKCHAIN_REQUEST_INVALID',
  BlockchainAddressInvalid = 'BLOCKCHAIN_ADDRESS_INVALID',
  BlockchainAmountInvalid = 'BLOCKCHAIN_AMOUNT_INVALID',
  BlockchainRequestFailed = 'BLOCKCHAIN_REQUEST_FAILED',
  BlockchainNetworkUnavailable = 'BLOCKCHAIN_NETWORK_UNAVAILABLE',
  BlockchainInsufficientFunds = 'BLOCKCHAIN_INSUFFICIENT_FUNDS',
  BlockchainContractReverted = 'BLOCKCHAIN_CONTRACT_REVERTED',
  BlockchainLimitExceeded = 'BLOCKCHAIN_LIMIT_EXCEEDED',
  BlockchainTransactionNotFound = 'BLOCKCHAIN_TRANSACTION_NOT_FOUND',
  BlockchainTransactionFailed = 'BLOCKCHAIN_TRANSACTION_FAILED',
  BlockchainTransactionTimeout = 'BLOCKCHAIN_TRANSACTION_TIMEOUT',
  BlockchainSignatureInvalid = 'BLOCKCHAIN_SIGNATURE_INVALID',
  BlockchainWalletNotLinked = 'BLOCKCHAIN_WALLET_NOT_LINKED',
  BlockchainWalletLinked = 'BLOCKCHAIN_WALLET_LINKED',
  BlockchainWalletRequired = 'BLOCKCHAIN_WALLET_REQUIRED',

  // Messaging
  MessagingChannelUnknown = 'MESSAGING_CHANNEL_UNKNOWN',
  MessagingCapabilityUnsupported = 'MESSAGING_CAPABILITY_UNSUPPORTED',
  MessagingChannelUnavailable = 'MESSAGING_CHANNEL_UNAVAILABLE',
  MessagingRequestFailed = 'MESSAGING_REQUEST_FAILED',
  MessagingWebhookInvalid = 'MESSAGING_WEBHOOK_INVALID',
  MessagingMessageNotFound = 'MESSAGING_MESSAGE_NOT_FOUND',
  MessagingMessageInvalid = 'MESSAGING_MESSAGE_INVALID',
  MessagingSendFailed = 'MESSAGING_SEND_FAILED'
}

/** The error codes starting with the prefix of a module, i.e. `'RESOURCE'`. */
export type ModuleErrorCode<P extends string> = Extract<
  ErrorCode,
  `${P}_${string}`
>;

/** The error codes of a request rejected before reaching any module. */
export type RequestErrorCode =
  | ErrorCode.InternalError
  | ErrorCode.ValidationFailed
  | ErrorCode.MalformedRequest
  | ErrorCode.UnsupportedMediaType
  | ErrorCode.PayloadTooLarge
  | ErrorCode.RouteNotFound
  | ErrorCode.RateLimited
  | ErrorCode.RequestFailed
  | ErrorCode.RequestTimeout;
