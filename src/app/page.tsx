import { Sender } from "@/components/sender";

export default function Home() {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Beam</h1>
        <p className="text-zinc-600 dark:text-zinc-400">
          Send files straight from your browser to someone else&apos;s. Nothing is uploaded.
        </p>
      </div>
      <Sender />
    </div>
  );
}
