export function Fingerprint({ hash }: { hash: string }) {
  if (!hash) return null;

  return (
    <div className="flex flex-col gap-1">
      <p className="text-sm text-zinc-600 dark:text-zinc-400">SHA-256</p>
      <p className="font-mono text-sm break-all">{hash}</p>
    </div>
  );
}
