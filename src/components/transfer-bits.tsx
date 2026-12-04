"use client";

import { useSyncExternalStore } from "react";
import { formatBytes } from "@/lib/files";
import type { Route } from "@/lib/peer";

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

export function FileSummary({
  title,
  files,
  totalSize,
}: {
  title: string;
  files: { path: string; size: number }[];
  totalSize: number;
}) {
  if (files.length === 1) {
    return (
      <div className="min-w-0">
        <p className="truncate font-medium">{files[0].path.split("/").pop()}</p>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{formatBytes(totalSize)}</p>
      </div>
    );
  }

  const hidden = files.length - SHOWN_FILES;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="min-w-0">
        <p className="truncate font-medium">{title}</p>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          {files.length} files · {formatBytes(totalSize)} · downloads as one zip
        </p>
      </div>
      <ul className="flex flex-col gap-1 text-sm">
        {files.slice(0, SHOWN_FILES).map((file, index) => (
          <li key={index} className="flex min-w-0 justify-between gap-4">
            <span className="truncate">{file.path}</span>
            <span className="shrink-0 text-zinc-600 tabular-nums dark:text-zinc-400">{formatBytes(file.size)}</span>
          </li>
        ))}
      </ul>
      {hidden > 0 && <p className="text-sm text-zinc-600 dark:text-zinc-400">and {hidden} more</p>}
    </div>
  );
}
