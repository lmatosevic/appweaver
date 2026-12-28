import { EventEmitter } from 'node:events';
import { StreamFrame } from '../../stream/stream-frame';
import { WsConnection } from '../../transport/ws-connection';
import { RealtimeCloseCode } from '../../types';

const auth = { user: null, authType: null, authSource: null, expiresAt: null };

class FakeSocket extends EventEmitter {
  public readonly OPEN = 1;
  public readyState = 1;
  public bufferedAmount = 5;
  public sent: string[] = [];
  public pings = 0;
  public isPaused = false;
  public terminated = false;
  public closedWith?: [number, string];

  send(data: string) {
    this.sent.push(data);
  }
  pause() {
    this.isPaused = true;
  }
  resume() {
    this.isPaused = false;
  }
  ping() {
    this.pings++;
  }
  terminate() {
    this.terminated = true;
  }
  close(code: number, reason: string) {
    this.closedWith = [code, reason];
  }
}

describe('WsConnection', () => {
  test('sends a frame of a stream as it was encoded while open', () => {
    const socket = new FakeSocket();
    const connection = new WsConnection(auth, socket as never);
    const frame = new StreamFrame({ type: 'chunk', sid: 1, seq: 0, data: 'a' });

    connection.sendFrame(frame);
    socket.readyState = 3;
    connection.sendFrame(frame);

    expect(socket.sent).toEqual([frame.json]);
  });

  test('sends the messages as JSON while open', () => {
    const socket = new FakeSocket();
    const connection = new WsConnection(auth, socket as never);

    connection.send({ type: 'pong' });
    socket.readyState = 3;
    connection.send({ type: 'pong' });

    expect(socket.sent).toEqual(['{"type":"pong"}']);
    expect(connection.bufferedAmount()).toBe(5);
  });

  test('terminates a client answering no ping', () => {
    const socket = new FakeSocket();
    const connection = new WsConnection(auth, socket as never);

    connection.heartbeat();
    socket.emit('pong');
    connection.heartbeat();
    connection.heartbeat();

    expect(socket.pings).toBe(2);
    expect(socket.terminated).toBe(true);
  });

  test('sends no heartbeat to a closed socket', () => {
    const socket = new FakeSocket();
    const connection = new WsConnection(auth, socket as never);

    connection.close(RealtimeCloseCode.GoingAway, 'Bye');
    connection.close(RealtimeCloseCode.GoingAway, 'Again');
    connection.heartbeat();

    expect(socket.closedWith).toEqual([1001, 'Bye']);
    expect(socket.pings).toBe(0);
  });

  describe('with fake timers', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    test('destroys the socket of a client not answering its close', () => {
      const ignoring = new FakeSocket();
      const answering = new FakeSocket();
      for (const socket of [ignoring, answering]) {
        new WsConnection(auth, socket as never).close(
          RealtimeCloseCode.GoingAway,
          'Bye'
        );
      }

      answering.emit('close');
      jest.advanceTimersByTime(2000);

      expect(ignoring.terminated).toBe(true);
      expect(answering.terminated).toBe(false);
    });

    test('reads no message of a client over the limit until its buffer empties', () => {
      const socket = new FakeSocket();
      const connection = new WsConnection(auth, socket as never);

      connection.throttle(5);
      expect(socket.isPaused).toBe(false);

      socket.bufferedAmount = 6;
      connection.throttle(5);
      connection.throttle(5);
      jest.advanceTimersByTime(200);
      expect(socket.isPaused).toBe(true);

      socket.bufferedAmount = 5;
      jest.advanceTimersByTime(50);
      expect(socket.isPaused).toBe(false);
      expect(jest.getTimerCount()).toBe(0);
    });
  });
});
