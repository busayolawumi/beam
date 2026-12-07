"use client";

import type { ChangeEvent, RefObject } from "react";
import { Mark } from "./mark";

export type DropStage =
  | { kind: "idle"; dragging: boolean }
  | { kind: "picked"; needsTick: boolean }
  | { kind: "link"; link: string; summary: string; copied: boolean | null; waiting: boolean }
  | { kind: "sending"; percent: number; wide: string; narrow: string }
  | { kind: "done" }
  | { kind: "error"; message: string; action: string };

const base =
  "relative flex max-w-full items-center overflow-hidden border-2 transition-[width,height,border-radius,background-color,border-color,color] duration-500 ease-[cubic-bezier(.22,1,.36,1)] motion-reduce:transition-none";

const pillHeight = "h-15 rounded-[30px] sm:h-16 sm:rounded-[32px]";

const dark = "border-foreground bg-foreground text-background";

const plain = "bg-white dark:bg-zinc-950";

function pillClass(stage: DropStage): string {
  switch (stage.kind) {
    case "idle":
      return stage.dragging
        ? "h-36 w-full rounded-[28px] border-dashed border-sky-500 bg-sky-50 text-sky-900 sm:w-[640px] dark:bg-sky-950 dark:text-sky-100"
        : `${pillHeight} w-full sm:w-[320px] ${dark} peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-sky-500`;
    case "picked":
      return `${pillHeight} w-[230px] sm:w-[240px] ${dark}`;
    case "link":
      return `${pillHeight} w-full sm:w-[640px] ${plain} has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-sky-500 ${
        stage.waiting
          ? "border-sky-300 motion-safe:animate-beam-ring dark:border-sky-700"
          : "border-zinc-300 dark:border-zinc-700"
      }`;
    case "sending":
      return `${pillHeight} w-full sm:w-[640px] ${plain} border-sky-300 text-sky-900 dark:border-sky-700 dark:text-sky-100`;
    case "done":
      return `${pillHeight} w-[280px] sm:w-[300px] border-sky-700 bg-sky-700 text-white`;
    case "error":
      return `${pillHeight} w-full sm:w-[480px] border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200`;
  }
}

const enter = "motion-safe:animate-beam-in";

const innerButton = "h-11 shrink-0 rounded-full px-4 font-medium";

function Check({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d="M5 12.5 10 17.5 19 7" />
    </svg>
  );
}

export function DropButton({
  stage,
  onChoose,
  onCopy,
  onRetry,
  linkRef,
}: {
  stage: DropStage;
  onChoose: (event: ChangeEvent<HTMLInputElement>) => void;
  onCopy: () => void;
  onRetry: () => void;
  linkRef: RefObject<HTMLInputElement | null>;
}) {
  return (
    <>
      {stage.kind === "idle" && (
        <input id="files" type="file" multiple className="peer sr-only" onChange={onChoose} />
      )}
      <div className={`${base} ${pillClass(stage)}`}>
        <PillContent key={stage.kind === "idle" ? `idle-${stage.dragging}` : stage.kind} {...{ stage, onCopy, onRetry, linkRef }} />
      </div>
    </>
  );
}

