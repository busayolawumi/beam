import { createSHA256, type IHasher } from "hash-wasm";
import { applySignal, createPeerConnection, type Route, watchConnection } from "./peer";
import { createProgressReporter, type TransferProgress } from "./progress";
import {
  ACK_EVERY_BYTES,
  type FileEntry,
  parseChannelMessage,
  safePaths,
  safeTitle,
  sendMessage,
} from "./protocol";
import { CLOSE_CODES, connectSignal, type OutgoingSignal } from "./signal";
import { canStreamDownloads, createSink, prepareDownloads } from "./sink";
import { type FileWriter, singleFileWriter, zipLength, zipWriter } from "./zip";

export type Offer = {
  title: string;
  files: FileEntry[];
  totalSize: number;
  downloadName: string;
};

export type ReceiveStatus =
  | { state: "connecting" }
  | { state: "sender-offline" }
  | { state: "ready"; offer: Offer; canStream: boolean }
  | { state: "receiving"; offer: Offer; progress: TransferProgress }
  | { state: "done"; offer: Offer; hash: string; verified: boolean; url: string | null }
  | { state: "expired" }
  | { state: "sender-left" }
  | { state: "error"; message: string };

export type ReceiveSnapshot = { status: ReceiveStatus; route: Route | null; unstable: boolean };

export interface ReceiveSession {
  download(): void;
  stop(): void;
}

type Transfer = {
  writer: FileWriter;
  hasher: IHasher;
  received: number;
  acked: number;
  report: (received: number) => void;
};

