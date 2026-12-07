"use client";

import { useSyncExternalStore } from "react";
import { formatBytes, formatDuration, percentOf } from "@/lib/files";
import type { Route } from "@/lib/peer";
import type { TransferProgress } from "@/lib/progress";

const SHOWN_FILES = 5;

function subscribeToOnline(callback: () => void) {
  window.addEventListener("online", callback);
  window.addEventListener("offline", callback);
  return () => {
    window.removeEventListener("online", callback);
    window.removeEventListener("offline", callback);
  };
}

export function OfflineBanner() {
  const online = useSyncExternalStore(
    subscribeToOnline,
    () => navigator.onLine,
    () => true,
  );
  if (online) return null;
  return (
    <p role="alert" className="rounded-lg bg-red-100 px-3 py-2 text-sm text-red-900 dark:bg-red-950 dark:text-red-200">
      You&apos;re offline. Beam will carry on when your connection comes back.
    </p>
  );
}

export function RouteNote({ route, unstable }: { route: Route | null; unstable: boolean }) {
  if (unstable) {
    return <p className="text-sm text-amber-700 dark:text-amber-400">Connection is unstable. Trying to recover…</p>;
  }
  if (!route) return null;
  return (
    <p className="text-sm text-zinc-600 dark:text-zinc-400">
      {route === "direct" ? "Connected directly" : "Connected through a relay"}
    </p>
  );
}

export function FileList({ files }: { files: { path: string; size: number }[] }) {
  const hidden = files.length - SHOWN_FILES;
  return (
    <ul className="flex flex-col text-sm">
      {files.slice(0, SHOWN_FILES).map((file, index) => (
        <li
          key={index}
          className="flex min-w-0 justify-between gap-4 border-b border-zinc-100 py-2.5 last:border-b-0 dark:border-zinc-900"
        >
          <span className="truncate">{file.path}</span>
          <span className="shrink-0 text-zinc-600 tabular-nums dark:text-zinc-400">{formatBytes(file.size)}</span>
        </li>
      ))}
      {hidden > 0 && <li className="py-2.5 text-zinc-600 dark:text-zinc-400">and {hidden} more</li>}
    </ul>
  );
}

export function filesMeta(count: number, totalSize: number) {
  return count === 1 ? formatBytes(totalSize) : `${count} files · ${formatBytes(totalSize)} · downloads as one zip`;
}

export function FileSummary({
  title,
  files,
  totalSize,
}: {
  title: string;
  files: { path: string; size: number }[];
  totalSize: number;
}) {
  const single = files.length === 1;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="min-w-0">
        <h2 className="truncate text-lg font-semibold">{single ? files[0].path.split("/").pop() : title}</h2>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{filesMeta(files.length, totalSize)}</p>
      </div>
      {!single && <FileList files={files} />}
    </div>
  );
}

export function ProgressPill({ label, progress }: { label: string; progress: TransferProgress }) {
  const { bytesPerSecond, secondsLeft } = progress;
  const percent = percentOf(progress.done, progress.total);
  const left = secondsLeft === null ? "" : `${formatDuration(secondsLeft)} left`;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      className="relative h-15 w-full overflow-hidden rounded-[30px] border-2 border-sky-300 bg-white text-sky-900 sm:h-16 sm:w-[640px] sm:rounded-[32px] dark:border-sky-700 dark:bg-zinc-950 dark:text-sky-100"
    >
      <div
        aria-hidden="true"
        className="absolute inset-y-0 left-0 bg-sky-200 transition-[width] duration-200 ease-linear motion-reduce:transition-none dark:bg-sky-900"
        style={{ width: `${percent}%` }}
      />
      <div className="relative flex h-full items-center gap-3 px-5 whitespace-nowrap">
        <span className="font-semibold tabular-nums">
          {label} {percent}%
        </span>
        <span className="flex-1" />
        <span className="hidden text-sm tabular-nums sm:inline">
          {bytesPerSecond === null ? "Measuring speed…" : [`${formatBytes(bytesPerSecond)}/s`, left].filter(Boolean).join(" · ")}
        </span>
        <span className="text-sm tabular-nums sm:hidden">{left}</span>
      </div>
    </div>
  );
}
