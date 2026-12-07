"use client";

import QRCode from "qrcode";
import {
  type ChangeEvent,
  type FormEvent,
  type InputHTMLAttributes,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { MAX_PASSWORD_ATTEMPTS, newLinkKey } from "@/lib/auth";
import { deviceLabel } from "@/lib/device";
import { routeOverride } from "@/lib/peer";
import { formatBytes, formatDuration, percentOf, randomId } from "@/lib/files";
import { fromDataTransfer, fromFileList, type PickedFile, titleFor, TooManyFilesError } from "@/lib/pick";
import type { TransferProgress } from "@/lib/progress";
import { MAX_FILES } from "@/lib/protocol";
import { createHumanCheck, type HumanCheck, preloadHumanCheck } from "@/lib/turnstile";
import {
  type ReceiverView,
  type SendSession,
  type SendSnapshot,
  type SendSource,
  startSending,
} from "@/lib/send";
import { DropButton, type DropStage } from "./drop-button";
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

const mutedClass = "text-sm text-zinc-600 dark:text-zinc-400";

const emptySnapshot: SendSnapshot = {
  link: "connecting",
  error: null,
  receivers: [],
  hash: null,
  password: false,
  wrongPasswords: 0,
  locked: false,
};

const PENDING_STATES = new Set(["connecting", "checking", "ready"]);

function hasFiles(event: globalThis.DragEvent) {
  return event.dataTransfer?.types.includes("Files") ?? false;
}

function sendingStage(sending: TransferProgress[]): DropStage {
  const done = sending.reduce((sum, progress) => sum + progress.done, 0);
  const total = sending.reduce((sum, progress) => sum + progress.total, 0);
  const speeds = sending.flatMap((progress) => (progress.bytesPerSecond === null ? [] : [progress.bytesPerSecond]));
  const lefts = sending.flatMap((progress) => (progress.secondsLeft === null ? [] : [progress.secondsLeft]));
  const left = lefts.length > 0 ? `${formatDuration(Math.max(...lefts))} left` : "";
  const speed = speeds.length > 0 ? `${formatBytes(speeds.reduce((sum, value) => sum + value, 0))}/s` : "";
  return {
    kind: "sending",
    percent: percentOf(done, total),
    wide: speed ? [speed, left].filter(Boolean).join(" · ") : "Measuring speed…",
    narrow: left,
  };
}

const HEADINGS: Record<DropStage["kind"], string> = {
  idle: "Files, beamed.",
  picked: "Making your link",
  link: "Your link is ready",
  sending: "Sending your files",
  done: "Your files arrived",
  error: "Make a new link",
};

export function Sender({ intro }: { intro: ReactNode }) {
  const [source, setSource] = useState<SendSource | null>(null);
  const [link, setLink] = useState("");
  const [qr, setQr] = useState<{ link: string; svg: string } | null>(null);
  const [snapshot, setSnapshot] = useState<SendSnapshot>(emptySnapshot);
  const [notice, setNotice] = useState("");
  const [copied, setCopied] = useState<boolean | null>(false);
  const [recopied, setRecopied] = useState<boolean | null>(false);
  const [qrOpen, setQrOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [needsTick, setNeedsTick] = useState(false);
  const linkRef = useRef<HTMLInputElement>(null);
  const sessionRef = useRef<SendSession | null>(null);
  const checkRef = useRef<HTMLDivElement>(null);
  const humanRef = useRef<HumanCheck | null>(null);
  const canShare = useCanShare();

  useEffect(() => () => sessionRef.current?.stop(), []);

  useEffect(() => {
    preloadHumanCheck();
    return () => {
      humanRef.current?.remove();
      humanRef.current = null;
    };
  }, []);

  const onDragChange = useEffectEvent((over: boolean) => {
    setDragging(over && source === null);
  });

  const onDropFiles = useEffectEvent((dataTransfer: DataTransfer) => {
    if (source !== null) return;
    const collecting = fromDataTransfer(dataTransfer);
    startFrom(() => collecting);
  });

  useEffect(() => {
    let depth = 0;
    const enter = (event: globalThis.DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth++;
      onDragChange(true);
    };
    const leave = (event: globalThis.DragEvent) => {
      if (!hasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) onDragChange(false);
    };
    const over = (event: globalThis.DragEvent) => event.preventDefault();
    const drop = (event: globalThis.DragEvent) => {
      event.preventDefault();
      depth = 0;
      onDragChange(false);
      if (event.dataTransfer && hasFiles(event)) onDropFiles(event.dataTransfer);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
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
    sessionRef.current?.stop();
    const roomId = randomId();
    const linkKey = newLinkKey();
    const override = routeOverride();
    const newLink = `${location.origin}/r/${roomId}${override ? `?${override}` : ""}#${linkKey.text}`;
    const newSource = { title: titleFor(picked), files: picked };
    setSource(newSource);
    setLink(newLink);
    setNotice("");
    setCopied(false);
    setRecopied(false);
    setQrOpen(false);
    setDragging(false);
    setSnapshot(emptySnapshot);
    if (!humanRef.current && checkRef.current) humanRef.current = createHumanCheck(checkRef.current, setNeedsTick);
    const check = humanRef.current?.take() ?? Promise.reject(new Error("Check not ready"));
    sessionRef.current = startSending(newSource, roomId, linkKey.key, check, setSnapshot);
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

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(null);
      linkRef.current?.focus();
    }
  }

  async function copyAgain() {
    try {
      await navigator.clipboard.writeText(link);
      setRecopied(true);
    } catch {
      setRecopied(null);
    }
  }

  async function share() {
    try {
      await navigator.share({ title: "Beam", url: link });
      setCopied(true);
    } catch {}
  }

  const totalSize = source?.files.reduce((sum, { file }) => sum + file.size, 0) ?? 0;
  const pending = snapshot.receivers.some((receiver) => PENDING_STATES.has(receiver.status.state));
  const sendingTo = snapshot.receivers.filter((receiver) => receiver.status.state === "sending");
  const linkDead = snapshot.link === "error" || snapshot.locked;
  const linkReady = !linkDead && snapshot.link !== "connecting";

  let stage: DropStage;
  let caption: ReactNode = null;
  if (!source) {
    stage = { kind: "idle", dragging };
    caption = dragging ? null : (
      <p className={`${mutedClass} pointer-coarse:hidden`}>
        or drop files or a folder anywhere on the page.{" "}
        <span>
          <input id="folder" type="file" className="peer sr-only" onChange={choose} {...folderInputProps} />
          <label htmlFor="folder" className={`inline-block py-1 underline underline-offset-4 ${focusFromInput}`}>
            Choose a folder instead
          </label>
        </span>
      </p>
    );
  } else if (linkDead) {
    const limited = !snapshot.locked && snapshot.error === "rate-limited";
    const unchecked = !snapshot.locked && snapshot.error === "check-failed";
    stage = {
      kind: "error",
      message: snapshot.locked
        ? "Link locked"
        : limited
          ? "Too many new links"
          : unchecked
            ? "Check failed"
            : "Link stopped working",
      action: limited || unchecked ? "Try again" : "New link",
    };
    caption = (
      <p className={mutedClass}>
        {snapshot.locked
          ? `Someone entered a wrong password ${MAX_PASSWORD_ATTEMPTS} times, so it's locked. Make a new link to carry on.`
          : limited
            ? "Too many links were made from your network. Wait a minute, then try again."
            : unchecked
              ? "Beam checks that a person, not a bot, is making each link. Try again. If it keeps failing, turn off any content blocker for this page."
              : "Make a new link to carry on."}
      </p>
    );
  } else if (sending.length > 0) {
    stage = sendingStage(sending);
    caption = (
      <p className={mutedClass}>
        {sendingTo.length === 1 && sendingTo[0].number !== null
          ? `Sending to Receiver ${sendingTo[0].number}`
          : `Sending to ${sendingTo.length} people`}
      </p>
    );
  } else if (snapshot.hash && !pending) {
    stage = { kind: "done" };
    caption = (
      <p className={mutedClass}>
        Their copy matches yours. The link still works for others while this tab stays open.{" "}
        <button type="button" onClick={copyAgain} className="underline underline-offset-4">
          {recopied ? "Copied" : recopied === null ? "Couldn't copy" : "Copy it again"}
        </button>
      </p>
    );
  } else if (snapshot.link === "connecting" && snapshot.receivers.length === 0) {
    stage = { kind: "picked", needsTick };
    if (needsTick) {
      caption = <p className={mutedClass}>A quick check that you&apos;re a person. Your link appears once it&apos;s done.</p>;
    }
  } else {
    const waiting = copied === true || snapshot.receivers.length > 0;
    stage = {
      kind: "link",
      link,
      copied,
      waiting,
      summary: `${source.files.length} ${source.files.length === 1 ? "file" : "files"} · ${formatBytes(totalSize)}`,
    };
    caption =
      copied === null ? (
        <p role="alert" className="text-sm text-amber-700 dark:text-amber-400">
          Couldn&apos;t copy. The link is selected, so copy it yourself.
        </p>
      ) : (
        <p className={mutedClass}>
          {waiting
            ? "Waiting for someone to open it. Keep this tab open."
            : "Send them this link. It works while this tab stays open."}
        </p>
      );
  }

  const heading =
    stage.kind === "error" && !snapshot.locked && snapshot.error === "rate-limited"
      ? "Try again in a minute"
      : stage.kind === "error" && !snapshot.locked && snapshot.error === "check-failed"
        ? "Couldn't make your link"
        : stage.kind === "picked" && stage.needsTick
          ? "One quick check"
          : HEADINGS[stage.kind];
  const qrSvg = linkReady && qr?.link === link ? qr.svg : null;

  return (
    <div className="flex flex-col items-center gap-12 sm:gap-16">
      <OfflineBanner />

      <section className="flex w-full flex-col items-center gap-7 text-center">
        <div className="flex flex-col items-center gap-4">
          <h1
            key={heading}
            className={`font-semibold tracking-tight text-balance ${
              source
                ? "text-3xl motion-safe:animate-beam-in sm:text-[44px] sm:leading-tight"
                : "text-5xl leading-[1.05] sm:text-[64px]"
            }`}
          >
            {heading}
          </h1>
          {!source && (
            <p className="max-w-[540px] text-lg leading-relaxed text-zinc-600 sm:text-[19px] dark:text-zinc-400">
              Send files of any size straight from your browser to theirs. Nothing is uploaded, and nothing is stored.
            </p>
          )}
        </div>
        <div className="flex w-full flex-col items-center gap-3">
          <DropButton
            stage={stage}
            onChoose={choose}
            onCopy={copy}
            onRetry={() => source && start(source.files)}
            linkRef={linkRef}
          />
          {caption}
          {notice && (
            <p role="status" className={mutedClass}>
              {notice}
            </p>
          )}
          <div ref={checkRef} className={stage.kind === "picked" ? "empty:hidden" : "hidden"} />
        </div>
      </section>

      {!source && intro}

      {source && (
        <section
          className={`grid w-full max-w-[880px] gap-8 rounded-2xl border border-zinc-200 bg-white p-5 sm:p-7 dark:border-zinc-800 dark:bg-zinc-950 ${
            qrSvg ? "md:grid-cols-[minmax(0,1fr)_auto]" : ""
          }`}
        >
          <div className="flex min-w-0 flex-col gap-6">
            <FileSummary
              title={source.title}
              files={source.files.map(({ file, path }) => ({ path, size: file.size }))}
              totalSize={totalSize}
            />

            {linkReady && (
              <div className={`${canShare ? "flex" : "hidden pointer-coarse:flex"} flex-wrap gap-2`}>
                {canShare && (
                  <button type="button" onClick={share} className={buttonClass}>
                    Share
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setQrOpen(!qrOpen)}
                  aria-expanded={qrOpen}
                  className={`hidden pointer-coarse:inline-block ${buttonClass}`}
                >
                  {qrOpen ? "Hide QR code" : "Show QR code"}
                </button>
              </div>
            )}

            {linkReady && (
              <PasswordSetting
                key={link}
                snapshot={snapshot}
                onChange={(password) => sessionRef.current?.setPassword(password)}
              />
            )}

            <LinkState snapshot={snapshot} />
            {sending.length > 0 && <KeepOpenBanner />}

            {snapshot.receivers.length > 0 && (
              <ul className="flex flex-col gap-4">
                {snapshot.receivers.map((receiver) => (
                  <ReceiverRow
                    key={receiver.id}
                    receiver={receiver}
                    password={snapshot.password}
                    onRemove={() => sessionRef.current?.remove(receiver.id)}
                  />
                ))}
              </ul>
            )}

            {snapshot.hash && <Fingerprint hash={snapshot.hash} />}

            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-zinc-200 pt-4 dark:border-zinc-800">
              <span>
                <input id="files" type="file" multiple className="peer sr-only" onChange={choose} />
                <label htmlFor="files" className={`inline-block ${buttonClass} ${focusFromInput}`}>
                  Send different files
                </label>
              </span>
              <span className="pointer-coarse:hidden">
                <input id="folder" type="file" className="peer sr-only" onChange={choose} {...folderInputProps} />
                <label htmlFor="folder" className={`inline-block py-1 underline underline-offset-4 ${focusFromInput}`}>
                  or a folder
                </label>
              </span>
            </div>
          </div>

          {qrSvg && (
            <div
              className={`flex-col items-center gap-3 md:w-[200px] md:border-l md:border-zinc-100 md:pl-8 md:dark:border-zinc-900 ${
                qrOpen ? "flex" : "flex pointer-coarse:hidden"
              }`}
            >
              <div
                role="img"
                aria-label="QR code for the share link"
                className="size-42 rounded-xl border border-zinc-200 bg-white p-3 dark:border-white [&>svg]:size-full"
                dangerouslySetInnerHTML={{ __html: qrSvg }}
              />
              <p className={`text-center ${mutedClass}`}>
                <span className="pointer-coarse:hidden">Scan to open on a phone.</span>
                <span className="hidden pointer-coarse:inline">Let them scan this with their phone&apos;s camera.</span>
              </p>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function LinkState({ snapshot }: { snapshot: SendSnapshot }) {
  if (snapshot.link !== "reconnecting") return null;
  return (
    <p role="status" className="text-sm text-amber-700 dark:text-amber-400">
      Reconnecting to Beam… New people can&apos;t join until it&apos;s back. Transfers already running carry on.
    </p>
  );
}

function PasswordSetting({
  snapshot,
  onChange,
}: {
  snapshot: SendSnapshot;
  onChange: (password: string | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [password, setPassword] = useState("");
  const [shown, setShown] = useState(false);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!password) return;
    onChange(password);
    setPassword("");
    setShown(false);
    setEditing(false);
  }

  const wrong =
    snapshot.wrongPasswords > 0 ? (
      <p role="status" className="text-sm text-amber-700 dark:text-amber-400">
        Someone entered a wrong password ({snapshot.wrongPasswords} of {MAX_PASSWORD_ATTEMPTS} tries used).
      </p>
    ) : null;

  if (editing) {
    return (
      <form onSubmit={save} className="flex flex-col gap-2">
        <label htmlFor="share-password" className="text-sm font-medium">
          {snapshot.password ? "New password" : "Password"}
        </label>
        <div className="flex gap-2">
          <input
            id="share-password"
            type={shown ? "text" : "password"}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="min-w-0 flex-1 rounded-lg border border-zinc-300 bg-transparent px-3 py-2 text-base dark:border-zinc-700"
          />
          <button type="button" onClick={() => setShown(!shown)} aria-pressed={shown} className={buttonClass}>
            {shown ? "Hide" : "Show"}
          </button>
        </div>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Send it to them another way, not with the link. People who already have the files aren&apos;t affected.
        </p>
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={!password} className={`${buttonClass} disabled:opacity-50`}>
            Use this password
          </button>
          <button
            type="button"
            onClick={() => {
              setPassword("");
              setEditing(false);
            }}
            className={buttonClass}
          >
            Cancel
          </button>
        </div>
        {wrong}
      </form>
    );
  }

  if (snapshot.password) {
    return (
      <div className="flex flex-col gap-2">
        <p role="status">Password on. People need it as well as the link.</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setEditing(true)} aria-label="Change password" className={buttonClass}>
            Change
          </button>
          <button type="button" onClick={() => onChange(null)} aria-label="Remove password" className={buttonClass}>
            Remove
          </button>
        </div>
        {wrong}
      </div>
    );
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <button type="button" onClick={() => setEditing(true)} className="underline underline-offset-4">
        Add a password
      </button>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">Add it before you share the link.</p>
      {wrong}
    </div>
  );
}

const REMOVABLE = new Set<ReceiverView["status"]["state"]>(["checking", "ready", "sending"]);

function ReceiverRow({
  receiver,
  password,
  onRemove,
}: {
  receiver: ReceiverView;
  password: boolean;
  onRemove: () => void;
}) {
  const { status } = receiver;
  const name = receiver.number === null ? "New receiver" : `Receiver ${receiver.number}`;
  const device = deviceLabel(receiver.device);
  return (
    <li className="flex flex-col gap-2 border-t border-zinc-200 pt-4 first:border-t-0 first:pt-0 dark:border-zinc-800">
      <div className="flex items-start justify-between gap-3">
        <p className="min-w-0 font-medium">
          {name}
          {device && <span className="font-normal text-zinc-600 dark:text-zinc-400"> · {device}</span>}
        </p>
        {REMOVABLE.has(status.state) && (
          <button
            type="button"
            onClick={onRemove}
            aria-label={`Remove ${name}`}
            className="-my-1.5 shrink-0 rounded-md px-2 py-1.5 text-sm text-zinc-600 underline underline-offset-4 hover:text-foreground dark:text-zinc-400"
          >
            Remove
          </button>
        )}
      </div>
      {status.state === "connecting" && <p role="status">Opened the link. Connecting…</p>}
      {status.state === "checking" && (
        <p role="status">
          {password ? "Connected. Waiting for them to enter the password." : "Connected. Checking their link…"}
        </p>
      )}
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
