import { makeZip, predictLength } from "client-zip";
import type { FileSink } from "./sink";

const ENTRY_BUFFER_BYTES = 1024 * 1024;

export type ZipEntry = { name: string; size: number; modified: number };

export interface FileWriter {
  write(chunk: Uint8Array<ArrayBuffer>): Promise<void>;
  finish(): Promise<{ url: string | null }>;
  abort(): void;
}

const ignore = () => {};

function lastModified(modified: number): Date {
  return new Date(modified > 0 ? modified : Date.now());
}

export function zipLength(entries: ZipEntry[]): number {
  return Number(
    predictLength(entries.map((entry) => ({ name: entry.name, size: entry.size, lastModified: lastModified(entry.modified) }))),
  );
}

export function singleFileWriter(sink: FileSink): FileWriter {
  return {
    write: (chunk) => sink.write(chunk),
    finish: () => sink.close(),
    abort: () => sink.abort(),
  };
}

export function zipWriter(entries: ZipEntry[], sink: FileSink): FileWriter {
  const streams = new Map<number, TransformStream<Uint8Array, Uint8Array>>();
  const writers = new Map<number, WritableStreamDefaultWriter<Uint8Array>>();
  let failure: unknown = null;
  let current = 0;
  let written = 0;

  const streamFor = (index: number) => {
    let stream = streams.get(index);
    if (!stream) {
      stream = new TransformStream(undefined, new ByteLengthQueuingStrategy({ highWaterMark: ENTRY_BUFFER_BYTES }));
      streams.set(index, stream);
    }
    return stream;
  };

  const writerFor = (index: number) => {
    let writer = writers.get(index);
    if (!writer) {
      writer = streamFor(index).writable.getWriter();
      writers.set(index, writer);
    }
    return writer;
  };

  async function* inputs() {
    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index];
      yield {
        name: entry.name,
        size: entry.size,
        lastModified: lastModified(entry.modified),
        input: streamFor(index).readable,
      };
      streams.delete(index);
    }
  }

  const fail = (reason: unknown) => {
    failure ??= reason;
    for (const writer of writers.values()) writer.abort(reason).catch(ignore);
    writers.clear();
    sink.abort();
  };

  const pump = (async () => {
    const reader = makeZip(inputs(), { buffersAreUTF8: true }).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      await sink.write(value as Uint8Array<ArrayBuffer>);
    }
  })();
  pump.catch(fail);

  const closeFinishedEntries = () => {
    while (current < entries.length && written === entries[current].size) {
      writerFor(current).close().catch(ignore);
      writers.delete(current);
      current++;
      written = 0;
    }
  };
  closeFinishedEntries();

  return {
    async write(chunk) {
      let offset = 0;
      while (offset < chunk.byteLength) {
        if (failure) throw failure;
        if (current >= entries.length) throw new Error("More data than expected");
        const piece = chunk.subarray(offset, offset + entries[current].size - written);
        const writer = writerFor(current);
        await writer.ready;
        writer.write(piece).catch(ignore);
        written += piece.byteLength;
        offset += piece.byteLength;
        closeFinishedEntries();
      }
    },
    async finish() {
      if (failure) throw failure;
      if (current < entries.length) throw new Error("Missing data");
      await pump;
      return sink.close();
    },
    abort() {
      fail(new Error("Aborted"));
    },
  };
}
