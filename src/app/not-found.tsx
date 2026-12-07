import type { Metadata } from "next";
import Link from "next/link";
import { HowLink } from "@/components/how-link";
import { LOOP, PLANE } from "@/components/mark";
import { SiteFooter, SiteHeader } from "@/components/site";

export const metadata: Metadata = {
  title: "Page not found · Beam",
};

const buttonClass =
  "flex h-14 w-full items-center justify-center rounded-full px-7 text-[17px] font-medium sm:w-auto";

const mono = "font-mono text-sky-700 dark:text-sky-300";

export default function NotFound() {
  return (
    <>
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1080px] min-w-0 flex-1 flex-col items-center justify-center gap-6 px-4 pt-8 pb-16 text-center sm:gap-8 sm:px-6 sm:pt-14 sm:pb-24">
        <div className="relative flex h-[150px] w-[230px] items-center justify-center sm:h-[190px] sm:w-[270px]">
          <div className="absolute inset-0 rounded-full bg-[radial-gradient(closest-side,var(--color-sky-100),transparent)] dark:bg-[radial-gradient(closest-side,var(--color-sky-900),transparent)]" />
          <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
            fill="none"
            strokeWidth={0.9}
            strokeLinecap="round"
            strokeLinejoin="round"
            className="relative size-[150px] sm:size-[190px]"
          >
            <path d={LOOP} strokeDasharray="0.1 1.5" className="stroke-sky-500 dark:stroke-sky-400" />
            <path d={PLANE} stroke="currentColor" />
          </svg>
        </div>
        <div className="flex flex-col items-center gap-3">
          <p className={`text-[13px] tracking-[0.08em] ${mono}`}>ERROR 404</p>
          <h1 className="text-[34px] leading-[1.08] font-semibold tracking-tight text-balance sm:text-5xl">
            This beam went nowhere
          </h1>
          <p className="text-[17px] text-zinc-600 dark:text-zinc-400">There&apos;s no page at this address.</p>
        </div>
        <div className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row">
          <Link href="/" className={`${buttonClass} bg-foreground text-background hover:opacity-90`}>
            Send files with Beam
          </Link>
          <HowLink
            className={`${buttonClass} border border-zinc-200 hover:bg-zinc-100 dark:border-zinc-800 dark:hover:bg-zinc-900`}
          />
        </div>
        <div className="flex w-full max-w-[460px] flex-col gap-2.5 rounded-2xl border border-zinc-200 bg-white p-4 text-left sm:px-5.5 sm:py-4.5 dark:border-zinc-800 dark:bg-zinc-900">
          <p className="text-sm font-medium">Opening a link someone sent you?</p>
          <p className="font-mono text-[13px] break-all text-zinc-600 sm:text-sm dark:text-zinc-400">
            beam.bsyo.dev/r/Xq3vN8aLp2Re…<span className={`font-medium ${mono}`}>#k9Fz…</span>
          </p>
          <p className="text-[13px] leading-normal text-zinc-600 dark:text-zinc-400">
            A full Beam link has a code and a key after the <span className={mono}>#</span>. Some apps cut links
            short, so ask the sender to copy it again.
          </p>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
