// CAUTION: The constants in this file should not be changed without good reason.
// They are typically only modified when changes occur in other Appweaver packages
// (such as core and common) to reflect new route paths or methods.

/** Supported frameworks for generating the client class. */
export const FRAMEWORKS = ['fetch', 'angular', 'react'] as const;

/** Custom OpenAPI extension key used for extracting route prefixes and base paths to their resources. */
export const CONFIG_FIELD = 'x-appweaver-config';

/** Custom OpenAPI extension key used for extracting resources names from schema CRUD objects. */
export const CONFIG_RESOURCE_FIELD = 'x-appweaver-resource';

/** The methods of a path item, in the order their types are declared. */
export const HTTP_METHODS = [
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
  'trace'
] as const;

/** Title of the RFC 9457 problem details schema of every Appweaver error response. */
export const PROBLEM_DETAILS_TITLE = 'ProblemDetails';

/** Name of the generated type holding the error codes of the API. */
export const ERROR_CODE_TYPE_NAME = 'ErrorCode';

/** Names given to the well-known enums an Appweaver schema repeats inline across its definitions.
 * The key is the enum values joined by a `|`; the value is the name of the shared type generated
 * for them. Enums that are not listed here are named after the definitions declaring them. */
export const SHARED_ENUM_NAMES: Record<string, string> = {
  'asc|desc': 'SortDirection'
};

/** The primitive types a plain filter value takes, as an Appweaver schema declares them. */
const FILTER_SCALAR = {
  anyOf: [
    { type: 'string' },
    { type: 'number' },
    { type: 'boolean' },
    { type: 'null' }
  ]
};

/** Shapes an Appweaver schema repeats inline across its definitions, and the name of the shared
 * definition each of them is hoisted into. A `$ref` names the title of the definition it points
 * to, since the keys the definitions are generated under vary per document. The shapes are
 * matched in the order they are declared, so an outer shape is hoisted before the shapes nested
 * inside it (i.e. `QueryFilterValue` before the `QueryFilterScalar` it is built from). */
export const SHARED_SCHEMA_SHAPES: {
  name: string;
  schema: Record<string, unknown>;
}[] = [
  {
    name: 'QueryFilterValue',
    schema: {
      anyOf: [
        FILTER_SCALAR,
        { type: 'array', items: FILTER_SCALAR },
        { $ref: 'QueryCondition' }
      ]
    }
  },
  { name: 'QueryFilterScalar', schema: FILTER_SCALAR }
];

/** Suffix used when generating the TypeScript module type name for a resource. */
export const RESOURCE_MODULE_TYPE = 'ResourceModuleType';

/** Maps CRUD operation names to HTTP methods used for matching OpenAPI paths to `ResourceClient` methods. */
export const RESOURCE_OPERATIONS = {
  find: 'get',
  query: 'post',
  aggregate: 'post',
  create: 'post',
  update: 'patch',
  replace: 'put',
  delete: 'delete',
  export: 'post',
  uploadFiles: 'post',
  deleteFiles: 'post',
  fileVersions: 'get',
  deleteFileVersions: 'post',
  bulkCreate: 'post',
  bulkUpdate: 'patch',
  bulkReplace: 'put',
  bulkDelete: 'delete',
  writeSeries: 'post',
  writeManySeries: 'post',
  querySeries: 'get',
  queryManySeries: 'post',
  deleteSeries: 'post'
} as const;

/** The operations of the files of a resource, which a model without files cannot have. */
export const RESOURCE_FILE_OPERATIONS = [
  'uploadFiles',
  'deleteFiles',
  'fileVersions',
  'deleteFileVersions'
] as const;

/** The operations of the time series of a resource, which a model without series cannot have. */
export const RESOURCE_SERIES_OPERATIONS = [
  'writeSeries',
  'writeManySeries',
  'querySeries',
  'queryManySeries',
  'deleteSeries'
] as const;

/** Expected type keys for a resource used for type inference. */
export const RESOURCE_TYPES = [
  'single',
  'multiple',
  'create',
  'update',
  'replace',
  'queryRequest',
  'queryResponse',
  'querySort',
  'aggregateRequest',
  'aggregateResponse',
  'exportRequest',
  'files',
  'fileUpload',
  'fileDelete',
  'fileVersionDelete',
  'seriesWrite',
  'seriesBulkWrite',
  'seriesQuery',
  'seriesPoints',
  'seriesBulkPoints'
] as const;

