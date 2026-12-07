import type { Metadata } from "next";
import { Suspense } from "react";
import { Receiver } from "@/components/receiver";
import { SiteFooter } from "@/components/site";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default function ReceivePage(props: PageProps<"/r/[id]">) {
  return (
    <>
      <main className="mx-auto flex w-full max-w-[1080px] min-w-0 flex-1 flex-col px-4 pt-10 pb-20 sm:px-6 sm:pt-16 sm:pb-24">
        <Suspense fallback={<p className="text-center">Loading…</p>}>
          <Receiver params={props.params} />
        </Suspense>
      </main>
      <SiteFooter />
    </>
  );
}