export function startReceiving(
  roomId: string,
  onChange: (snapshot: ReceiveSnapshot) => void,
): ReceiveSession {
  let stopped = false;
  let done = false;
  let status: ReceiveStatus = { state: "connecting" };
  let route: Route | null = null;
  let unstable = false;
  let iceServers: RTCIceServer[] = [];
  let peer: RTCPeerConnection | null = null;
  let connection: string | null = null;
  let url: string | null = null;
  let stopWatching = () => {};
  let requestDownload: (() => void) | null = null;
  let abortTransfer: (() => void) | null = null;

  void prepareDownloads();

  const emit = () => {
    if (!stopped) onChange({ status, route, unstable });
  };

  const setStatus = (next: ReceiveStatus) => {
    status = next;
    emit();
  };

  const isActive = () => status.state === "ready" || status.state === "receiving";

  const closePeer = () => {
    stopWatching();
    stopWatching = () => {};
    abortTransfer?.();
    abortTransfer = null;
    requestDownload = null;
    peer?.close();
    peer = null;
    connection = null;
    route = null;
    unstable = false;
  };

  const fail = (message: string) => {
    if (done) return;
    closePeer();
    setStatus({ state: "error", message });
  };

  const send = (message: OutgoingSignal) => signal.send(message);

  const receive = (channel: RTCDataChannel, current: RTCPeerConnection) => {
    const isCurrent = () => peer === current;
    channel.binaryType = "arraybuffer";
    let meta: { title: string; count: number; totalSize: number } | null = null;
    let files: FileEntry[] = [];
    let offer: Offer | null = null;
    let starting = false;
    let transfer: Transfer | null = null;
    let queue = Promise.resolve();

    abortTransfer = () => {
      transfer?.writer.abort();
      transfer = null;
    };

    const offerReady = () => {
      if (!meta || files.length !== meta.count) return;
      const total = files.reduce((sum, file) => sum + file.size, 0);
      if (total !== meta.totalSize) {
        fail("The sender's file list didn't add up.");
        return;
      }
      const paths = safePaths(files);
      const cleaned = files.map((file, index) => ({ ...file, path: paths[index] }));
      const title = safeTitle(meta.title);
      const single = cleaned.length === 1;
      offer = {
        title,
        files: cleaned,
        totalSize: total,
        downloadName: single ? (paths[0].split("/").pop() ?? title) : `${title}.zip`,
      };
      const ready = offer;
      canStreamDownloads().then((canStream) => {
        if (isCurrent() && !starting) setStatus({ state: "ready", offer: ready, canStream });
      });
    };

    requestDownload = () => {
      if (!isCurrent() || !offer || starting || channel.readyState !== "open") return;
      starting = true;
      const current = offer;
      const single = current.files.length === 1;
      const zipEntries = current.files.map((file) => ({ name: file.path, size: file.size, modified: file.modified }));
      const sinkMeta = single
        ? { name: current.downloadName, size: current.totalSize, mime: current.files[0].mime }
        : { name: current.downloadName, size: zipLength(zipEntries), mime: "application/zip" };

      Promise.all([createSink(sinkMeta), createSHA256()])
        .then(([sink, hasher]) => {
          if (!isCurrent() || stopped) {
            sink.abort();
            return;
          }
          hasher.init();
          const writer = single ? singleFileWriter(sink) : zipWriter(zipEntries, sink);
          const report = createProgressReporter(current.totalSize, (progress) => {
            if (isCurrent()) setStatus({ state: "receiving", offer: current, progress });
          });
          transfer = { writer, hasher, received: 0, acked: 0, report };
          report(0);
          sendMessage(channel, { type: "start" });
        })
        .catch(() => fail("Couldn't start the download."));
    };

    const writeChunk = async (data: ArrayBuffer) => {
      const active = transfer;
      if (!active || !offer) return;
      const chunk = new Uint8Array(data);
      if (active.received + chunk.byteLength > offer.totalSize) throw new Error("More data than expected");
      active.hasher.update(chunk);
      await active.writer.write(chunk);
      active.received += chunk.byteLength;
      if (active.received - active.acked >= ACK_EVERY_BYTES) {
        active.acked = active.received;
        sendMessage(channel, { type: "ack", received: active.received });
      }
      active.report(active.received);
    };

    const finish = async (expected: string) => {
      const active = transfer;
      const current = offer;
      if (!active || !current) return;
      if (active.received !== current.totalSize) throw new Error("Missing data");
      const hash = active.hasher.digest("hex");
      const verified = hash === expected;
      transfer = null;

      let fileUrl: string | null = null;
      if (verified) fileUrl = (await active.writer.finish()).url;
      else active.writer.abort();
      done = true;
      sendMessage(channel, { type: "received", verified });
      if (fileUrl) {
        if (url) URL.revokeObjectURL(url);
        url = fileUrl;
      }
      setStatus({ state: "done", offer: current, hash, verified, url: fileUrl });
    };

    channel.addEventListener("message", ({ data }) => {
      if (!isCurrent()) return;
      if (typeof data === "string") {
        const message = parseChannelMessage(data);
        if (message?.type === "meta" && !starting) {
          meta = { title: message.title, count: message.count, totalSize: message.totalSize };
          files = [];
          offer = null;
        } else if (message?.type === "files" && meta && !starting) {
          files.push(...message.files.slice(0, meta.count - files.length));
          offerReady();
        } else if (message?.type === "end") {
          queue = queue.then(() => finish(message.sha256)).catch(() => fail("The files didn't arrive in full."));
        }
        return;
      }
      if (!(data instanceof ArrayBuffer)) return;
      queue = queue
        .then(() => writeChunk(data))
        .catch(() => fail("The download stopped. It may have been cancelled."));
    });

    channel.addEventListener("close", () => {
      if (isCurrent() && !done) fail("The connection to the sender dropped. Try again if they're still online.");
    });
  };

  const startConnection = (id: string) => {
    closePeer();
    const current = createPeerConnection(iceServers, id, send);
    peer = current;
    connection = id;
    done = false;
    setStatus({ state: "connecting" });

    stopWatching = watchConnection(current, {
      onConnected: (connectedRoute) => {
        if (peer !== current) return;
        route = connectedRoute;
        unstable = false;
        emit();
      },
      onUnstable: () => {
        if (peer !== current) return;
        unstable = true;
        emit();
      },
      onLost: (neverConnected) => {
        if (peer !== current || done) return;
        fail(
          neverConnected
            ? "Couldn't connect to the sender. One of your networks may be blocking it."
            : "The connection to the sender dropped. Try again if they're still online.",
        );
      },
    });
    current.addEventListener("datachannel", ({ channel }) => receive(channel, current));
  };

  const signal = connectSignal(
    roomId,
    { role: "receiver", reconnect: false },
    {
      onState() {},
      onMessage(message) {
        switch (message.type) {
          case "welcome":
            iceServers = message.iceServers ?? [];
            if (message.senderOnline === false) setStatus({ state: "sender-offline" });
            break;
          case "sender-offline":
            if (!isActive() && !done) {
              closePeer();
              setStatus({ state: "sender-offline" });
            }
            break;
          case "sender-online":
            if (status.state === "sender-offline") setStatus({ state: "connecting" });
            break;
          case "description":
            if (done) break;
            if (message.description.type === "offer" && message.connection !== connection) {
              startConnection(message.connection);
            }
            if (peer && message.connection === connection) {
              const current = peer;
              applySignal(current, message, send).catch(() => {
                if (peer === current) fail("Couldn't connect to the sender.");
              });
            }
            break;
          case "candidate":
            if (peer && message.connection === connection) applySignal(peer, message, send).catch(() => {});
            break;
        }
      },
      onClose(code) {
        if (done) return;
        if (peer?.connectionState === "connected" && isActive()) return;
        closePeer();
        if (code === CLOSE_CODES.expired) setStatus({ state: "expired" });
        else if (code === CLOSE_CODES.senderLeft) setStatus({ state: "sender-left" });
        else if (code === CLOSE_CODES.full) {
          setStatus({ state: "error", message: "Five people are already downloading from this link. Try again in a bit." });
        } else if (code === CLOSE_CODES.rateLimited) {
          setStatus({ state: "error", message: "Too many attempts from your network. Wait a minute and try again." });
        } else {
          setStatus({ state: "error", message: "Couldn't reach Beam's connection server. Check your connection and try again." });
        }
      },
    },
  );

  return {
    download() {
      requestDownload?.();
    },
    stop() {
      stopped = true;
      if (!done) abortTransfer?.();
      stopWatching();
      peer?.close();
      signal.close();
      if (url) URL.revokeObjectURL(url);
    },
  };
}

