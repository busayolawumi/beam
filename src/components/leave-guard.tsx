"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";

let activeTransfers = 0;

export function holdTransfer() {
  activeTransfers += 1;
  return () => {
    activeTransfers -= 1;
  };
}

type Props = {
  href: string;
  className?: string;
  children: ReactNode;
  onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
  onLeave?: () => void;
};

export function GuardedLink({ href, className, children, onClick, onLeave }: Props) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const stayRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!asking) return;
    dialogRef.current?.showModal();
    stayRef.current?.focus();
  }, [asking]);

  function click(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    onClick?.(event);
    if (event.defaultPrevented) return;
    if (activeTransfers > 0 && location.pathname !== href) {
      event.preventDefault();
      setAsking(true);
      return;
    }
    onLeave?.();
  }

  function stay() {
    dialogRef.current?.close();
  }

  function leave() {
    dialogRef.current?.close();
    onLeave?.();
    router.push(href);
  }

  return (
    <>
      <Link href={href} onClick={click} className={className}>
        {children}
      </Link>
      {asking && (
        <dialog
          ref={dialogRef}
          onClose={() => setAsking(false)}
          onClick={(event) => {
            if (event.target === event.currentTarget) stay();
          }}
          aria-labelledby="leave-title"
          aria-describedby="leave-text"
          className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-2xl border border-zinc-200 bg-background p-0 text-foreground backdrop:bg-black/40 dark:border-zinc-800"
        >
          <div className="flex flex-col gap-3 p-6">
            <h2 id="leave-title" className="text-lg font-semibold">
              Leave this page?
            </h2>
            <p id="leave-text" className="text-sm text-zinc-600 dark:text-zinc-400">
              Your files are still transferring. Leaving now cancels the transfer.
            </p>
            <div className="mt-3 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={leave}
                className="rounded-full border border-zinc-300 px-5 py-2.5 font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900"
              >
                Leave
              </button>
              <button
                ref={stayRef}
                type="button"
                onClick={stay}
                className="rounded-full bg-foreground px-5 py-2.5 font-medium text-background hover:opacity-90"
              >
                Stay
              </button>
            </div>
          </div>
        </dialog>
      )}
    </>
  );
}
