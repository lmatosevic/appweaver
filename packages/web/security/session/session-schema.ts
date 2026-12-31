import { Type } from 'typebox';
import { AuthType, ErrorCode, Nullable, StringDate } from '@appweaver/common';
import { createSchemaModel } from '@appweaver/core';
import { errorResponses } from '../../errors';
import { authErrorCodes, authSchema } from '../auth-schema';

const jwtSecurity = {
  tags: ['Authentication'],
  security: authSchema([AuthType.Jwt])
};

const AuthSessionSchema = Type.Object(
  {
    id: Type.String({
      description: 'The id of the session, the `sid` of its tokens',
      example: '0198f3a2-6c1e-7b44-9d2a-5a4f3c2b1e0d'
    }),
    label: Nullable(
      Type.String({
        description: 'The user agent of the sign-in that started the session',
        example: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5)'
      })
    ),
    createdAt: StringDate(),
    usedAt: StringDate({
      description:
        'When the session was started or its tokens were last refreshed'
    }),
    expiresAt: StringDate(),
    current: Type.Boolean({
      description: 'Whether it is the session of the request'
    })
  },
  { description: 'A session of the user, started by a sign-in' }
);

export const AuthSessionsResponse = Type.Object(
  {
    sessions: Type.Array(AuthSessionSchema, {
      description: 'The sessions, the last used first'
    })
  },
  { $id: 'AuthSessionsResponse' }
);

export const AuthSessionParams = Type.Object(
  {
    id: Type.String({
      description:
        'The id of the session, or `current` for the one of the request',
      maxLength: 64,
      pattern: '^[A-Za-z0-9-]+$'
    })
  },
  { $id: 'AuthSessionParams' }
);

export const authSessionsSchema = {
  ...jwtSecurity,
  summary: 'List the sessions',
  description:
    'List the sessions of the signed-in user, one for each sign-in whose refresh token is still valid',
  response: {
    200: createSchemaModel(AuthSessionsResponse),
    ...errorResponses(...authErrorCodes([AuthType.Jwt]))
  }
};

export const authEndSessionSchema = {
  ...jwtSecurity,
  summary: 'End a session',
  description:
    'End a session of the signed-in user, `current` for the one of the request: its refresh token is refused from ' +
    'then on, and its access token once it expires',
  params: AuthSessionParams,
  response: {
    204: Type.Null({ description: 'The session is ended' }),
    ...errorResponses(
      ...authErrorCodes([AuthType.Jwt]),
      ErrorCode.ResourceNotFound
    )
  }
};

export const authEndOtherSessionsSchema = {
  ...jwtSecurity,
  summary: 'End the other sessions',
  description:
    'End every session of the signed-in user but the one of the request',
  response: {
    204: Type.Null({ description: 'The other sessions are ended' }),
    ...errorResponses(...authErrorCodes([AuthType.Jwt]))
  }
};
