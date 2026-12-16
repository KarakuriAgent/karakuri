export interface Stopwatch {
  pause(): void;
  resume(): void;
  close(): void;
}

/** 止められるタイマー。最初は止まっている。重ねて止めたら、同じ数だけ再開するまで進まない */
export function stopwatch(ms: number, fire: () => void): Stopwatch {
  let left = ms;
  let stops = 1;
  let started = 0;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    pause: () => {
      if (stops++ || closed) return;
      clearTimeout(timer);
      left -= Date.now() - started;
    },
    resume: () => {
      if (--stops || closed) return;
      started = Date.now();
      timer = setTimeout(fire, Math.max(0, left));
    },
    close: () => {
      closed = true;
      clearTimeout(timer);
    },
  };
}
