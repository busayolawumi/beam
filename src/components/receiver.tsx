"use client";

import Link from "next/link";
import { type FormEvent, use, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { isLinkKey, parseLinkKey } from "@/lib/auth";
import { LARGE_FILE_BYTES, percentOf, ROOM_ID_PATTERN } from "@/lib/files";
import { type ReceiveSession, type ReceiveSnapshot, startReceiving } from "@/lib/receive";
import { Fingerprint } from "./fingerprint";
import { Progress } from "./progress";
import { FileSummary, OfflineBanner, RouteNote } from "./transfer-bits";
import { KeepOpenBanner, useTransferGuard } from "./transfer-guard";

const primaryClass =
  "self-start rounded-lg bg-foreground px-4 py-2.5 font-medium text-background hover:opacity-90";

const secondaryClass =
  "self-start rounded-lg border border-zinc-300 px-4 py-2 font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900";

const mutedClass = "text-sm text-zinc-600 dark:text-zinc-400";

const fieldClass =
  "min-w-0 flex-1 rounded-lg border border-zinc-300 bg-transparent px-3 py-2 text-base dark:border-zinc-700";

function subscribeToHash(callback: () => void) {
  window.addEventListener("hashchange", callback);
  return () => window.removeEventListener("hashchange", callback);
}

function useFragment() {
  return useSyncExternalStore(
    subscribeToHash,
    () => location.hash.slice(1),
    () => null,
  );
}

const initialSnapshot: ReceiveSnapshot = { status: { state: "connecting" }, route: null, unstable: false };

export function Receiver({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const valid = ROOM_ID_PATTERN.test(id);
  const fragment = useFragment();
  const complete = fragment === null || isLinkKey(fragment);
  const [attempt, setAttempt] = useState(0);
  const [snapshot, setSnapshot] = useState<ReceiveSnapshot>(initialSnapshot);
  const sessionRef = useRef<ReceiveSession | null>(null);

  useEffect(() => {
    const key = valid && fragment !== null ? parseLinkKey(fragment) : null;
    if (!key) return;
    const session = startReceiving(id, key, setSnapshot);
    sessionRef.current = session;
    return () => {
      session.stop();
      sessionRef.current = null;
    };
  }, [id, valid, fragment, attempt]);

  const { status } = snapshot;
  useTransferGuard(
    status.state === "receiving"
      ? `Receiving ${percentOf(status.progress.done, status.progress.total)}% · Beam`
      : null,
  );

  function retry() {
    setSnapshot(initialSnapshot);
    setAttempt((value) => value + 1);
  }

  return (
    <div className="flex flex-col gap-4">
      <OfflineBanner />
      <section className="flex flex-col gap-5 rounded-xl border border-zinc-200 p-4 sm:p-5 dark:border-zinc-800">
        {!valid ? (
          <p role="alert">This link isn&apos;t valid. Check that it was copied in full.</p>
        ) : !complete ? (
          <p role="alert">
            This link is incomplete. Check that it was copied in full, including the part after the #.
          </p>
        ) : (
          <ReceiveState
            snapshot={snapshot}
            onDownload={() => sessionRef.current?.download()}
            onPassword={(password) => sessionRef.current?.submitPassword(password)}
            onRetry={retry}
          />
        )}
      </section>
    </div>
  );
}

function ReceiveState({
  snapshot,
  onDownload,
  onPassword,
  onRetry,
}: {
  snapshot: ReceiveSnapshot;
  onDownload: () => void;
  onPassword: (password: string) => void;
  onRetry: () => void;
}) {
  const { status, route, unstable } = snapshot;

  switch (status.state) {
    case "connecting":
      return <p role="status">Connecting to the sender…</p>;
    case "sender-offline":
      return (
        <p role="status">
          The sender&apos;s connection dropped. Waiting for them to come back… This link stops working if they
          don&apos;t return within a minute.
        </p>
      );
    case "password":
      return <PasswordForm error={status.error} checking={status.checking} onSubmit={onPassword} />;
    case "ready":
      return (
        <>
          <FileSummary title={status.offer.title} files={status.offer.files} totalSize={status.offer.totalSize} />
          {!status.canStream && status.offer.totalSize > LARGE_FILE_BYTES && (
            <p className="rounded-lg bg-amber-100 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">
              This browser can&apos;t save files straight to disk, so it has to hold everything in memory. Downloads
              this big may fail. Chrome, Edge or Firefox handle them best.
            </p>
          )}
          <button type="button" onClick={onDownload} className={primaryClass}>
            Download
          </button>
          <p className={mutedClass}>
            The files come straight from the sender&apos;s device. They aren&apos;t stored anywhere.
          </p>
          <RouteNote route={route} unstable={unstable} />
        </>
      );
    case "receiving":
      return (
        <>
          <FileSummary title={status.offer.title} files={status.offer.files} totalSize={status.offer.totalSize} />
          <KeepOpenBanner />
          <Progress label="Receiving" progress={status.progress} />
          <RouteNote route={route} unstable={unstable} />
        </>
      );
    case "done":
      if (!status.verified) {
        return (
          <>
            <FileSummary title={status.offer.title} files={status.offer.files} totalSize={status.offer.totalSize} />
            <p role="alert" className="text-red-600 dark:text-red-400">
              The download arrived damaged: it doesn&apos;t match the sender&apos;s copy, so it wasn&apos;t saved.
            </p>
            <button type="button" onClick={onRetry} className={secondaryClass}>
              Try again
            </button>
          </>
        );
      }
      return (
        <>
          <FileSummary title={status.offer.title} files={status.offer.files} totalSize={status.offer.totalSize} />
          {status.url ? (
            <>
              <p role="status">Done and verified. If the download didn&apos;t start, save it here.</p>
              <a href={status.url} download={status.offer.downloadName} className={primaryClass}>
                Save {status.offer.downloadName}
              </a>
            </>
          ) : (
            <p role="status">
              Saved to your downloads as {status.offer.downloadName} and verified: it matches the sender&apos;s copy.
            </p>
          )}
          <Fingerprint hash={status.hash} />
          <SendYourOwn />
        </>
      );
    case "expired":
      return (
        <>
          <p role="status">This link has expired. Links only work while the sender keeps their Beam tab open.</p>
          <SendYourOwn />
        </>
      );
    case "sender-left":
      return (
        <>
          <p role="status">The sender closed their tab, so this link no longer works.</p>
          <SendYourOwn />
        </>
      );
    case "locked":
      return (
        <p role="alert">
          Too many wrong passwords were tried, so this link is locked. Ask the sender for a new link.
        </p>
      );
    case "error":
      return (
        <>
          <p role="alert" className="text-red-600 dark:text-red-400">
            {status.message}
          </p>
          <button type="button" onClick={onRetry} className={secondaryClass}>
            Try again
          </button>
        </>
      );
  }
}

function SendYourOwn() {
  return (
    <p className={mutedClass}>
      <Link href="/" className="underline underline-offset-4">
        Send your own files with Beam
      </Link>
    </p>
  );
}

function PasswordForm({
  error,
  checking,
  onSubmit,
}: {
  error: string | null;
  checking: boolean;
  onSubmit: (password: string) => void;
}) {
  const [password, setPassword] = useState("");
  const [shown, setShown] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (password) onSubmit(password);
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <div>
        <p className="font-medium">This share needs a password</p>
        <p className={mutedClass}>Ask the sender for it. It isn&apos;t part of the link.</p>
      </div>
      <label htmlFor="password" className="text-sm font-medium">
        Password
      </label>
      <div className="flex gap-2">
        <input
          id="password"
          type={shown ? "text" : "password"}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          aria-invalid={error !== null}
          aria-describedby={error ? "password-error" : undefined}
          className={fieldClass}
        />
        <button type="button" onClick={() => setShown(!shown)} aria-pressed={shown} className={secondaryClass}>
          {shown ? "Hide" : "Show"}
        </button>
      </div>
      {error && (
        <p id="password-error" role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
      <button type="submit" disabled={checking || !password} className={`${primaryClass} disabled:opacity-50`}>
        {checking ? "Checking…" : "Unlock"}
      </button>
    </form>
  );
}
