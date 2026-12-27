import { ErrorCode } from './error-code';
import { FieldError } from './problem-details';

type ModelDetails = { model: string };
type FieldsDetails = { fields: string[]; model?: string; constraint?: string };
type FileDetails = { fileName: string };
/** The model reference and the endpoint of a failed AI call, with the HTTP status and the error code of the provider. */
type AiProviderDetails = {
  model: string;
  endpoint: string;
  status?: number;
  providerCode?: string;
};

/** The gateway of a failed payment request, with the HTTP status and the error code the provider answered. */
type PaymentGatewayDetails = {
  gateway: string;
  operation?: string;
  status?: number;
  providerCode?: string;
};

/** The network of a failed blockchain request, with the operation and the error code its node answered. */
type MessagingChannelDetails = {
  channel: string;
  driver: string;
  /** The code or the status the provider answered with */
  providerCode?: string | number;
};

type BlockchainNetworkDetails = {
  network: string;
  operation?: string;
  status?: number;
  providerCode?: string;
};

/**
 * The details every error code carries, returned as the `details` of its
 * problem details response. A code missing here carries an empty object.
 */
export interface ErrorDetailsMap {
  [ErrorCode.ValidationFailed]: { errors: FieldError[] };
  [ErrorCode.RateLimited]: { retryAfter?: number };

  [ErrorCode.ConfigurationInvalid]: { errors?: string[] };
  [ErrorCode.ContextDefinitionMissing]: { name: string; kind: string };
  [ErrorCode.ContextDefinitionDuplicate]: { name: string };
  [ErrorCode.ContextShutdownTimeout]: { hook: string };

  [ErrorCode.ModuleInvalid]: { path: string };
  [ErrorCode.ModuleMissing]: { name: string; requiredBy: string };
  [ErrorCode.ModuleDuplicate]: { name: string; paths: string[] };
  [ErrorCode.ModuleIncompatible]: {
    name: string;
    framework: string;
    version: string;
  };
  [ErrorCode.ModuleProviderMissing]: { contract: string; provider: string };
  [ErrorCode.ModuleProviderAmbiguous]: {
    contract: string;
    providers: string[];
  };

  [ErrorCode.DatabaseUniqueViolation]: FieldsDetails;
  [ErrorCode.DatabaseForeignKeyViolation]: FieldsDetails;
  [ErrorCode.DatabaseNullViolation]: FieldsDetails;
  [ErrorCode.DatabaseValueTooLong]: FieldsDetails;
  [ErrorCode.DatabaseValueOutOfRange]: FieldsDetails;
  [ErrorCode.DatabaseInvalidValue]: FieldsDetails;
  [ErrorCode.DatabaseRecordNotFound]: { model?: string };
  [ErrorCode.DatabaseWriteConflict]: { model?: string };
  [ErrorCode.DatabaseOperationFailed]: { model?: string; prismaCode?: string };

  [ErrorCode.ResourceNotFound]: ModelDetails & { id?: string | number };
  [ErrorCode.ResourceForbidden]: ModelDetails & { action: string };
  [ErrorCode.ResourceInvalidSort]: { model?: string; field?: string };
  [ErrorCode.ResourceFilterTooComplex]: ModelDetails & {
    limit: 'conditions' | 'depth' | 'listValues';
    max: number;
  };
  [ErrorCode.ResourceInvalidAggregate]: ModelDetails & {
    field?: string;
    operator?: string;
  };
  [ErrorCode.ResourcePreconditionFailed]: ModelDetails & {
    id: string | number;
    /** The version of the record now, its `updatedAt`, null for a model without one */
    updatedAt: string | null;
  };
  [ErrorCode.ResourceOffsetTooLarge]: ModelDetails & {
    offset: number;
    max: number;
  };
  [ErrorCode.ResourceInvalidQueryParameter]: { parameter: string };
  [ErrorCode.ResourceInvalidRelation]: ModelDetails & {
    relation: string;
    missingFields?: string[];
    unknownFields?: string[];
  };
  [ErrorCode.ResourceDeleteRestricted]: ModelDetails & { referencedBy: string };

