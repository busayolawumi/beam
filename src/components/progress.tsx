import { formatBytes, formatDuration, percentOf } from "@/lib/files";
import type { TransferProgress } from "@/lib/progress";

export function Progress({ label, progress }: { label: string; progress: TransferProgress }) {
  const { done, total, bytesPerSecond, secondsLeft } = progress;
  const percent = percentOf(done, total);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap justify-between gap-x-4 text-sm">
        <span>
          {label} {percent}%
        </span>
        <span className="text-zinc-600 dark:text-zinc-400">
          {formatBytes(done)} of {formatBytes(total)}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-2 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800"
      >
        <div className="h-full bg-foreground" style={{ width: `${percent}%` }} />
      </div>
      <p className="text-sm text-zinc-600 tabular-nums dark:text-zinc-400">
        {bytesPerSecond === null
          ? "Measuring speed…"
          : `${formatBytes(bytesPerSecond)}/s${secondsLeft === null ? "" : ` · ${formatDuration(secondsLeft)} left`}`}
      </p>
    </div>
  );
}
