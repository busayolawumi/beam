"use client";

import Link from "next/link";
import { type FormEvent, type ReactNode, use, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { isLinkKey, parseLinkKey } from "@/lib/auth";
import { LARGE_FILE_BYTES, percentOf, ROOM_ID_PATTERN } from "@/lib/files";
import { type ReceiveSession, type ReceiveSnapshot, startReceiving } from "@/lib/receive";
import { Fingerprint } from "./fingerprint";
import { FileList, filesMeta, OfflineBanner, ProgressPill, RouteNote } from "./transfer-bits";
import { useTransferGuard } from "./transfer-guard";

const primaryClass =
  "self-start rounded-lg bg-foreground px-4 py-2.5 font-medium text-background hover:opacity-90";

const secondaryClass =
  "self-start rounded-lg border border-zinc-300 px-4 py-2 font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900";

const mutedClass = "text-sm text-zinc-600 dark:text-zinc-400";

const pillClass =
  "flex h-15 w-full items-center justify-center gap-2.5 rounded-[30px] bg-foreground px-6 text-[17px] font-medium text-background hover:opacity-90 sm:h-16 sm:w-[280px] sm:rounded-[32px]";

const SENDING_CHIP = "Someone is sending you files";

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
    <div className="flex flex-col items-center gap-12 sm:gap-14">
      <OfflineBanner />
      {!valid ? (
        <Hero title="Link not valid">
          <p role="alert" className={mutedClass}>
            This link isn&apos;t valid. Check that it was copied in full.
          </p>
        </Hero>
      ) : !complete ? (
        <Hero title="Link incomplete">
          <p role="alert" className={mutedClass}>
            This link is incomplete. Check that it was copied in full, including the part after the #.
          </p>
        </Hero>
      ) : (
        <ReceiveState
          snapshot={snapshot}
          onDownload={() => sessionRef.current?.download()}
          onPassword={(password) => sessionRef.current?.submitPassword(password)}
          onRetry={retry}
        />
      )}
    </div>
  );
}

function Hero({
  chip,
  title,
  meta,
  live,
  children,
}: {
  chip?: string;
  title: string;
  meta?: string;
  live?: boolean;
  children?: ReactNode;
}) {
  return (
    <section className="flex w-full flex-col items-center gap-7 text-center">
      <div role={live ? "status" : undefined} className="flex max-w-full flex-col items-center gap-3">
        {chip && (
          <span className="rounded-full bg-sky-100 px-3 py-1 text-sm font-medium text-sky-700 dark:bg-sky-950 dark:text-sky-300">
            {chip}
          </span>
        )}
        <h1 className="max-w-full text-3xl font-semibold tracking-tight text-balance break-words sm:text-5xl sm:leading-[1.08]">
          {title}
        </h1>
        {meta && <p className="text-zinc-600 sm:text-[17px] dark:text-zinc-400">{meta}</p>}
      </div>
      {children}
    </section>
  );
}

function Notes({ children }: { children: ReactNode }) {
  return <div className="flex max-w-[560px] flex-col items-center gap-1.5 text-sm text-zinc-600 dark:text-zinc-400">{children}</div>;
}