  [ErrorCode.AuthPasswordWeak]: { reason: string };
  [ErrorCode.AuthApiKeyMissing]: { header: string };
  [ErrorCode.AuthApiKeyPermissionDenied]: {
    roles: string[];
    permissions: string[];
  };

  [ErrorCode.AccountFeatureUnavailable]: { feature: string };
  [ErrorCode.AccountTwoFactorMethodUnavailable]: {
    method: string;
    availableMethods: string[];
  };
  [ErrorCode.AccountTwoFactorMethodNotEnabled]: {
    method?: string;
    enabledMethods: string[];
  };
  [ErrorCode.AccountTwoFactorMethodAlreadyEnabled]: { method: string };
  [ErrorCode.AccountTwoFactorCodeInvalid]: { attemptsLeft: number };
  [ErrorCode.AccountTwoFactorTooManyAttempts]: { maxAttempts: number };

  [ErrorCode.OAuth2ProviderError]: { provider: string; status?: number };
  [ErrorCode.OAuth2EmailUnavailable]: { provider: string };
  [ErrorCode.OAuth2EmailUnverified]: { provider: string };

  [ErrorCode.RecaptchaMissing]: { header: string };

  [ErrorCode.TurnstileMissing]: { header: string };
  [ErrorCode.TurnstileInvalid]: { errorCodes: string[] };

  [ErrorCode.FileNotFound]: FileDetails;
  [ErrorCode.FileForbidden]: { action: string; fileName?: string };
  [ErrorCode.FileFieldNotFound]: ModelDetails & { field: string };
  [ErrorCode.FileUnsupportedType]: { mimeType: string };
  [ErrorCode.FileTooLarge]: { maxSizeBytes: number };
  [ErrorCode.FileLimitExceeded]: { maxCount: number };
  [ErrorCode.FileInvalidPath]: FileDetails;
  [ErrorCode.FileUploadFailed]: { errors: string[] };
  [ErrorCode.FileDeleteFailed]: { errors: string[] };
  [ErrorCode.FileVersionNotFound]: FileDetails & { version: number | 'latest' };
  [ErrorCode.FileVersioningDisabled]: ModelDetails & { field?: string };
  [ErrorCode.FileReplaceTargetInvalid]: FileDetails & { field: string };
  [ErrorCode.FileProcessingFailed]: {
    mimeType: string;
    reason: 'content' | 'duration';
    maxDurationMs?: number;
  };
  [ErrorCode.FileProcessorError]: { processor: string };
  [ErrorCode.FileNotReady]: FileDetails & {
    processingStatus: 'pending' | 'processing' | 'failed';
  };

  [ErrorCode.ExportFailed]: ModelDetails;

  [ErrorCode.QueueClosed]: { queue: string };
  [ErrorCode.QueueUnavailable]: { queue: string };
  [ErrorCode.QueueJobTimeout]: { queue: string; timeout: number };

  [ErrorCode.MailerSendFailed]: {
    provider: string;
    subject?: string;
    status?: number;
    providerCode?: string | number;
  };

  [ErrorCode.SmsSendFailed]: {
    provider: string;
    status?: number;
    providerCode?: string | number;
  };

  [ErrorCode.TemplateNotFound]: { template: string; locale?: string };
  [ErrorCode.TemplateRenderFailed]: { template: string };
  [ErrorCode.TemplateLoadFailed]: { path: string };
  [ErrorCode.TemplatePreviewNotFound]: { template: string; locale?: string };

  [ErrorCode.LocaleLoadFailed]: { path: string };

  [ErrorCode.MemoryUnavailable]: { retryAfter?: number };
  [ErrorCode.MemoryValueInvalid]: { key: string };