function PillContent({
  stage,
  onCopy,
  onRetry,
  linkRef,
}: {
  stage: DropStage;
  onCopy: () => void;
  onRetry: () => void;
  linkRef: RefObject<HTMLInputElement | null>;
}) {
  switch (stage.kind) {
    case "idle":
      return stage.dragging ? (
        <label
          htmlFor="files"
          className={`flex size-full flex-col items-center justify-center gap-1.5 text-xl font-semibold ${enter}`}
        >
          Drop to send
          <span className="text-sm font-normal">Files and whole folders both work</span>
        </label>
      ) : (
        <label
          htmlFor="files"
          className={`flex size-full items-center justify-center gap-3 text-[17px] font-medium whitespace-nowrap ${enter}`}
        >
          <Mark className="size-6.5" loopClassName="stroke-sky-400 dark:stroke-sky-600" />
          <span className="pointer-coarse:hidden">Choose files to send</span>
          <span className="hidden pointer-coarse:inline">Choose files</span>
        </label>
      );
    case "picked":
      return (
        <p role="status" className={`flex w-full items-center justify-center gap-3 whitespace-nowrap ${enter}`}>
          {stage.needsTick ? (
            <svg viewBox="0 0 24 24" aria-hidden="true" className="size-5" fill="none">
              <path
                d="M12 5v13M6.5 12.5 12 18l5.5-5.5"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" aria-hidden="true" className="size-5 motion-safe:animate-spin" fill="none">
              <path d="M12 3a9 9 0 1 1-9 9" stroke="currentColor" strokeOpacity={0.6} strokeWidth={2.2} strokeLinecap="round" />
            </svg>
          )}
          {stage.needsTick ? "Tick the box below" : "Making your link…"}
        </p>
      );
    case "link":
      return (
        <div className={`flex w-full items-center gap-3 pr-2 pl-5 whitespace-nowrap ${enter}`}>
          {stage.waiting ? (
            <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full bg-sky-500 motion-safe:animate-beam-blink" />
          ) : (
            <span className="hidden shrink-0 rounded-full bg-zinc-100 px-2.5 py-1 text-sm text-zinc-700 sm:inline dark:bg-zinc-800 dark:text-zinc-300">
              {stage.summary}
            </span>
          )}
          <input
            ref={linkRef}
            readOnly
            value={stage.link}
            aria-label="Share link"
            onFocus={(event) => event.target.select()}
            className="min-w-0 flex-1 bg-transparent font-mono text-base text-ellipsis focus-visible:outline-none"
          />
          <button
            type="button"
            onClick={onCopy}
            className={`${innerButton} flex items-center gap-1.5 ${
              stage.copied
                ? "bg-zinc-100 text-foreground hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700"
                : "bg-foreground text-background hover:opacity-90"
            }`}
          >
            {stage.copied && <Check className="size-4" />}
            {stage.copied ? "Copied" : "Copy link"}
          </button>
        </div>
      );
    case "sending":
      return (
        <>
          <div
            aria-hidden="true"
            className="absolute inset-y-0 left-0 bg-sky-200 transition-[width] duration-200 ease-linear motion-reduce:transition-none dark:bg-sky-900"
            style={{ width: `${stage.percent}%` }}
          />
          <div className={`relative flex w-full items-center gap-3 px-5 whitespace-nowrap ${enter}`}>
            <span className="font-semibold tabular-nums">Sending {stage.percent}%</span>
            <span className="flex-1" />
            <span className="hidden text-sm tabular-nums sm:inline">{stage.wide}</span>
            <span className="text-sm tabular-nums sm:hidden">{stage.narrow}</span>
          </div>
        </>
      );
    case "done":
      return (
        <p className={`flex w-full items-center justify-center gap-2.5 text-[17px] font-medium whitespace-nowrap ${enter}`}>
          <Check className="size-5.5" />
          Delivered and verified
        </p>
      );
    case "error":
      return (
        <div className={`flex w-full items-center gap-2.5 pr-2 pl-4.5 whitespace-nowrap motion-safe:animate-beam-shake`}>
          <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            className="size-5 shrink-0"
          >
            <path d="M12 7.5v6M12 17h.01M12 2.8a9.2 9.2 0 1 0 0 18.4 9.2 9.2 0 0 0 0-18.4Z" />
          </svg>
          <span role="alert" className="min-w-0 flex-1 truncate">
            {stage.message}
          </span>
          <button
            type="button"
            onClick={onRetry}
            className={`${innerButton} bg-red-800 text-white hover:bg-red-900 dark:bg-red-700 dark:hover:bg-red-600`}
          >
            {stage.action}
          </button>
        </div>
      );
  }
}
