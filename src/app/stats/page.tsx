import type { Metadata } from "next";
import { SiteHeader } from "@/components/site";
import { Stats } from "@/components/stats";

export const metadata: Metadata = {
  title: "Stats · Beam",
  robots: { index: false, follow: false },
};

export default function StatsPage() {
  return (
    <>
      <SiteHeader nav={false} />
      <main className="mx-auto flex w-full max-w-[1080px] min-w-0 flex-1 flex-col px-4 pt-6 pb-20 sm:px-6 sm:pt-10 sm:pb-24">
        <Stats />
      </main>
    </>
  );
}
