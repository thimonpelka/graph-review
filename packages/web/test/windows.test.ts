import { describe, expect, it } from 'vitest';
import {
  popOutUrl,
  poppedOutPane,
  SharedValue,
  type WindowBus,
  type WindowMessage,
} from '../src/lib/windows.js';

/** Windows on one in-memory channel; like BroadcastChannel, a sender does not hear itself. */
function network() {
  const windows = new Set<(message: WindowMessage) => void>();
  const queue: (() => void)[] = [];
  const bus = (): WindowBus => {
    const own = new Set<(message: WindowMessage) => void>();
    return {
      post: (message) => {
        for (const listener of windows) {
          if (!own.has(listener)) queue.push(() => listener(structuredClone(message)));
        }
      },
      subscribe: (listener) => {
        own.add(listener);
        windows.add(listener);
        return () => {
          own.delete(listener);
          windows.delete(listener);
        };
      },
    };
  };
  const flush = () => {
    while (queue.length > 0) queue.shift()?.();
  };
  return { bus, flush };
}

describe('pop-out windows', () => {
  it('reads the pane from the URL and builds pop-out URLs', () => {
    expect(poppedOutPane('?pane=graph')).toBe('graph');
    expect(poppedOutPane('?pane=detail&x=1')).toBe('detail');
    expect(poppedOutPane('?pane=other')).toBeNull();
    expect(poppedOutPane('')).toBeNull();
    expect(popOutUrl('detail', new URL('http://127.0.0.1:4000/?pane=graph#x'))).toBe(
      'http://127.0.0.1:4000/?pane=detail',
    );
  });

  it('shares values between windows, and a new window adopts the current one', () => {
    const { bus, flush } = network();
    const seenByMain: string[] = [];
    const mainBus = bus();
    const main = new SharedValue(mainBus, 'selection', 'a.ts', (v) => seenByMain.push(v));
    main.connect();
    main.set('b.ts');

    const seenByPopOut: string[] = [];
    const popOutBus = bus();
    const popOut = new SharedValue(popOutBus, 'selection', 'initial', (v) => seenByPopOut.push(v));
    popOut.connect();
    popOutBus.post({ type: 'hello' });
    flush();
    expect(popOut.get()).toBe('b.ts');
    expect(seenByPopOut).toEqual(['b.ts']);

    popOut.set('c.ts');
    flush();
    expect(main.get()).toBe('c.ts');
    expect(seenByMain).toEqual(['c.ts']);
  });

  it('keeps values of different keys apart', () => {
    const { bus, flush } = network();
    const a = new SharedValue(bus(), 'focus', 1, () => undefined);
    const b = new SharedValue(bus(), 'order', 2, () => undefined);
    a.connect();
    b.connect();
    a.set(5);
    flush();
    expect(b.get()).toBe(2);
  });
});