/** Type name used when generating the TypeScript module type for the auth module. */
export const AUTH_MODULE_TYPE = 'AuthModuleType';

/** Maps auth operation names to HTTP methods used for matchingOpenAPI paths to `AuthClient` methods.
 * The operation names are matching the real API paths (without a prefix and in camelCase format) from the OpenAPI. */
export const AUTH_OPERATIONS = {
  login: 'post',
  logout: 'post',
  refresh: 'post',
  changePassword: 'post',
  exchangeToken: 'post',
  me: 'get',
  listSessions: 'get',
  endSession: 'delete',
  endOtherSessions: 'delete'
} as const;

/** The paths of the auth operations whose name is not their path, relative to the auth prefix, without the path
 * parameters. */
export const AUTH_OPERATION_PATHS: Partial<
  Record<keyof typeof AUTH_OPERATIONS, string>
> = {
  listSessions: 'sessions',
  endSession: 'sessions',
  endOtherSessions: 'sessions'
};

/** Expected type keys for the auth module used for type safety. */
export const AUTH_TYPES = [
  'loginRequest',
  'authenticationResponse',
  'logoutResponse',
  'changePasswordRequest',
  'exchangeTokenRequest',
  'authSessionsResponse',
  'identity'
] as const;

/** Type name used when generating the TypeScript module type for the account module. */
export const ACCOUNT_MODULE_TYPE = 'AccountModuleType';

/** Maps account operation names to HTTP methods used for matching OpenAPI paths to `AccountClient` methods.
 * The operation names are matching the real API paths (without a prefix and in camelCase format) from the OpenAPI. */
export const ACCOUNT_OPERATIONS = {
  sendVerifyEmail: 'post',
  verifyEmail: 'post',
  verifyEmailRedirect: 'get',
  sendResetPassword: 'post',
  resetPassword: 'post',
  sendVerifyPhone: 'post',
  verifyPhone: 'post'
} as const;

/** Expected type keys for the account module which covers email and phone verification and password reset. */
export const ACCOUNT_TYPES = [
  'sendEmailVerificationRequest',
  'statusResponse',
  'emailVerificationRequest',
  'sendResetPasswordRequest',
  'resetPasswordRequest',
  'sendPhoneVerificationRequest',
  'challengeResponse',
  'verifyPhoneRequest'
] as const;

/** Type name used when generating the TypeScript module type for the two-factor authentication module. */
export const TWO_FACTOR_MODULE_TYPE = 'TwoFactorModuleType';

/** Maps the two-factor authentication operation names to HTTP methods used for matching OpenAPI paths to
 * `TwoFactorClient` methods. */
export const TWO_FACTOR_OPERATIONS = {
  challenge: 'post',
  verify: 'post',
  listMethods: 'get',
  enableMethod: 'post',
  orderMethods: 'put',
  disableMethod: 'delete',
  setupTotp: 'post',
  confirmTotp: 'post',
  generateRecoveryCodes: 'post',
  listDevices: 'get',
  forgetDevice: 'delete',
  forgetAllDevices: 'delete'
} as const;

/** The paths of the two-factor authentication operations whose name is not their path, relative to the 2FA prefix,
 * without the path parameters. */
export const TWO_FACTOR_OPERATION_PATHS: Partial<
  Record<keyof typeof TWO_FACTOR_OPERATIONS, string>
> = {
  listMethods: 'methods',
  enableMethod: 'methods',
  orderMethods: 'methods/order',
  disableMethod: 'methods',
  setupTotp: 'totp/setup',
  confirmTotp: 'totp/confirm',
  generateRecoveryCodes: 'recovery-codes',
  listDevices: 'devices',
  forgetDevice: 'devices',
  forgetAllDevices: 'devices'
};

/** Expected type keys for the two-factor authentication module. */
export const TWO_FACTOR_TYPES = [
  'challengeRequest',
  'challengeResponse',
  'verifyRequest',
  'verifyResponse',
  'methodsResponse',
  'enableMethodRequest',
  'orderMethodsRequest',
  'disableMethodRequest',
  'totpSetupResponse',
  'totpConfirmRequest',
  'recoveryCodesRequest',
  'recoveryCodesResponse',
  'devicesResponse'
] as const;

