import { createHash, randomBytes } from 'node:crypto';
import { AuthUser, createLogger, Events, ResourceId } from '@appweaver/common';
import { inject, injectService } from '@appweaver/core';
import { resourceAuthService } from '@appweaver/data';
import { rememberDeviceConfig } from '../security-config';

const logger = createLogger('security');

/** A trusted device of a user, as its list shows it. */
export type TrustedDevice = {
  id: ResourceId;
  /** From the user agent of the sign-in that trusted it */
  label: string | null;
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date;
};

/** A device token issued to a client, and the seconds it stays valid. */
export type DeviceToken = {
  deviceToken: string;
  deviceTokenExpiresIn: number;
};

type DeviceRow = TrustedDevice & { tokenHash?: string } & Record<
    string,
    unknown
  >;

type DeviceClient = {
  create(args: object): Promise<DeviceRow>;
  findFirst(args: object): Promise<DeviceRow | null>;
  findMany(args: object): Promise<DeviceRow[]>;
  update(args: object): Promise<DeviceRow>;
  updateMany(args: object): Promise<{ count: number }>;
  deleteMany(args: object): Promise<{ count: number }>;
};

/**
 * The devices a user passed 2FA on and asked to trust (`security.account.twoFactor.rememberDevice`): a device token
 * skips the 2FA challenge of a sign-in on its device until it expires or is forgotten. Only the SHA-256 of a token is
 * stored. A logout keeps the devices of its user trusted; they are forgotten when the password is changed or reset, a
 * 2FA method is enabled or disabled, the 2FA of the user is reset, or the user is disabled.
 */
export class TrustedDeviceService {
  /** @internal */
  private readonly _service = injectService('TrustedDevice', false);
  /** @internal */
  private _watching = false;

  /**
   * Whether the devices can be trusted: `rememberDevice.enabled` and the `TrustedDevice` model of 2FA.
   *
   * @return {boolean} Whether it is enabled.
   */
  public enabled(): boolean {
    return rememberDeviceConfig.ENABLED && this._service !== undefined;
  }

  /**
   * Trusts the device of a user, forgetting their oldest devices beyond `rememberDevice.maxDevices`.
   *
   * @param {AuthUser} authUser - The user.
   * @param {string} [label] - The label of the device, i.e. its user agent.
   * @return {Promise<DeviceToken>} The device token, given to the client once.
   */
  public async trust(authUser: AuthUser, label?: string): Promise<DeviceToken> {
    const client = this.client();
    const deviceToken = randomBytes(32).toString('base64url');
    const ttl = rememberDeviceConfig.TTL;
    await client.create({
      data: {
        tokenHash: hashToken(deviceToken),
        label: label?.slice(0, 200) ?? null,
        expiresAt: new Date(Date.now() + ttl),
        ...this.owner(authUser.id)
      }
    });

    const devices = await client.findMany({
      where: this.ownerWhere(authUser.id),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true }
    });
    const forgotten = devices
      .slice(rememberDeviceConfig.MAX_DEVICES)
      .map((device) => device.id);
    if (forgotten.length > 0) {
      await client.deleteMany({ where: { id: { in: forgotten } } });
    }

