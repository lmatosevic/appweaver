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

    // A token failing the validation is kept, so it can be used again
    if (validateContent) {
      const result = validateContent(data);
      if (!result.valid) {
        if (result.revoke) {
          await oneTimeTokens.deleteMany({ where: { id: oneTimeToken.id } });
        } else if (result.data !== undefined) {
          await oneTimeTokens.updateMany({
            where: { id: oneTimeToken.id },
            data: { data: result.data as any }
          });
        }
        throw (
          result.error ??
          new AuthError(ErrorCode.AuthInvalidToken, result.message)
        );
      }
    }

    // Only the one of concurrent uses that removes the token gets its data
    const { count } = await oneTimeTokens.deleteMany({
      where: { id: oneTimeToken.id }
    });
    if (count === 0) {
      throw new AuthError(
        ErrorCode.AuthInvalidToken,
        'Invalid or expired token provided'
      );
    }

    return data;
  }
}
