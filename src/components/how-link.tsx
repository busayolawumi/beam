"use client";

import { type MouseEvent, useEffect } from "react";
import { GuardedLink } from "./leave-guard";

const SECTION_ID = "how";
const ARRIVAL_KEY = "beam:scroll-to-how";
const ARRIVAL_WINDOW_MS = 10_000;

function showSection() {
  const section = document.getElementById(SECTION_ID);
  if (!section) return false;
  section.scrollIntoView({ block: "start" });
  section.focus({ preventScroll: true });
  return true;
}

export function HowLink({ className }: { className?: string }) {
  function scrollHere(event: MouseEvent<HTMLAnchorElement>) {
    if (location.pathname === "/" && showSection()) event.preventDefault();
  }

  function markArrival() {
    try {
      sessionStorage.setItem(ARRIVAL_KEY, String(Date.now()));
    } catch {}
  }

  return (
    <GuardedLink href="/" onClick={scrollHere} onLeave={markArrival} className={className}>
      How it works
    </GuardedLink>
  );
}

export function ArriveAtHow() {
  useEffect(() => {
    let requested: string | null = null;
    try {
      requested = sessionStorage.getItem(ARRIVAL_KEY);
      sessionStorage.removeItem(ARRIVAL_KEY);
    } catch {}
    if (requested && Date.now() - Number(requested) < ARRIVAL_WINDOW_MS) showSection();
  }, []);
  return null;
}