    logger.debug({ id: authUser.id }, 'Device trusted');
    return { deviceToken, deviceTokenExpiresIn: Math.round(ttl / 1000) };
  }

  /**
   * Uses the device token of a sign-in: a valid token of that user skips 2FA. With `rememberDevice.rotate` the token
   * is replaced by a new one, valid until the device expires, and only one of concurrent uses of a token replaces it.
   * An unknown, expired or foreign token is ignored, without telling a guess from a stale token.
   *
   * @param {AuthUser} authUser - The user signing in.
   * @param {string} deviceToken - The device token sent by the client.
   * @param {string} [label] - The label of the device, i.e. its user agent.
   * @return {Promise<Partial<DeviceToken> | null>} `null` when the token does not skip 2FA, else the new token when
   * it is rotated (an empty object otherwise).
   */
  public async use(
    authUser: AuthUser,
    deviceToken: string,
    label?: string
  ): Promise<Partial<DeviceToken> | null> {
    if (!this.enabled() || !deviceToken) {
      return null;
    }
    const client = this.client();
    const device = await client.findFirst({
      where: {
        tokenHash: hashToken(deviceToken),
        expiresAt: { gt: new Date() },
        ...this.ownerWhere(authUser.id)
      }
    });
    if (!device) {
      return null;
    }

    if (!rememberDeviceConfig.ROTATE) {
      logger.debug({ id: authUser.id }, 'Trusted device used');
      await client.update({
        where: { id: device.id },
        data: { lastUsedAt: new Date() }
      });
      return {};
    }

    // Replaced only while it still holds the token read, so a concurrent use of the same token fails; the device keeps
    // its expiration, so rotating never extends it
    const rotated = randomBytes(32).toString('base64url');
    const { count } = await client.updateMany({
      where: { id: device.id, tokenHash: hashToken(deviceToken) },
      data: {
        tokenHash: hashToken(rotated),
        lastUsedAt: new Date(),
        ...(label ? { label: label.slice(0, 200) } : {})
      }
    });
    if (count === 0) {
      return null;
    }
    logger.debug({ id: authUser.id }, 'Trusted device used');
    return {
      deviceToken: rotated,
      deviceTokenExpiresIn: Math.max(
        0,
        Math.round((new Date(device.expiresAt).getTime() - Date.now()) / 1000)
      )
    };
  }

  /**
   * Lists the trusted devices of a user that are still valid, the last trusted first.
   *
   * @param {AuthUser} authUser - The user.
   * @return {Promise<TrustedDevice[]>} The devices.
   */
  public async list(authUser: AuthUser): Promise<TrustedDevice[]> {
    if (!this._service) {
      return [];
    }
    const devices = await this.client().findMany({
      where: { ...this.ownerWhere(authUser.id), expiresAt: { gt: new Date() } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        label: true,
        createdAt: true,
        lastUsedAt: true,
        expiresAt: true
      }
    });
    return devices.map(({ id, label, createdAt, lastUsedAt, expiresAt }) => ({
      id,
      label,
      createdAt,
      lastUsedAt,
      expiresAt
    }));
  }

  /**
   * Forgets a trusted device of a user.
   *
   * @param {AuthUser} authUser - The user.
   * @param {ResourceId} id - The id of the device.
   * @return {Promise<boolean>} Whether the user had the device.
   */
  public async forget(authUser: AuthUser, id: ResourceId): Promise<boolean> {
    if (!this._service) {
      return false;
    }
    const { count } = await this.client().deleteMany({
      where: { id: this.deviceId(id), ...this.ownerWhere(authUser.id) }
    });
    return count > 0;
  }

  /**
   * Forgets every trusted device of a user.
   *
   * @param {ResourceId} authUserId - The id of the user.
   * @return {Promise<number>} The number of devices forgotten.
   */
  public async forgetAll(authUserId: ResourceId): Promise<number> {
    if (!this._service) {
      return 0;
    }
    const { count } = await this.client().deleteMany({
      where: this.ownerWhere(authUserId)
    });
    if (count > 0) {
      logger.debug({ id: authUserId, count }, 'Trusted devices forgotten');
    }
    return count;
  }

  /**
   * Forgets the devices of the users of the auth model who are disabled, once, on the update events of the model.
   */
  public watchUsers(): void {
    const events = inject(Events, false);
    const service = resourceAuthService();
    if (this._watching || !events || !service || !this._service) {
      return;
    }
    this._watching = true;
    events.onResourceEvent<AuthUser>(
      service.modelName,
      'update',
      ({ previous, current }) => {
        if (current.enabled === false && previous?.enabled !== false) {
          void this.forgetAll(current.id).catch((e) =>
            logger.error(e, 'Trusted devices of a disabled user not forgotten')
          );
        }
      }
    );
  }

  /** @internal */
  private client(): DeviceClient {
    return this._service?.client as unknown as DeviceClient;
  }

  /** The relation field of the user, named after the auth model. @internal */
  private ownerField(): string {
    const name = resourceAuthService()!.modelName;
    return `${name.charAt(0).toLowerCase()}${name.slice(1)}Id`;
  }

  /** @internal */
  private owner(authUserId: ResourceId): Record<string, ResourceId> {
    return { [this.ownerField()]: authUserId };
  }

  /** @internal */
  private ownerWhere(authUserId: ResourceId): Record<string, ResourceId> {
    return this.owner(authUserId);
  }

  /** The id of a device as the model stores it, a number unless the ids are strings. @internal */
  private deviceId(id: ResourceId): ResourceId {
    return typeof id === 'string' && /^\d+$/.test(id) ? Number(id) : id;
  }
}

/** The SHA-256 of a device token, the only form it is stored in. */
function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
