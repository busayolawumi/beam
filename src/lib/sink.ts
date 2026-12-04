import { randomId, saveFile } from "./files";

const STREAM_BUFFER_BYTES = 4 * 1024 * 1024;
const KEEP_ALIVE_MS = 10_000;
const WORKER_TIMEOUT_MS = 5000;

export type SinkMeta = { name: string; size: number; mime: string };

export interface FileSink {
  readonly streaming: boolean;
  write(chunk: Uint8Array<ArrayBuffer>): Promise<void>;
  close(): Promise<{ url: string | null }>;
  abort(): void;
}

let registration: Promise<ServiceWorkerRegistration | null> | null = null;

export function prepareDownloads(): Promise<ServiceWorkerRegistration | null> {
  registration ??= registerWorker();
  return registration;
}

export async function canStreamDownloads(): Promise<boolean> {
  return (await prepareDownloads()) !== null && canTransferStreams();
}

export async function createSink(meta: SinkMeta): Promise<FileSink> {
  const worker = (await prepareDownloads())?.active;
  if (worker && canTransferStreams()) {
    try {
      return await createStreamSink(worker, meta);
    } catch {}
  }
  return createMemorySink(meta);
}

async function registerWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator) || !window.isSecureContext) return null;
  try {
    await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), WORKER_TIMEOUT_MS)),
    ]);
  } catch {
    return null;
  }
}

function canTransferStreams(): boolean {
  try {
    const stream = new ReadableStream();
    const { port1, port2 } = new MessageChannel();
    port1.postMessage(stream, [stream]);
    port1.close();
    port2.close();
    return true;
  } catch {
    return false;
  }
}

async function createStreamSink(worker: ServiceWorker, meta: SinkMeta): Promise<FileSink> {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>(
    undefined,
    new ByteLengthQueuingStrategy({ highWaterMark: STREAM_BUFFER_BYTES }),
  );
  const id = randomId();
  const { port1, port2 } = new MessageChannel();

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Service worker didn't answer")), WORKER_TIMEOUT_MS);
    port1.onmessage = () => {
      clearTimeout(timeout);
      port1.close();
      resolve();
    };
    worker.postMessage(
      { type: "download", id, name: meta.name, size: meta.size, stream: readable },
      [readable, port2],
    );
  });

  const frame = document.createElement("iframe");
  frame.hidden = true;
  frame.src = `/_beam/download/${id}`;
  document.body.append(frame);

  const keepAlive = setInterval(() => worker.postMessage({ type: "ping" }), KEEP_ALIVE_MS);
  const writer = writable.getWriter();
  let finished = false;

  const cleanUp = () => {
    finished = true;
    clearInterval(keepAlive);
    setTimeout(() => frame.remove(), 1000);
  };

  return {
    streaming: true,
    async write(chunk) {
      await writer.ready;
      writer.write(chunk).catch(() => {});
    },
    async close() {
      cleanUp();
      await writer.close();
      return { url: null };
    },
    abort() {
      if (finished) return;
      cleanUp();
      writer.abort().catch(() => {});
    },
  };
}

function createMemorySink(meta: SinkMeta): FileSink {
  let chunks: Uint8Array<ArrayBuffer>[] = [];

  return {
    streaming: false,
    async write(chunk) {
      chunks.push(chunk);
    },
    async close() {
      const file = new File(chunks, meta.name, { type: meta.mime });
      chunks = [];
      const url = URL.createObjectURL(file);
      saveFile(url, meta.name);
      return { url };
    },
    abort() {
      chunks = [];
    },
  };
}
