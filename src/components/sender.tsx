"use client";

import QRCode from "qrcode";
import {
  type ChangeEvent,
  type DragEvent,
  type InputHTMLAttributes,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { percentOf, randomId } from "@/lib/files";
import { fromDataTransfer, fromFileList, type PickedFile, titleFor, TooManyFilesError } from "@/lib/pick";
import { MAX_FILES } from "@/lib/protocol";
import { type ReceiverView, type SendSnapshot, type SendSource, startSending } from "@/lib/send";
import { Fingerprint } from "./fingerprint";
import { Progress } from "./progress";
import { FileSummary, OfflineBanner, RouteNote } from "./transfer-bits";
import { KeepOpenBanner, useTransferGuard } from "./transfer-guard";

const noSubscription = () => () => {};

function useCanShare() {
  return useSyncExternalStore(
    noSubscription,
    () => typeof navigator.share === "function",
    () => false,
  );
}

const folderInputProps = { webkitdirectory: "" } as InputHTMLAttributes<HTMLInputElement>;

const buttonClass =
  "rounded-lg border border-zinc-300 px-4 py-2 font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900";

const focusFromInput = "peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2";

const emptySnapshot: SendSnapshot = { link: "connecting", error: null, receivers: [], hash: null };

export function Sender() {
  const [source, setSource] = useState<SendSource | null>(null);
  const [link, setLink] = useState("");
  const [qr, setQr] = useState<{ link: string; svg: string } | null>(null);
  const [snapshot, setSnapshot] = useState<SendSnapshot>(emptySnapshot);
  const [notice, setNotice] = useState("");
  const [copied, setCopied] = useState(false);
  const [dragging, setDragging] = useState(false);
  const stopRef = useRef<(() => void) | null>(null);
  const canShare = useCanShare();

  useEffect(() => () => stopRef.current?.(), []);

  useEffect(() => {
    const ignoreDrop = (event: globalThis.DragEvent) => event.preventDefault();
    window.addEventListener("dragover", ignoreDrop);
    window.addEventListener("drop", ignoreDrop);
    return () => {
      window.removeEventListener("dragover", ignoreDrop);
      window.removeEventListener("drop", ignoreDrop);
    };
  }, []);

  const sending = snapshot.receivers.flatMap((receiver) =>
    receiver.status.state === "sending" ? [receiver.status.progress] : [],
  );
  useTransferGuard(
    sending.length > 0
      ? `Sending ${percentOf(
          sending.reduce((sum, progress) => sum + progress.done, 0),
          sending.reduce((sum, progress) => sum + progress.total, 0),
        )}% · Beam`
      : null,
  );

  function start(picked: PickedFile[]) {
    if (picked.length === 0) {
      setNotice("There was nothing to send in that folder.");
      return;
    }
    stopRef.current?.();
    const roomId = randomId();
    const newLink = `${location.origin}/r/${roomId}`;
    const newSource = { title: titleFor(picked), files: picked };
    setSource(newSource);
    setLink(newLink);
    setNotice("");
    setCopied(false);
    setSnapshot(emptySnapshot);
    stopRef.current = startSending(newSource, roomId, setSnapshot);
    QRCode.toString(newLink, {
      type: "svg",
      margin: 0,
      errorCorrectionLevel: "M",
      color: { dark: "#18181b", light: "#ffffff" },
    }).then((svg) => setQr({ link: newLink, svg }));
  }

  function startFrom(collect: () => PickedFile[] | Promise<PickedFile[]>) {
    Promise.resolve()
      .then(collect)
      .then(start)
      .catch((error) =>
        setNotice(
          error instanceof TooManyFilesError
            ? `That's more than ${MAX_FILES.toLocaleString()} files. Zip them first, or send fewer at a time.`
            : "Couldn't read those files. Try choosing them again.",
        ),
      );
  }

  function choose(event: ChangeEvent<HTMLInputElement>) {
    const list = event.target.files;
    if (list && list.length > 0) {
      const files = Array.from(list);
      startFrom(() => fromFileList(files));
    }
    event.target.value = "";
  }

  function drop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setDragging(false);
    const collecting = fromDataTransfer(event.dataTransfer);
    startFrom(() => collecting);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  async function share() {
    try {
      await navigator.share({ title: "Beam", url: link });
    } catch {}
  }

  const totalSize = source?.files.reduce((sum, { file }) => sum + file.size, 0) ?? 0;

  return (
    <div className="flex flex-col gap-6">
      <OfflineBanner />

      {source ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span>
            <input id="files" type="file" multiple className="peer sr-only" onChange={choose} />
            <label htmlFor="files" className={`inline-block ${buttonClass} ${focusFromInput}`}>
              Send different files
            </label>
          </span>
          <span className="pointer-coarse:hidden">
            <input id="folder" type="file" className="peer sr-only" onChange={choose} {...folderInputProps} />
            <label htmlFor="folder" className={`inline-block underline underline-offset-4 ${focusFromInput}`}>
              or a folder
            </label>
          </span>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <input id="files" type="file" multiple className="peer sr-only" onChange={choose} />
          <label
            htmlFor="files"
            onDragEnter={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragOver={(event) => event.preventDefault()}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
            }}
            onDrop={drop}
            className={`flex min-h-48 flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed p-6 text-center ${focusFromInput} ${
              dragging
                ? "border-foreground bg-zinc-100 dark:bg-zinc-900"
                : "border-zinc-300 hover:border-zinc-400 dark:border-zinc-700 dark:hover:border-zinc-600"
            }`}
          >
            <span className="font-medium pointer-coarse:hidden">Drop files or a folder here</span>
            <span className="text-zinc-600 pointer-coarse:hidden dark:text-zinc-400">or click to choose files</span>
            <span className="hidden font-medium pointer-coarse:inline">Tap to choose files</span>
          </label>
          <span className="self-center pointer-coarse:hidden">
            <input id="folder" type="file" className="peer sr-only" onChange={choose} {...folderInputProps} />
            <label htmlFor="folder" className={`inline-block text-sm underline underline-offset-4 ${focusFromInput}`}>
              Choose a folder instead
            </label>
          </span>
        </div>
      )}

      {notice && (
        <p role="status" className="text-sm text-zinc-600 dark:text-zinc-400">
          {notice}
        </p>
      )}

      {source && (
        <section className="flex flex-col gap-5 rounded-xl border border-zinc-200 p-4 sm:p-5 dark:border-zinc-800">
          <FileSummary
            title={source.title}
            files={source.files.map(({ file, path }) => ({ path, size: file.size }))}
            totalSize={totalSize}
          />

          <div className="flex flex-col gap-2">
            <input
              readOnly
              value={link}
              aria-label="Share link"
              onFocus={(event) => event.target.select()}
              className="min-w-0 rounded-lg border border-zinc-300 bg-transparent px-3 py-2 font-mono text-base dark:border-zinc-700"
            />
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={copy} className={buttonClass}>
                {copied ? "Copied" : "Copy link"}
              </button>
              {canShare && (
                <button type="button" onClick={share} className={buttonClass}>
                  Share
                </button>
              )}
            </div>
          </div>

          {qr?.link === link && (
            <div className="flex flex-col items-start gap-2">
              <div
                role="img"
                aria-label="QR code for the share link"
                className="size-44 rounded-lg bg-white p-3 [&>svg]:size-full"
                dangerouslySetInnerHTML={{ __html: qr.svg }}
              />
              <p className="text-sm text-zinc-600 dark:text-zinc-400">Scan to open on a phone.</p>
            </div>
          )}

          <LinkState snapshot={snapshot} />
          {sending.length > 0 && <KeepOpenBanner />}

          {snapshot.link !== "error" && snapshot.receivers.length === 0 && (
            <p role="status">Waiting for someone to open the link. Keep this tab open.</p>
          )}
          {snapshot.receivers.length > 0 && (
            <ul className="flex flex-col gap-4">
              {snapshot.receivers.map((receiver) => (
                <ReceiverRow key={receiver.id} receiver={receiver} />
              ))}
            </ul>
          )}

          {snapshot.hash && <Fingerprint hash={snapshot.hash} />}
        </section>
      )}
    </div>
  );
}