  [ErrorCode.RealtimeChannelUnknown]: { channel: string };
  [ErrorCode.RealtimeSubscriptionDenied]: { channel: string };
  [ErrorCode.RealtimeSubscriptionLimit]: { limit: number };
  [ErrorCode.RealtimeActionUnknown]: { action: string };
  [ErrorCode.RealtimeActionDenied]: { action: string };
  [ErrorCode.RealtimePayloadInvalid]: {
    errors: { path: string; message: string }[];
  };
  [ErrorCode.RealtimeConnectionLimit]: { limit: number };
  [ErrorCode.RealtimeRateLimited]: { retryAfter: number };
  [ErrorCode.RealtimeTransportDisabled]: { transport: string };
  [ErrorCode.RealtimeStreamNotFound]: { streamId: string };
  [ErrorCode.RealtimeStreamEnded]: { stream: string };
  [ErrorCode.RealtimeStreamLost]: { stream: string };
  [ErrorCode.RealtimeStreamAccept]: { action: string };
  [ErrorCode.RealtimeInputLimit]: { limit: number };

  [ErrorCode.AiModelUnknown]: { model: string };
  [ErrorCode.AiRequestInvalid]: { errors: string[] };
  [ErrorCode.AiCapabilityUnsupported]: {
    model: string;
    capability: string;
  };
  [ErrorCode.AiRequestFailed]: AiProviderDetails;
  [ErrorCode.AiAuthFailed]: AiProviderDetails;
  [ErrorCode.AiRateLimited]: AiProviderDetails & { retryAfter?: number };
  [ErrorCode.AiTimeout]: AiProviderDetails;
  [ErrorCode.AiProviderUnavailable]: AiProviderDetails;
  [ErrorCode.AiContextLengthExceeded]: AiProviderDetails;
  [ErrorCode.AiOutputInvalid]: { model: string; errors: string[] };

  [ErrorCode.McpOriginDenied]: { origin: string };
  [ErrorCode.McpInputInvalid]: { tool: string; errors: string[] };
  [ErrorCode.McpResultTooLarge]: { tool: string; size: number; limit: number };
  [ErrorCode.McpRateLimited]: { limit: number; retryAfter: number };

  [ErrorCode.PaymentGatewayUnknown]: { gateway: string };
  [ErrorCode.PaymentGatewayFailed]: PaymentGatewayDetails;
  [ErrorCode.PaymentGatewayUnavailable]: PaymentGatewayDetails;
  [ErrorCode.PaymentRequestInvalid]: PaymentGatewayDetails & {
    param?: string;
  };
  [ErrorCode.PaymentCapabilityUnsupported]: {
    gateway: string;
    capability: string;
  };
  [ErrorCode.PaymentDeclined]: PaymentGatewayDetails & {
    declineCode?: string;
  };
  [ErrorCode.PaymentNotFound]: { id: string };
  [ErrorCode.PaymentInvalidState]: {
    id: string;
    status: string;
    action: string;
  };
  [ErrorCode.PaymentAmountInvalid]: { amount: number; currency?: string };
  [ErrorCode.PaymentCurrencyUnsupported]: { currency: string };
  [ErrorCode.PaymentRefundExceeded]: {
    id: string;
    amount: number;
    refundable: number;
  };
  [ErrorCode.PaymentMethodNotFound]: { id: string };
  [ErrorCode.PaymentPlanUnknown]: { plan: string };
  [ErrorCode.PaymentSubscriptionNotFound]: { id: string };
  [ErrorCode.PaymentWebhookInvalid]: { gateway: string; reason: string };

