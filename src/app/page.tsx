import { HowItWorks, Intro } from "@/components/home";
import { Sender } from "@/components/sender";
import { SiteFooter, SiteHeader } from "@/components/site";

export default function Home() {
  return (
    <>
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1080px] min-w-0 flex-1 flex-col px-4 pt-10 pb-20 sm:px-6 sm:pt-16 sm:pb-24">
        <Sender intro={<Intro />} />
        <HowItWorks />
      </main>
      <SiteFooter />
    </>
  );
}
