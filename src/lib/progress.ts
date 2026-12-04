const REPORT_INTERVAL_MS = 250;
const SPEED_WINDOW_MS = 5000;
const MIN_SPEED_SAMPLE_MS = 1000;

export type TransferProgress = {
  done: number;
  total: number;
  bytesPerSecond: number | null;
  secondsLeft: number | null;
};

export function createProgressReporter(
  total: number,
  onProgress: (progress: TransferProgress) => void,
) {
  const samples: { time: number; bytes: number }[] = [];
  let lastReport = -Infinity;

  return (done: number) => {
    const now = performance.now();
    if (done < total && now - lastReport < REPORT_INTERVAL_MS) return;
    lastReport = now;

    samples.push({ time: now, bytes: done });
    while (samples.length > 2 && now - samples[1].time >= SPEED_WINDOW_MS) samples.shift();

    const oldest = samples[0];
    const elapsed = now - oldest.time;
    const bytesPerSecond = elapsed >= MIN_SPEED_SAMPLE_MS ? ((done - oldest.bytes) * 1000) / elapsed : null;
    const secondsLeft = bytesPerSecond ? (total - done) / bytesPerSecond : null;

    onProgress({ done, total, bytesPerSecond, secondsLeft });
  };
}