/** Custom OpenAPI extension key naming the framework module of an operation, i.e. `payments`. */
export const CONFIG_MODULE_FIELD = 'x-appweaver-module';

/** Type name used when generating the TypeScript module type for the payments module. */
export const PAYMENTS_MODULE_TYPE = 'PaymentsModuleType';

/** Maps the payments operation names to HTTP methods used for matching OpenAPI paths to `PaymentsClient` methods. */
export const PAYMENTS_OPERATIONS = {
  setupPaymentMethod: 'post',
  setDefaultPaymentMethod: 'post',
  removePaymentMethod: 'delete',
  subscribe: 'post',
  subscribeCheckout: 'post',
  cancelSubscription: 'post',
  resumeSubscription: 'post',
  changePlan: 'post',
  portal: 'post',
  refund: 'post',
  capture: 'post',
  cancel: 'post',
  accept: 'post',
  sync: 'post'
} as const;

/** The paths of the payments operations, relative to the API prefix, without their last path parameter. */
export const PAYMENTS_OPERATION_PATHS: Record<
  keyof typeof PAYMENTS_OPERATIONS,
  string
> = {
  setupPaymentMethod: 'payment-methods/setup',
  setDefaultPaymentMethod: 'payment-methods/{id}/default',
  removePaymentMethod: 'payment-methods',
  subscribe: 'payment-subscriptions/subscribe',
  subscribeCheckout: 'payment-subscriptions/checkout',
  cancelSubscription: 'payment-subscriptions/{id}/cancel',
  resumeSubscription: 'payment-subscriptions/{id}/resume',
  changePlan: 'payment-subscriptions/{id}/plan',
  portal: 'payments/portal',
  refund: 'payments/{id}/refund',
  capture: 'payments/{id}/capture',
  cancel: 'payments/{id}/cancel',
  accept: 'payments/{id}/accept',
  sync: 'payments/{id}/sync'
};

/** Expected type keys for the payments module. */
export const PAYMENTS_TYPES = [
  'setupRequest',
  'setupResponse',
  'subscribeRequest',
  'checkoutRequest',
  'subscriptionResponse',
  'cancelSubscriptionRequest',
  'changePlanRequest',
  'portalRequest',
  'portalResponse',
  'refundRequest',
  'captureRequest'
] as const;

/** The type keys of the records the payments operations answer with, and the resources they are the records of. */
export const PAYMENTS_RECORD_TYPES = {
  payment: 'Payment',
  paymentMethod: 'PaymentMethod',
  subscription: 'PaymentSubscription',
  transaction: 'PaymentTransaction'
} as const;

/** Type name used when generating the TypeScript module type for the health module. */
export const HEALTH_MODULE_TYPE = 'HealthModuleType';

/** Custom OpenAPI extension key of the channels, resources and actions of the realtime routes. */
export const REALTIME_FIELD = 'x-appweaver-realtime';

/** Name of the generated type of the channels, resources and actions of the realtime client. */
export const REALTIME_MODULE_TYPE = 'RealtimeModuleType';

/** Maps health check operations to HTTP GET methods used for matching OpenAPI paths to `HealthClient` methods.
 * The operation names are matching the real API paths (without a prefix and in camelCase format) from the OpenAPI. */
export const HEALTH_OPERATIONS = {
  check: 'get',
  live: 'get',
  ready: 'get',
  metrics: 'get'
} as const;

/** Expected type keys for the health module used for `HealthClient` response typing. */
export const HEALTH_TYPES = [
  'checkResponse',
  'liveResponse',
  'readyResponse',
  'metricsResponse'
] as const;

/** The operations of the module clients reading data, which the React client makes queries of; every other operation
 * is a mutation. No two module clients share the name of an operation only one of them reads with. */
export const QUERY_OPERATIONS = [
  'find',
  'query',
  'aggregate',
  'fileVersions',
  'querySeries',
  'queryManySeries',
  'me',
  'listSessions',
  'listMethods',
  'listDevices',
  'check',
  'live',
  'ready',
  'metrics'
] as const;

/** Maps file-serving operations to HTTP GET methods used for identifying public and protected file endpoints.
 * The operation names are matching the real API paths (without a prefix and in camelCase format) from the OpenAPI. */
export const FILE_OPERATIONS = { public: 'get', protected: 'get' } as const;
