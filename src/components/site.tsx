import { HowLink } from "./how-link";
import { GuardedLink } from "./leave-guard";
import { Mark } from "./mark";

export const REPO_URL = "https://github.com/busayolawumi/beam";

const navLink = "py-2 text-zinc-700 hover:text-foreground dark:text-zinc-300";

export function SiteHeader({ nav = true }: { nav?: boolean }) {
  return (
    <header className="mx-auto flex w-full max-w-[1080px] items-center justify-between gap-4 px-4 py-4 sm:px-6 sm:py-5">
      <GuardedLink href="/" className="flex items-center gap-2.5 py-1 text-lg font-semibold">
        <Mark className="size-6.5" />
        Beam
      </GuardedLink>
      {nav && (
        <nav className="flex items-center gap-5 text-[15px] sm:gap-6">
          <HowLink className={navLink} />
          <a href={REPO_URL} className={navLink}>
            GitHub
          </a>
        </nav>
      )}
    </header>
  );
}

export function QuietFooter() {
  return (
    <footer className="px-4 pt-2 pb-8 text-center text-xs text-zinc-500 dark:text-zinc-400">
      Files go browser to browser. Only the handshake passes through Beam.{" · "}
      <a
        href={REPO_URL}
        className="underline-offset-2 hover:text-zinc-900 hover:underline dark:hover:text-zinc-100"
      >
        GitHub
      </a>
    </footer>
  );
}

export function SiteFooter() {
  return (
    <footer className="border-t border-zinc-200 dark:border-zinc-800">
      <div className="mx-auto flex max-w-[1080px] flex-col items-center gap-x-6 gap-y-2 px-4 py-5 text-center text-sm text-zinc-600 sm:flex-row sm:flex-wrap sm:justify-between sm:px-6 sm:text-left dark:text-zinc-400">
        <p>Files go browser to browser over WebRTC. Only the handshake passes through Beam.</p>
        <a href={REPO_URL} className="underline underline-offset-4 hover:text-foreground">
          Open source on GitHub
        </a>
      </div>
    </footer>
  );
}
