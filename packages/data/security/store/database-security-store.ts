import {
  Database,
  ErrorCode,
  generateToken,
  makeHash,
  SecurityStore,
  TokenValidationResult,
  AuthError
} from '@appweaver/common';
import { inject } from '@appweaver/core';
import { PrismaDatabase } from '../../database';
import { OneTimeToken } from '../../types/generated';

/** The times a failed validation is checked again against the state a concurrent one wrote. */
const MAX_VALIDATION_RETRIES = 5;

export class DatabaseSecurityStore extends SecurityStore {
  /** @internal */
  private readonly _db = inject<PrismaDatabase>(Database as any);

  public async generateOneTimeToken<T = any>(
    purpose: string,
    data: T,
    ttl: number
  ): Promise<string> {
    const token = generateToken('bytes', 64);
    // The expired tokens are deleted by the `oneTimeTokens` maintenance job
    await this._db.client().oneTimeToken.create({
      data: {
        tokenHash: makeHash(token),
        purpose,
        data: data as any,
        expiresAt: new Date(Date.now() + ttl)
      }
    });

    return token;
  }

  /**
   * Deletes the expired one-time tokens, in batches. Run by the `oneTimeTokens` maintenance job.
   *
   * @param {Date} [now=new Date()] - The time the tokens expired before.
   * @param {number} [batchSize=1000] - The most tokens deleted at once.
   * @return {Promise<number>} The number of tokens deleted.
   */
  public async deleteExpiredTokens(
    now: Date = new Date(),
    batchSize: number = 1000
  ): Promise<number> {
    const oneTimeTokens = this._db.client().oneTimeToken;
    let count = 0;
    for (;;) {
      const expired: { id: number }[] = await oneTimeTokens.findMany({
        where: { expiresAt: { lt: now } },
        select: { id: true },
        take: batchSize
      });
      if (expired.length === 0) {
        break;
      }
      const deleted = await oneTimeTokens.deleteMany({
        where: { id: { in: expired.map(({ id }) => id) } }
      });
      count += deleted.count;
      if (expired.length < batchSize) {
        break;
      }
    }
    return count;
  }

  public async useOneTimeToken<T = any>(
    token: string,
    purpose: string,
    validateContent?: (value: T) => TokenValidationResult<T>
  ): Promise<T> {
    const oneTimeTokens = this._db.client().oneTimeToken;

    // A failed validation changing the data (a wrong code counted) is written only over the state it read, its
    // expiration moved back by a millisecond as the version, so concurrent wrong codes are all counted
    for (let attempt = 0; ; attempt++) {
      const oneTimeToken = await oneTimeTokens.findUnique({
        where: { tokenHash: makeHash(token) }
      });

      if (
        oneTimeToken === null ||
        oneTimeToken.purpose !== purpose ||
        oneTimeToken.expiresAt.getTime() < Date.now()
      ) {
        throw new AuthError(
          ErrorCode.AuthInvalidToken,
          'Invalid or expired token provided'
        );
      }

      const data = oneTimeToken.data as T;
      const result = validateContent?.(data);

      // A token failing the validation is kept, so it can be used again
      if (result && !result.valid) {
        if (result.revoke) {
          await oneTimeTokens.deleteMany({ where: { id: oneTimeToken.id } });
        } else if (result.data !== undefined) {
          const { count } = await oneTimeTokens.updateMany({
            where: { id: oneTimeToken.id, expiresAt: oneTimeToken.expiresAt },
            data: {
              data: result.data as any,
              expiresAt: new Date(oneTimeToken.expiresAt.getTime() - 1)
            }
          });
          if (count === 0 && attempt < MAX_VALIDATION_RETRIES) {
            continue;
          }
        }
        throw (
          result.error ??
          new AuthError(ErrorCode.AuthInvalidToken, result.message)
        );
      }

      return this.consume(oneTimeToken.id, data);
    }
  }

  /**
   * Removes a token, only the one of concurrent uses removing it getting its data.
   *
   * @internal
   */
  private async consume<T>(id: OneTimeToken['id'], data: T): Promise<T> {
    const oneTimeTokens = this._db.client().oneTimeToken;
    const { count } = await oneTimeTokens.deleteMany({ where: { id } });
    if (count === 0) {
      throw new AuthError(
        ErrorCode.AuthInvalidToken,
        'Invalid or expired token provided'
      );
    }

    return data;
  }
}
