import { CHANNEL_NAME_MAX_LENGTH } from '../config';

/** An optional string column of a messaging model. */
export const text = (maxLength: number) =>
  ({ type: 'string', required: false, maxLength }) as const;

/** The name of the channel of a record, a key of `messaging.channels`. */
export const channel = {
  type: 'string',
  maxLength: CHANNEL_NAME_MAX_LENGTH
} as const;

/** A body of a message, in the text type of the database: it is cut to `messaging.storedBodyMaxLength` when stored. */
export const body = {
  type: 'string',
  required: false,
  maxLength: 16_000_000
} as const;

/** The audit fields of the messaging records, written by the module and never by a user. */
export const audit = { createdById: false } as const;
