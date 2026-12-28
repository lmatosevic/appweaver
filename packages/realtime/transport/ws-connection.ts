import type { WebSocket } from 'ws';
import { StreamFrameLike } from '../stream/types';
import { RealtimeCloseCode, RealtimeServerMessage } from '../types';
import { ConnectionAuth, RealtimeConnection } from '../gateway/connection';

/** The time a client has to answer the closing of its connection before its socket is destroyed. */
const CLOSE_TIMEOUT = 2_000;

/** How often the buffer of a client that is not read is checked. */
const DRAIN_INTERVAL = 50;

/** A connection of the WebSocket transport, sending every message as a JSON text frame. */
export class WsConnection extends RealtimeConnection {
  public readonly transport = 'websocket' as const;

  /** @internal */
  private _alive: boolean = true;

  constructor(
    auth: ConnectionAuth,
    private readonly _socket: WebSocket
  ) {
    super(auth);
    _socket.on('pong', () => {
      this._alive = true;
    });
  }

  public send(message: RealtimeServerMessage): void {
    if (!this.closed && this._socket.readyState === this._socket.OPEN) {
      this._socket.send(JSON.stringify(message));
    }
  }

  public sendFrame(frame: StreamFrameLike): void {
    if (!this.closed && this._socket.readyState === this._socket.OPEN) {
      this._socket.send(frame.json);
    }
  }

  public heartbeat(): void {
    if (this.closed || this._socket.readyState !== this._socket.OPEN) {
      return;
    }
    // A client that answered no ping since the last heartbeat is gone
    if (!this._alive) {
      this._socket.terminate();
      return;
    }
    this._alive = false;
    this._socket.ping();
  }

  public bufferedAmount(): number {
    return this._socket.bufferedAmount;
  }

  /**
   * Stops reading the messages of a client that does not read its own, whose answers would fill the memory, until its
   * buffer is back under the limit. A client that never reads answers no ping either, so the heartbeat closes it.
   *
   * @param {number} limit - The bytes the client may have waiting to be sent.
   */
  public throttle(limit: number): void {
    if (
      this.closed ||
      this._socket.isPaused ||
      this.bufferedAmount() <= limit
    ) {
      return;
    }
    this._socket.pause();
    const timer = setInterval(() => {
      const done = this.closed || this._socket.readyState !== this._socket.OPEN;
      if (done || this.bufferedAmount() <= limit) {
        clearInterval(timer);
        this._socket.resume();
      }
    }, DRAIN_INTERVAL);
    timer.unref();
  }

  public close(code: RealtimeCloseCode, reason: string): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this._socket.close(code, reason);
    const timer = setTimeout(() => this._socket.terminate(), CLOSE_TIMEOUT);
    timer.unref();
    this._socket.once('close', () => clearTimeout(timer));
  }
}
