// Coordinate BOSS reads made through the MCP control bridge. This is a local
// conservative interval, not a claimed platform limit or a verification bypass.
export function createBossReadPacer(options: {
  intervalMs?: number;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
} = {}) {
  const interval = Math.max(0, options.intervalMs ?? 20_000);
  const now = options.now || Date.now;
  const wait = options.wait || ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let lastStarted: number | null = null;
  let generation = 0;
  let pending = 0;
  let tail: Promise<void> = Promise.resolve();

  return {
    async run<T>(task: () => Promise<T>, requiresStop: (result: T) => boolean): Promise<T> {
      // Keep the queue bounded so requests cannot outlive the MCP timeout.
      if (pending >= 2) throw new Error('BOSS 只读请求队列已满，请等待当前读取完成');
      pending++;
      const myGeneration = generation;
      const previous = tail;
      let release = () => {};
      tail = new Promise<void>((resolve) => { release = resolve; });
      await previous;
      try {
        if (myGeneration !== generation) throw new Error('上一次 BOSS 读取遇到平台异常，已取消排队请求，请先检查平台提示');
        const remaining = lastStarted === null ? 0 : Math.max(0, interval - (now() - lastStarted));
        if (remaining) await wait(remaining);
        if (myGeneration !== generation) throw new Error('上一次 BOSS 读取遇到平台异常，已取消排队请求，请先检查平台提示');
        lastStarted = now();
        const result = await task();
        if (requiresStop(result)) generation++;
        return result;
      } finally {
        pending--;
        release();
      }
    },
  };
}