function LinkState({ snapshot }: { snapshot: SendSnapshot }) {
  if (snapshot.link === "reconnecting") {
    return (
      <p role="status" className="text-sm text-amber-700 dark:text-amber-400">
        Reconnecting to Beam… New people can&apos;t join until it&apos;s back. Transfers already running carry on.
      </p>
    );
  }
  if (snapshot.link === "error") {
    return (
      <p role="alert" className="text-red-600 dark:text-red-400">
        {snapshot.error}
      </p>
    );
  }
  return null;
}

function ReceiverRow({ receiver }: { receiver: ReceiverView }) {
  const { status } = receiver;
  return (
    <li className="flex flex-col gap-2 border-t border-zinc-200 pt-4 first:border-t-0 first:pt-0 dark:border-zinc-800">
      <p className="font-medium">{receiver.number === null ? "New receiver" : `Receiver ${receiver.number}`}</p>
      {status.state === "connecting" && <p role="status">Opened the link. Connecting…</p>}
      {status.state === "ready" && <p role="status">Connected. Waiting for them to press Download.</p>}
      {status.state === "sending" && <Progress label="Sending" progress={status.progress} />}
      {status.state === "delivered" &&
        (status.verified ? (
          <p role="status">Delivered and verified: their copy matches yours.</p>
        ) : (
          <p role="alert" className="text-red-600 dark:text-red-400">
            Their copy arrived damaged, so it was thrown away. They can reload the link to try again.
          </p>
        ))}
      {status.state === "failed" && (
        <p role="alert" className="text-red-600 dark:text-red-400">
          {status.message}
        </p>
      )}
      {(status.state === "ready" || status.state === "sending") && (
        <RouteNote route={receiver.route} unstable={receiver.unstable} />
      )}
    </li>
  );
}
