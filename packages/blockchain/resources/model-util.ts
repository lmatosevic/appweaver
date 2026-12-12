/** An optional string column of a blockchain model. */
export const text = (maxLength: number) =>
  ({ type: 'string', required: false, maxLength }) as const;

/** The name of the network of a record, a key of `blockchain.networks`. */
export const network = { type: 'string', maxLength: 64 } as const;

/** An address or a hash of a chain. */
export const chainId = { type: 'string', maxLength: 128 } as const;

/** An amount in base units as a decimal string, since the 256 bits of a chain exceed the integers of a database. */
export const amount = { type: 'string', maxLength: 80, default: '0' } as const;

/** The audit fields of the blockchain records, written by the module and never by a user. */
export const audit = { createdById: false } as const;
