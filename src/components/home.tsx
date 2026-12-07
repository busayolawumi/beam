import type { ReactNode } from "react";
import { ArriveAtHow } from "./how-link";
import { REPO_URL } from "./site";

const card = "rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-950";

const muted = "text-zinc-600 dark:text-zinc-400";

const STEPS = [
  ["Choose files", "Pick files or a whole folder. They stay on your device."],
  ["Share the link", "Send it however you like, or let them scan the QR code."],
  ["They download", "Straight from your browser to theirs, checked when it lands."],
];

const PROMISES = ["Encrypted in transit", "Never stored on a server", "No sign-up"];

const FACTS = [
  [
    "Never uploaded",
    "Files go straight from your browser to theirs. Beam's server only helps the two browsers find each other.",
  ],
  [
    "The link is the key",
    "The part after the # is a secret key. Browsers never send it to a server, and both sides prove they have it before anything moves.",
  ],
  [
    "Encrypted the whole way",
    "Browsers encrypt every connection. If a relay has to pass the data along, it can't read it either.",
  ],
  [
    "Checked on arrival",
    "Beam compares a fingerprint of what arrived with the original, so you both know it's an exact copy.",
  ],
  [
    "Lasts as long as your tab",
    "The link works while your tab is open. Close it and the link stops working. There's nothing to delete.",
  ],
  ["A password if you want one", "Add one for extra safety. After five wrong tries, the link locks."],
];

const QUESTIONS: [string, ReactNode][] = [
  [
    "How big can files be?",
    "There's no set limit. Files stream straight from your device to theirs, so large files and whole folders are fine.",
  ],
  ["Can more than one person download?", "Yes, up to five at a time, from the same link."],
  [
    "What if we can't connect directly?",
    "Some networks block direct connections. Beam then sends the encrypted data through a relay. It's slower, and the relay still can't read it.",
  ],
  ["Do I need an account?", "No. There's nothing to sign up for and nothing to install."],
  [
    "Is it free?",
    <>
      Yes. Beam is open source, and the code is{" "}
      <a href={REPO_URL} className="text-foreground underline underline-offset-4">
        on GitHub
      </a>
      .
    </>,
  ],
];

function Check() {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4 shrink-0 text-sky-700 dark:text-sky-400"
    >
      <path d="M5 12.5 10 17.5 19 7" />
    </svg>
  );
}

export function Intro() {
  return (
    <div className="flex w-full max-w-[900px] flex-col items-center gap-8">
      <ol className="grid w-full gap-4 sm:grid-cols-3">
        {STEPS.map(([title, text], index) => (
          <li key={title} className={`${card} flex flex-col gap-2`}>
            <span className="flex size-7 items-center justify-center rounded-full bg-sky-100 text-sm font-semibold text-sky-700 dark:bg-sky-950 dark:text-sky-300">
              {index + 1}
            </span>
            <h2 className="mt-1 font-semibold">{title}</h2>
            <p className={`text-sm leading-relaxed ${muted}`}>{text}</p>
          </li>
        ))}
      </ol>
      <ul className={`flex flex-wrap justify-center gap-x-5 gap-y-2 text-sm ${muted}`}>
        {PROMISES.map((promise) => (
          <li key={promise} className="flex items-center gap-1.5">
            <Check />
            {promise}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Diagram() {
  return (
    <figure className="flex w-full max-w-[720px] flex-col items-center gap-3">
      <div
        role="img"
        aria-label="Your files go straight from your browser to theirs, encrypted. Beam's server only passes the handshake between them."
        className="relative w-full"
      >
        <div className="absolute top-8 right-14 left-14 h-[100px] border-x-2 border-t-2 border-dashed border-zinc-400 sm:right-[100px] sm:left-[100px] dark:border-zinc-600" />
        <div className="relative mx-auto flex h-16 w-44 flex-col items-center justify-center rounded-xl border border-dashed border-zinc-400 bg-zinc-100 text-sm sm:w-[200px] dark:border-zinc-600 dark:bg-zinc-900">
          <span className="font-semibold">Beam&apos;s server</span>
          <span className={muted}>Handshake only</span>
        </div>
        <div className="relative mt-[68px] flex items-center">
          <div className={`${card} flex h-18 w-28 shrink-0 items-center justify-center p-2 text-center text-[15px] font-semibold sm:w-[200px] sm:text-base`}>
            Your browser
          </div>
          <div className="relative flex flex-1 items-center text-sky-500">
            <span className="h-[3px] flex-1 rounded-l-full bg-current" />
            <svg viewBox="0 0 10 12" aria-hidden="true" className="-ml-px h-3 w-2.5 fill-current">
              <path d="M0 0 10 6 0 12Z" />
            </svg>
            <span className="absolute bottom-3 left-1/2 hidden -translate-x-1/2 text-[13px] font-medium whitespace-nowrap text-sky-700 sm:block dark:text-sky-400">
              Your files, encrypted and direct
            </span>
          </div>
          <div className={`${card} flex h-18 w-28 shrink-0 items-center justify-center p-2 text-center text-[15px] font-semibold sm:w-[200px] sm:text-base`}>
            Their browser
          </div>
        </div>
      </div>
      <figcaption className="text-[13px] font-medium text-sky-700 sm:hidden dark:text-sky-400">
        Your files, encrypted and direct
      </figcaption>
    </figure>
  );
}

export function HowItWorks() {
  return (
    <section
      id="how"
      tabIndex={-1}
      aria-labelledby="how-title"
      className="flex w-full scroll-mt-6 flex-col items-center gap-12 pt-24 outline-none sm:gap-14 sm:pt-32"
    >
      <ArriveAtHow />
      <div className="flex flex-col items-center gap-3 text-center">
        <h2 id="how-title" className="text-3xl font-semibold tracking-tight sm:text-4xl">
          How it works
        </h2>
        <p className={`max-w-[560px] text-lg leading-relaxed ${muted}`}>
          Beam connects your browser straight to theirs. Here&apos;s what happens, and what never does.
        </p>
      </div>

      <Diagram />

      <ul className="grid w-full gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {FACTS.map(([title, text]) => (
          <li key={title} className={`${card} flex flex-col gap-2`}>
            <h3 className="font-semibold">{title}</h3>
            <p className={`text-sm leading-relaxed ${muted}`}>{text}</p>
          </li>
        ))}
      </ul>

      <div className="flex w-full max-w-[720px] flex-col">
        <h3 className="mb-2 text-xl font-semibold tracking-tight">Questions</h3>
        {QUESTIONS.map(([question, answer], index) => (
          <details
            key={question}
            name="questions"
            open={index === 0}
            className="smooth-details group border-b border-zinc-200 dark:border-zinc-800"
          >
            <summary className="flex list-none items-center justify-between gap-4 py-4 font-medium [&::-webkit-details-marker]:hidden">
              {question}
              <svg
                viewBox="0 0 20 20"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.6}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="size-4 shrink-0 text-zinc-500 transition-transform duration-300 group-open:rotate-180 motion-reduce:transition-none"
              >
                <path d="m6 8 4 4 4-4" />
              </svg>
            </summary>
            <p className={`pb-4 leading-relaxed ${muted}`}>{answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
}