  [ErrorCode.BlockchainNetworkUnknown]: { network: string };
  [ErrorCode.BlockchainWalletUnknown]: { wallet: string };
  [ErrorCode.BlockchainContractUnknown]: { contract: string; network?: string };
  [ErrorCode.BlockchainCapabilityUnsupported]: {
    network: string;
    capability: string;
  };
  [ErrorCode.BlockchainRequestInvalid]: BlockchainNetworkDetails & {
    reason?: string;
  };
  [ErrorCode.BlockchainAddressInvalid]: { address: string; network?: string };
  [ErrorCode.BlockchainAmountInvalid]: { amount: string };
  [ErrorCode.BlockchainRequestFailed]: BlockchainNetworkDetails;
  [ErrorCode.BlockchainNetworkUnavailable]: BlockchainNetworkDetails;
  [ErrorCode.BlockchainInsufficientFunds]: BlockchainNetworkDetails & {
    address?: string;
  };
  [ErrorCode.BlockchainContractReverted]: BlockchainNetworkDetails & {
    contract?: string;
    function?: string;
    /** The reason of the revert, or the name of the custom error of the contract */
    reason?: string;
    /** The arguments of the custom error, the integers as strings */
    args?: unknown[];
  };
  [ErrorCode.BlockchainLimitExceeded]: {
    wallet: string;
    amount: string;
    limit: string;
  };
  [ErrorCode.BlockchainTransactionNotFound]: { id: string };
  [ErrorCode.BlockchainTransactionFailed]: {
    network: string;
    hash: string;
    status: string;
  };
  [ErrorCode.BlockchainTransactionTimeout]: {
    network: string;
    hash: string;
    timeout: number;
  };
  [ErrorCode.BlockchainSignatureInvalid]: { reason: string };
  [ErrorCode.BlockchainWalletNotLinked]: { address: string };
  [ErrorCode.BlockchainWalletLinked]: { address: string };
  [ErrorCode.BlockchainWalletRequired]: { address: string };

  [ErrorCode.MessagingChannelUnknown]: { channel: string };
  [ErrorCode.MessagingCapabilityUnsupported]: {
    channel: string;
    capability: string;
  };
  [ErrorCode.MessagingChannelUnavailable]: MessagingChannelDetails;
  [ErrorCode.MessagingRequestFailed]: MessagingChannelDetails;
  [ErrorCode.MessagingWebhookInvalid]: { channel: string; reason: string };
  [ErrorCode.MessagingMessageNotFound]: { id: string; channel?: string };
  [ErrorCode.MessagingMessageInvalid]: { channel: string; reason: string };
  [ErrorCode.MessagingSendFailed]: MessagingChannelDetails;

  [ErrorCode.TimeSeriesNotEnabled]: ModelDetails;
  [ErrorCode.TimeSeriesInvalidField]: ModelDetails & { field: string };
  [ErrorCode.TimeSeriesInvalidValue]: ModelDetails & {
    field: string;
    reason: string;
  };
  [ErrorCode.TimeSeriesInvalidTime]: { time: string };
  [ErrorCode.TimeSeriesInvalidRange]: { from: string; to: string };
  [ErrorCode.TimeSeriesInvalidBucket]: { bucket: string };
  [ErrorCode.TimeSeriesInvalidAggregate]: { aggregate: string };
  [ErrorCode.TimeSeriesTooManyPoints]: { maxPoints: number };
  [ErrorCode.TimeSeriesTooManyResources]: { maxResources: number };
  [ErrorCode.TimeSeriesForbidden]: ModelDetails & { action: string };
  [ErrorCode.TimeSeriesUnsupported]: { operation: string; provider: string };

  [ErrorCode.SpatialInvalidGeometry]: ModelDetails & {
    field: string;
    reason: string;
  };
  [ErrorCode.SpatialInvalidFilter]: ModelDetails & {
    field: string;
    reason: string;
  };
  [ErrorCode.SpatialTooManyCandidates]: ModelDetails & {
    field: string;
    maxCandidates: number;
  };
}

/** The details of an error code, see {@link ErrorDetailsMap}. */
export type ErrorDetails<C extends string> = C extends keyof ErrorDetailsMap
  ? ErrorDetailsMap[C]
  : Record<string, unknown>;