function Card({ children }: { children: ReactNode }) {
  return (
    <section className="flex w-full max-w-[640px] flex-col gap-5 rounded-2xl border border-zinc-200 bg-white px-5 py-4 sm:px-6 dark:border-zinc-800 dark:bg-zinc-950">
      {children}
    </section>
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
      return <Hero title="Connecting to the sender…" live />;
    case "sender-offline":
      return (
        <Hero title="Waiting for the sender" live>
          <p className={mutedClass}>
            The sender&apos;s connection dropped. This link stops working if they don&apos;t come back within a minute.
          </p>
        </Hero>
      );
    case "password":
      return (
        <Hero chip={SENDING_CHIP} title="This share needs a password">
          <p className={`-mt-4 ${mutedClass}`}>Ask the sender for it. It isn&apos;t part of the link.</p>
          <PasswordForm error={status.error} checking={status.checking} onSubmit={onPassword} />
        </Hero>
      );
    case "ready": {
      const { offer } = status;
      return (
        <>
          <Hero chip={SENDING_CHIP} title={offer.title} meta={filesMeta(offer.files.length, offer.totalSize)}>
            {!status.canStream && offer.totalSize > LARGE_FILE_BYTES && (
              <p className="max-w-[560px] rounded-xl bg-amber-100 px-4 py-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">
                This browser can&apos;t save files straight to disk, so it has to hold everything in memory. Downloads
                this big may fail. Chrome, Edge or Firefox handle them best.
              </p>
            )}
            <button type="button" onClick={onDownload} className={pillClass}>
              <svg
                viewBox="0 0 24 24"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="size-5"
              >
                <path d="M12 4v11M7 10.5 12 15.5 17 10.5M5 20h14" />
              </svg>
              Download
            </button>
            <Notes>
              <p>The files come straight from the sender&apos;s device. They aren&apos;t stored anywhere.</p>
              <RouteNote route={route} unstable={unstable} />
            </Notes>
          </Hero>
          {offer.files.length > 1 && (
            <Card>
              <FileList files={offer.files} />
            </Card>
          )}
        </>
      );
    }
    case "receiving": {
      const { offer } = status;
      return (
        <>
          <Hero chip={SENDING_CHIP} title={offer.title} meta={filesMeta(offer.files.length, offer.totalSize)}>
            <ProgressPill label="Receiving" progress={status.progress} />
            <Notes>
              <p role="status">Keep this tab open until it finishes. Closing it cancels the download.</p>
              <RouteNote route={route} unstable={unstable} />
            </Notes>
          </Hero>
          {offer.files.length > 1 && (
            <Card>
              <FileList files={offer.files} />
            </Card>
          )}
        </>
      );
    }
    case "done": {
      const { offer } = status;
      const meta = filesMeta(offer.files.length, offer.totalSize);
      if (!status.verified) {
        return (
          <Hero title={offer.title} meta={meta}>
            <p role="alert" className="text-red-600 dark:text-red-400">
              The download arrived damaged: it doesn&apos;t match the sender&apos;s copy, so it wasn&apos;t saved.
            </p>
            <button type="button" onClick={onRetry} className={secondaryClass}>
              Try again
            </button>
          </Hero>
        );
      }
      return (
        <>
          <Hero title={offer.title} meta={meta}>
            {status.url ? (
              <>
                <p role="status">Done and verified. If the download didn&apos;t start, save it here.</p>
                <a href={status.url} download={offer.downloadName} className={pillClass}>
                  Save {offer.downloadName}
                </a>
              </>
            ) : (
              <>
                <div className="flex h-15 w-full items-center justify-center gap-2.5 rounded-[30px] bg-sky-700 px-6 text-[17px] font-medium text-white sm:h-16 sm:w-[300px] sm:rounded-[32px]">
                  <svg
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2.2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="size-5.5"
                  >
                    <path d="M5 12.5 10 17.5 19 7" />
                  </svg>
                  Saved and verified
                </div>
                <p role="status" className={`max-w-[560px] ${mutedClass}`}>
                  Saved to your downloads as {offer.downloadName} and verified: it matches the sender&apos;s copy.
                </p>
              </>
            )}
          </Hero>
          <Card>
            <Fingerprint hash={status.hash} />
            {offer.files.length > 1 && <FileList files={offer.files} />}
          </Card>
          <SendYourOwn />
        </>
      );
    }
    case "expired":
      return (
        <Hero title="Link expired">
          <p role="status" className={mutedClass}>
            This link has expired. Links only work while the sender keeps their Beam tab open.
          </p>
          <SendYourOwn />
        </Hero>
      );
    case "sender-left":
      return (
        <Hero title="The sender has left">
          <p role="status" className={mutedClass}>
            The sender closed their tab, so this link no longer works.
          </p>
          <SendYourOwn />
        </Hero>
      );
    case "removed":
      return (
        <Hero title="You were removed">
          <p role="status" className={mutedClass}>
            The sender removed you from this link, so the download stopped. If that seems like a mistake, ask them
            about it.
          </p>
          <SendYourOwn />
        </Hero>
      );
    case "locked":
      return (
        <Hero title="Link locked">
          <p role="alert" className={mutedClass}>
            Too many wrong passwords were tried, so this link is locked. Ask the sender for a new link.
          </p>
        </Hero>
      );
    case "error":
      return (
        <Hero title="Something went wrong">
          <p role="alert" className="text-red-600 dark:text-red-400">
            {status.message}
          </p>
          <button type="button" onClick={onRetry} className={secondaryClass}>
            Try again
          </button>
        </Hero>
      );
  }
}

function SendYourOwn() {
  return (
    <Link
      href="/"
      className="rounded-full border border-zinc-300 px-5 py-2.5 font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900"
    >
      Send your own files with Beam
    </Link>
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
    <form onSubmit={submit} className="flex w-full max-w-sm flex-col gap-3 text-left">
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
