import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Receiver } from "@/components/receiver";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default function ReceivePage(props: PageProps<"/r/[id]">) {
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
        <Link href="/" className="hover:opacity-80">
          Beam
        </Link>
      </h1>
      <Suspense fallback={<p>Loading…</p>}>
        <Receiver params={props.params} />
      </Suspense>
    </div>
  );
}
