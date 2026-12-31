import {
  applicationErrorMapping,
  ErrorCode,
  ErrorHttpMapping,
  isFrameworkErrorCode
} from '@appweaver/common';

/** The HTTP mapping of every framework error code. */
export const errorHttpMap: { readonly [C in ErrorCode]: ErrorHttpMapping } = {
  [ErrorCode.InternalError]: { status: 500, title: 'Internal server error' },
  [ErrorCode.ValidationFailed]: { status: 400, title: 'Validation failed' },
  [ErrorCode.MalformedRequest]: { status: 400, title: 'Malformed request' },
  [ErrorCode.UnsupportedMediaType]: {
    status: 415,
    title: 'Unsupported media type'
  },
  [ErrorCode.PayloadTooLarge]: { status: 413, title: 'Payload too large' },
  [ErrorCode.RouteNotFound]: { status: 404, title: 'Route not found' },
  [ErrorCode.RateLimited]: { status: 429, title: 'Too many requests' },
  [ErrorCode.RequestTimeout]: { status: 503, title: 'Request timed out' },
  [ErrorCode.RequestFailed]: { status: 400, title: 'Request failed' },

  [ErrorCode.ConfigurationInvalid]: {
    status: 500,
    title: 'Invalid configuration'
  },
  [ErrorCode.ContextDefinitionMissing]: {
    status: 500,
    title: 'Missing context definition'
  },
  [ErrorCode.ContextDefinitionDuplicate]: {
    status: 500,
    title: 'Duplicate context definition'
  },
  [ErrorCode.ContextServerUnavailable]: {
    status: 500,
    title: 'Server unavailable'
  },
  [ErrorCode.ContextShutdownTimeout]: {
    status: 500,
    title: 'Shutdown timed out'
  },

  [ErrorCode.ModuleInvalid]: { status: 500, title: 'Invalid module' },
  [ErrorCode.ModuleMissing]: { status: 500, title: 'Missing module' },
  [ErrorCode.ModuleDuplicate]: { status: 500, title: 'Duplicate module' },
  [ErrorCode.ModuleIncompatible]: {
    status: 500,
    title: 'Incompatible module'
  },
  [ErrorCode.ModuleProviderMissing]: {
    status: 500,
    title: 'Missing provider'
  },
  [ErrorCode.ModuleProviderAmbiguous]: {
    status: 500,
    title: 'Ambiguous provider'
  },

  [ErrorCode.DatabaseUniqueViolation]: {
    status: 409,
    title: 'Unique constraint violation'
  },
  [ErrorCode.DatabaseForeignKeyViolation]: {
    status: 409,
    title: 'Relation constraint violation'
  },
  [ErrorCode.DatabaseNullViolation]: {
    status: 400,
    title: 'Required field missing'
  },
  [ErrorCode.DatabaseValueTooLong]: { status: 400, title: 'Value too long' },
  [ErrorCode.DatabaseValueOutOfRange]: {
    status: 400,
    title: 'Value out of range'
  },
  [ErrorCode.DatabaseInvalidValue]: { status: 400, title: 'Invalid value' },
  [ErrorCode.DatabaseRecordNotFound]: {
    status: 404,
    title: 'Record not found'
  },
  [ErrorCode.DatabaseWriteConflict]: { status: 409, title: 'Write conflict' },
  [ErrorCode.DatabaseInvalidTransaction]: {
    status: 500,
    title: 'Invalid transaction'
  },
  [ErrorCode.DatabaseUnavailable]: {
    status: 503,
    title: 'Database unavailable'
  },
  [ErrorCode.DatabaseOperationFailed]: {
    status: 500,
    title: 'Database operation failed'
  },

  [ErrorCode.ResourceNotFound]: { status: 404, title: 'Resource not found' },
  [ErrorCode.ResourceForbidden]: {
    status: 403,
    title: 'Resource access forbidden'
  },
  [ErrorCode.ResourceInvalidSort]: { status: 400, title: 'Invalid sort' },
  [ErrorCode.ResourceFilterTooComplex]: {
    status: 400,
    title: 'Filter too complex'
  },
  [ErrorCode.ResourceInvalidAggregate]: {
    status: 400,
    title: 'Invalid aggregation'
  },
  [ErrorCode.ResourceInvalidCursor]: {
    status: 400,
    title: 'Invalid pagination cursor'
  },
  [ErrorCode.ResourcePreconditionFailed]: {
    status: 412,
    title: 'Resource changed since it was read'
  },
  [ErrorCode.ResourceOffsetTooLarge]: {
    status: 400,
    title: 'Page offset too large'
  },
  [ErrorCode.ResourceInvalidQueryParameter]: {
    status: 400,
    title: 'Invalid query parameter'
  },
  [ErrorCode.ResourceInvalidRelation]: {
    status: 400,
    title: 'Invalid relation'
  },
  [ErrorCode.ResourceDeleteRestricted]: {
    status: 409,
    title: 'Delete restricted'
  },

  [ErrorCode.AuthUnauthorized]: { status: 401, title: 'Unauthorized' },
  [ErrorCode.AuthInvalidCredentials]: {
    status: 401,
    title: 'Invalid credentials'
  },
  [ErrorCode.AuthInvalidHeader]: {
    status: 401,
    title: 'Invalid authorization header'
  },
  [ErrorCode.AuthInvalidToken]: { status: 401, title: 'Invalid token' },
  [ErrorCode.AuthTokenExpired]: { status: 401, title: 'Token expired' },
  [ErrorCode.AuthRefreshTokenReused]: {
    status: 401,
    title: 'Refresh token used again'
  },
  [ErrorCode.AuthForbidden]: { status: 403, title: 'Forbidden' },
  [ErrorCode.AuthScopeForbidden]: {
    status: 403,
    title: 'Token scope forbidden'
  },
  [ErrorCode.AuthCsrfInvalid]: {
    status: 403,
    title: 'CSRF token missing or invalid'
  },
  [ErrorCode.AuthUserNotFound]: {
    status: 400,
    title: 'User not found or disabled'
  },
  [ErrorCode.AuthPasswordDisabled]: {
    status: 403,
    title: 'Password authentication disabled'
  },
  [ErrorCode.AuthPasswordInvalid]: { status: 403, title: 'Invalid password' },
  [ErrorCode.AuthPasswordWeak]: { status: 400, title: 'Password too weak' },
  [ErrorCode.AuthPasswordRequired]: {
    status: 401,
    title: 'Password confirmation required'
  },
  [ErrorCode.AuthApiKeyMissing]: { status: 401, title: 'API key missing' },
  [ErrorCode.AuthApiKeyInvalid]: { status: 401, title: 'Invalid API key' },
  [ErrorCode.AuthApiKeyExpired]: { status: 403, title: 'API key expired' },
  [ErrorCode.AuthApiKeyPermissionDenied]: {
    status: 403,
    title: 'API key permission denied'
  },
  [ErrorCode.AuthProxyAuthenticationRequired]: {
    status: 407,
    title: 'Proxy authentication required'
  },
  [ErrorCode.AuthInvalidRedirectUrl]: {
    status: 400,
    title: 'Invalid redirect URL'
  },

  [ErrorCode.AccountFeatureUnavailable]: {
    status: 501,
    title: 'Account feature unavailable'
  },
  [ErrorCode.AccountEmailAlreadyVerified]: {
    status: 409,
    title: 'Email already verified'
  },
  [ErrorCode.AccountPasswordNotSet]: { status: 403, title: 'Password not set' },
  [ErrorCode.AccountEmailNotVerified]: {
    status: 403,
    title: 'Email not verified'
  },
  [ErrorCode.AccountPhoneNotVerified]: {
    status: 403,
    title: 'Phone number not verified'
  },
  [ErrorCode.AccountPhoneAlreadyVerified]: {
    status: 409,
    title: 'Phone number already verified'
  },
  [ErrorCode.AccountPhoneNotSet]: {
    status: 400,
    title: 'Phone number not set'
  },
  [ErrorCode.AccountTwoFactorMethodUnavailable]: {
    status: 400,
    title: '2FA method unavailable'
  },
  [ErrorCode.AccountTwoFactorMethodNotEnabled]: {
    status: 400,
    title: '2FA method not enabled'
  },
  [ErrorCode.AccountTwoFactorMethodAlreadyEnabled]: {
    status: 409,
    title: '2FA method already enabled'
  },
  [ErrorCode.AccountTwoFactorCodeInvalid]: {
    status: 400,
    title: 'Invalid 2FA code'
  },
  [ErrorCode.AccountTwoFactorTooManyAttempts]: {
    status: 429,
    title: 'Too many 2FA attempts'
  },

  [ErrorCode.OAuth2ProviderError]: {
    status: 502,
    title: 'OAuth2 provider error'
  },
  [ErrorCode.OAuth2EmailUnavailable]: {
    status: 403,
    title: 'OAuth2 email unavailable'
  },
  [ErrorCode.OAuth2EmailUnverified]: {
    status: 403,
    title: 'OAuth2 email unverified'
  },
  [ErrorCode.OAuth2RegistrationDisabled]: {
    status: 403,
    title: 'OAuth2 registration disabled'
  },
  [ErrorCode.OAuth2AccountConflict]: {
    status: 409,
    title: 'OAuth2 account linked to another user'
  },
  [ErrorCode.OAuth2UserRejected]: {
    status: 403,
    title: 'OAuth2 user rejected'
  },

  [ErrorCode.RecaptchaMissing]: { status: 400, title: 'reCAPTCHA missing' },
  [ErrorCode.RecaptchaInvalid]: { status: 400, title: 'Invalid reCAPTCHA' },
  [ErrorCode.RecaptchaActionMismatch]: {
    status: 403,
    title: 'reCAPTCHA action mismatch'
  },
  [ErrorCode.RecaptchaLowScore]: { status: 403, title: 'reCAPTCHA low score' },
  [ErrorCode.RecaptchaUnavailable]: {
    status: 502,
    title: 'reCAPTCHA unavailable'
  },

  [ErrorCode.TurnstileMissing]: { status: 400, title: 'Turnstile missing' },
  [ErrorCode.TurnstileInvalid]: { status: 400, title: 'Invalid Turnstile' },
  [ErrorCode.TurnstileActionMismatch]: {
    status: 403,
    title: 'Turnstile action mismatch'
  },
  [ErrorCode.TurnstileUnavailable]: {
    status: 502,
    title: 'Turnstile unavailable'
  },

  [ErrorCode.FileNotFound]: { status: 404, title: 'File not found' },
  [ErrorCode.FileForbidden]: { status: 403, title: 'File access forbidden' },
  [ErrorCode.FileFieldNotFound]: { status: 400, title: 'File field not found' },
  [ErrorCode.FileUnsupportedType]: {
    status: 415,
    title: 'Unsupported file type'
  },
  [ErrorCode.FileTooLarge]: { status: 413, title: 'File too large' },
  [ErrorCode.FileLimitExceeded]: {
    status: 400,
    title: 'File limit exceeded'
  },
  [ErrorCode.FileInvalidPath]: { status: 400, title: 'Invalid file path' },
  [ErrorCode.FileNoneProvided]: { status: 400, title: 'No files provided' },
  [ErrorCode.FileUploadFailed]: { status: 400, title: 'File upload failed' },
  [ErrorCode.FileDeleteFailed]: { status: 400, title: 'File delete failed' },
  [ErrorCode.FileStorageError]: { status: 500, title: 'File storage error' },
  [ErrorCode.FileVersionNotFound]: {
    status: 404,
    title: 'File version not found'
  },
  [ErrorCode.FileVersioningDisabled]: {
    status: 400,
    title: 'File versioning disabled'
  },
  [ErrorCode.FileReplaceTargetInvalid]: {
    status: 400,
    title: 'Invalid file to replace'
  },
  [ErrorCode.FileProcessingFailed]: {
    status: 422,
    title: 'File processing failed'
  },
  [ErrorCode.FileProcessorError]: {
    status: 500,
    title: 'File processor error'
  },
  [ErrorCode.FileNotReady]: { status: 409, title: 'File not ready' },

  [ErrorCode.ExportFailed]: { status: 500, title: 'Export failed' },

  [ErrorCode.QueueClosed]: { status: 503, title: 'Queue closed' },
  [ErrorCode.QueueUnavailable]: { status: 503, title: 'Queue unavailable' },
  [ErrorCode.QueueJobTimeout]: { status: 504, title: 'Queue job timed out' },

  [ErrorCode.MailerSendFailed]: { status: 502, title: 'Email sending failed' },
  [ErrorCode.MailerSenderMissing]: {
    status: 500,
    title: 'Email sender missing'
  },

  [ErrorCode.SmsSendFailed]: { status: 502, title: 'SMS sending failed' },

  [ErrorCode.TemplateNotFound]: { status: 500, title: 'Template not found' },
  [ErrorCode.TemplateRenderFailed]: {
    status: 500,
    title: 'Template rendering failed'
  },
  [ErrorCode.TemplateLoadFailed]: {
    status: 500,
    title: 'Template loading failed'
  },
  [ErrorCode.TemplatePreviewNotFound]: {
    status: 404,
    title: 'Template preview not found'
  },

  [ErrorCode.LocaleLoadFailed]: {
    status: 500,
    title: 'Locale loading failed'
  },

  [ErrorCode.LockNotAcquired]: { status: 503, title: 'Resource is locked' },

  [ErrorCode.MemoryUnavailable]: { status: 503, title: 'Memory unavailable' },

  [ErrorCode.MemoryValueInvalid]: {
    status: 500,
    title: 'Memory value invalid'
  },

  [ErrorCode.RealtimeTicketInvalid]: {
    status: 401,
    title: 'Invalid realtime ticket'
  },
  [ErrorCode.RealtimeChannelUnknown]: {
    status: 404,
    title: 'Unknown realtime channel'
  },
  [ErrorCode.RealtimeSubscriptionDenied]: {
    status: 403,
    title: 'Realtime subscription denied'
  },
  [ErrorCode.RealtimeSubscriptionLimit]: {
    status: 429,
    title: 'Too many realtime subscriptions'
  },
  [ErrorCode.RealtimeActionUnknown]: {
    status: 404,
    title: 'Unknown realtime action'
  },
  [ErrorCode.RealtimeActionDenied]: {
    status: 403,
    title: 'Realtime action denied'
  },
  [ErrorCode.RealtimePayloadInvalid]: {
    status: 400,
    title: 'Invalid realtime payload'
  },
  [ErrorCode.RealtimeMessageInvalid]: {
    status: 400,
    title: 'Invalid realtime message'
  },
  [ErrorCode.RealtimeConnectionLimit]: {
    status: 429,
    title: 'Too many realtime connections'
  },
  [ErrorCode.RealtimeRateLimited]: {
    status: 429,
    title: 'Realtime messages rate limited'
  },
  [ErrorCode.RealtimeTransportDisabled]: {
    status: 404,
    title: 'Realtime transport disabled'
  },
  [ErrorCode.RealtimeStreamNotFound]: {
    status: 404,
    title: 'Realtime stream not found'
  },
  [ErrorCode.RealtimeStreamEnded]: {
    status: 409,
    title: 'Realtime stream ended'
  },
  [ErrorCode.RealtimeStreamLost]: {
    status: 503,
    title: 'Realtime stream lost'
  },
  [ErrorCode.RealtimeStreamAccept]: {
    status: 406,
    title: 'Realtime stream not accepted'
  },
  [ErrorCode.RealtimeInputLimit]: {
    status: 413,
    title: 'Realtime input too large'
  },
  [ErrorCode.RealtimeShuttingDown]: {
    status: 503,
    title: 'Realtime server shutting down'
  },

  [ErrorCode.AiModelUnknown]: { status: 500, title: 'AI model unknown' },
  [ErrorCode.AiRequestInvalid]: { status: 400, title: 'Invalid AI request' },
  [ErrorCode.AiCapabilityUnsupported]: {
    status: 400,
    title: 'AI capability not supported by the model'
  },
  [ErrorCode.AiRequestFailed]: { status: 502, title: 'AI request failed' },
  [ErrorCode.AiAuthFailed]: {
    status: 502,
    title: 'AI provider authentication failed'
  },
  [ErrorCode.AiRateLimited]: { status: 429, title: 'AI provider rate limited' },
  [ErrorCode.AiTimeout]: { status: 504, title: 'AI request timed out' },
  [ErrorCode.AiProviderUnavailable]: {
    status: 503,
    title: 'AI provider unavailable'
  },
  [ErrorCode.AiContextLengthExceeded]: {
    status: 422,
    title: 'AI context length exceeded'
  },
  [ErrorCode.AiOutputInvalid]: {
    status: 502,
    title: 'Invalid AI model output'
  },

  [ErrorCode.McpOriginDenied]: { status: 403, title: 'MCP origin denied' },
  [ErrorCode.McpInputInvalid]: { status: 400, title: 'Invalid MCP tool input' },
  [ErrorCode.McpResultTooLarge]: {
    status: 413,
    title: 'MCP tool result too large'
  },
  [ErrorCode.McpRateLimited]: { status: 429, title: 'MCP rate limit exceeded' },

  [ErrorCode.PaymentGatewayUnknown]: {
    status: 500,
    title: 'Payment gateway unknown'
  },
  [ErrorCode.PaymentGatewayFailed]: {
    status: 502,
    title: 'Payment gateway request failed'
  },
  [ErrorCode.PaymentGatewayUnavailable]: {
    status: 503,
    title: 'Payment gateway unavailable'
  },
  [ErrorCode.PaymentRequestInvalid]: {
    status: 400,
    title: 'Invalid payment request'
  },
  [ErrorCode.PaymentCapabilityUnsupported]: {
    status: 501,
    title: 'Payment capability not supported by the gateway'
  },
  [ErrorCode.PaymentDeclined]: { status: 402, title: 'Payment declined' },
  [ErrorCode.PaymentNotFound]: { status: 404, title: 'Payment not found' },
  [ErrorCode.PaymentInvalidState]: {
    status: 409,
    title: 'Invalid payment state'
  },
  [ErrorCode.PaymentAmountInvalid]: {
    status: 400,
    title: 'Invalid payment amount'
  },
  [ErrorCode.PaymentCurrencyUnsupported]: {
    status: 400,
    title: 'Payment currency not supported'
  },
  [ErrorCode.PaymentRefundExceeded]: {
    status: 409,
    title: 'Refund exceeds the refundable amount'
  },
  [ErrorCode.PaymentMethodNotFound]: {
    status: 404,
    title: 'Payment method not found'
  },
  [ErrorCode.PaymentPlanUnknown]: {
    status: 404,
    title: 'Payment plan unknown'
  },
  [ErrorCode.PaymentSubscriptionNotFound]: {
    status: 404,
    title: 'Subscription not found'
  },
  [ErrorCode.PaymentSubscriptionsDisabled]: {
    status: 501,
    title: 'Subscriptions disabled'
  },
  [ErrorCode.PaymentWebhookInvalid]: {
    status: 400,
    title: 'Invalid payment webhook'
  },

  [ErrorCode.BlockchainNetworkUnknown]: {
    status: 500,
    title: 'Blockchain network unknown'
  },
  [ErrorCode.BlockchainWalletUnknown]: {
    status: 500,
    title: 'Blockchain wallet unknown'
  },
  [ErrorCode.BlockchainContractUnknown]: {
    status: 500,
    title: 'Blockchain contract unknown'
  },
  [ErrorCode.BlockchainCapabilityUnsupported]: {
    status: 501,
    title: 'Blockchain capability not supported by the network'
  },
  [ErrorCode.BlockchainRequestInvalid]: {
    status: 400,
    title: 'Invalid blockchain request'
  },
  [ErrorCode.BlockchainAddressInvalid]: {
    status: 400,
    title: 'Invalid blockchain address'
  },
  [ErrorCode.BlockchainAmountInvalid]: {
    status: 400,
    title: 'Invalid blockchain amount'
  },
  [ErrorCode.BlockchainRequestFailed]: {
    status: 502,
    title: 'Blockchain request failed'
  },
  [ErrorCode.BlockchainNetworkUnavailable]: {
    status: 503,
    title: 'Blockchain network unavailable'
  },
  [ErrorCode.BlockchainInsufficientFunds]: {
    status: 409,
    title: 'Insufficient funds'
  },
  [ErrorCode.BlockchainContractReverted]: {
    status: 409,
    title: 'Contract call reverted'
  },
  [ErrorCode.BlockchainLimitExceeded]: {
    status: 403,
    title: 'Wallet transaction limit exceeded'
  },
  [ErrorCode.BlockchainTransactionNotFound]: {
    status: 404,
    title: 'Blockchain transaction not found'
  },
  [ErrorCode.BlockchainTransactionFailed]: {
    status: 409,
    title: 'Blockchain transaction failed'
  },
  [ErrorCode.BlockchainTransactionTimeout]: {
    status: 504,
    title: 'Blockchain transaction not confirmed in time'
  },
  [ErrorCode.BlockchainSignatureInvalid]: {
    status: 401,
    title: 'Invalid wallet signature'
  },
  [ErrorCode.BlockchainWalletNotLinked]: {
    status: 404,
    title: 'Wallet not linked to a user'
  },
  [ErrorCode.BlockchainWalletLinked]: {
    status: 409,
    title: 'Wallet linked to another user'
  },
  [ErrorCode.BlockchainWalletRequired]: {
    status: 409,
    title: 'Wallet is the only sign-in of the user'
  },

  [ErrorCode.MessagingChannelUnknown]: {
    status: 500,
    title: 'Messaging channel unknown'
  },
  [ErrorCode.MessagingCapabilityUnsupported]: {
    status: 501,
    title: 'Messaging capability not supported by the channel'
  },
  [ErrorCode.MessagingChannelUnavailable]: {
    status: 503,
    title: 'Messaging channel unavailable'
  },
  [ErrorCode.MessagingRequestFailed]: {
    status: 502,
    title: 'Messaging request failed'
  },
  [ErrorCode.MessagingWebhookInvalid]: {
    status: 400,
    title: 'Invalid messaging webhook'
  },
  [ErrorCode.MessagingMessageNotFound]: {
    status: 404,
    title: 'Message not found'
  },
  [ErrorCode.MessagingMessageInvalid]: {
    status: 400,
    title: 'Invalid message'
  },
  [ErrorCode.MessagingSendFailed]: {
    status: 502,
    title: 'Message sending failed'
  },

  [ErrorCode.TimeSeriesNotEnabled]: {
    status: 404,
    title: 'Time series not enabled'
  },
  [ErrorCode.TimeSeriesInvalidField]: {
    status: 400,
    title: 'Invalid time series field'
  },
  [ErrorCode.TimeSeriesInvalidValue]: {
    status: 400,
    title: 'Invalid time series value'
  },
  [ErrorCode.TimeSeriesInvalidTime]: {
    status: 400,
    title: 'Invalid time series point time'
  },
  [ErrorCode.TimeSeriesInvalidRange]: {
    status: 400,
    title: 'Invalid time series range'
  },
  [ErrorCode.TimeSeriesInvalidBucket]: {
    status: 400,
    title: 'Invalid time series bucket'
  },
  [ErrorCode.TimeSeriesInvalidAggregate]: {
    status: 400,
    title: 'Invalid time series aggregate'
  },
  [ErrorCode.TimeSeriesTooManyPoints]: {
    status: 413,
    title: 'Too many time series points'
  },
  [ErrorCode.TimeSeriesTooManyResources]: {
    status: 400,
    title: 'Too many time series resources'
  },
  [ErrorCode.TimeSeriesForbidden]: {
    status: 403,
    title: 'Time series access forbidden'
  },
  [ErrorCode.TimeSeriesUnsupported]: {
    status: 501,
    title: 'Time series operation not supported'
  },

  [ErrorCode.SpatialInvalidGeometry]: {
    status: 400,
    title: 'Invalid geometry'
  },
  [ErrorCode.SpatialInvalidFilter]: {
    status: 400,
    title: 'Invalid spatial filter'
  },
  [ErrorCode.SpatialTooManyCandidates]: {
    status: 400,
    title: 'Too many spatial matches'
  }
};

/**
 * Returns the HTTP mapping of a framework or application error code, or
 * undefined for a code that is not registered.
 */
export function errorHttpMapping(code: string): ErrorHttpMapping | undefined {
  return isFrameworkErrorCode(code)
    ? errorHttpMap[code]
    : applicationErrorMapping(code);
}
