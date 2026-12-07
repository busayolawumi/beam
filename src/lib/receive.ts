import { createSHA256, type IHasher } from "hash-wasm";
import { checkProof, derivePasswordKey, importLinkKey, type LinkKey, prove, transcriptOf } from "./auth";
import { detectDevice } from "./device";
import { applySignal, createPeerConnection, type Route, watchConnection } from "./peer";
import { createProgressReporter, type TransferProgress } from "./progress";
import {
  ACK_EVERY_BYTES,
  type ChannelMessage,
  type Denial,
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
  | { state: "password"; error: string | null; checking: boolean }
  | { state: "ready"; offer: Offer; canStream: boolean }
  | { state: "receiving"; offer: Offer; progress: TransferProgress }
  | { state: "done"; offer: Offer; hash: string; verified: boolean; url: string | null }
  | { state: "expired" }
  | { state: "sender-left" }
  | { state: "locked" }
  | { state: "removed" }
  | { state: "error"; message: string };

export type ReceiveSnapshot = { status: ReceiveStatus; route: Route | null; unstable: boolean };

export interface ReceiveSession {
  download(): void;
  submitPassword(password: string): void;
  stop(): void;
}

const LINK_MISMATCH =
  "This link doesn't match the sender's. Check that you copied all of it, including the part after the #.";

type Transfer = {
  writer: FileWriter;
  hasher: IHasher;
  received: number;
  acked: number;
  report: (received: number) => void;
};

export function startReceiving(
  roomId: string,
  linkKey: LinkKey,
  onChange: (snapshot: ReceiveSnapshot) => void,
): ReceiveSession {
  let stopped = false;
  let done = false;
  let admitted = false;
  let status: ReceiveStatus = { state: "connecting" };
  let route: Route | null = null;
  let unstable = false;
  let iceServers: RTCIceServer[] = [];
  let peer: RTCPeerConnection | null = null;
  let connection: string | null = null;
  let url: string | null = null;
  let stopWatching = () => {};
  let requestDownload: (() => void) | null = null;
  let requestUnlock: ((password: string) => void) | null = null;
  let abortTransfer: (() => void) | null = null;
  const linkCryptoKey = importLinkKey(linkKey);

  void prepareDownloads();

  const emit = () => {
    if (!stopped) onChange({ status, route, unstable });
  };

  const setStatus = (next: ReceiveStatus) => {
    status = next;
    emit();
  };

  const isActive = () => status.state === "password" || status.state === "ready" || status.state === "receiving";

  const closePeer = () => {
    stopWatching();
    stopWatching = () => {};
    abortTransfer?.();
    abortTransfer = null;
    requestDownload = null;
    requestUnlock = null;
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

  const end = (next: ReceiveStatus) => {
    if (done) return;
    closePeer();
    done = true;
    setStatus(next);
  };

  const send = (message: OutgoingSignal) =>
    signal.send(message.type === "description" ? { ...message, device: detectDevice() } : message);

  const receive = (channel: RTCDataChannel, current: RTCPeerConnection) => {
    const isCurrent = () => peer === current;
    channel.binaryType = "arraybuffer";
    let greeted = false;
    let verified = false;
    let sentPassword = false;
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

    const sendProof = async (password: string | null) => {
      const transcript = transcriptOf(current, "receiver");
      if (!transcript) throw new Error("Connection details missing");
      const message: ChannelMessage = {
        type: "proof",
        key: await prove(await linkCryptoKey, "receiver", transcript),
        device: detectDevice(),
      };
      if (password !== null) {
        message.password = await prove(await derivePasswordKey(linkKey, password), "password", transcript);
      }
      sentPassword = password !== null;
      if (isCurrent() && channel.readyState === "open") sendMessage(channel, message);
    };

    requestUnlock = (password) => {
      if (!isCurrent() || status.state !== "password" || status.checking) return;
      setStatus({ state: "password", error: null, checking: true });
      sendProof(password).catch(() => fail("Couldn't check the password."));
    };

    const onHello = async (password: boolean) => {
      if (greeted) return;
      greeted = true;
      if (password) setStatus({ state: "password", error: null, checking: false });
      else await sendProof(null);
    };

    const onAccepted = async (proof: string) => {
      const transcript = transcriptOf(current, "receiver");
      const genuine = transcript !== null && (await checkProof(await linkCryptoKey, "sender", transcript, proof));
      if (!isCurrent()) return;
      if (!genuine) {
        end({
          state: "error",
          message: "Beam couldn't confirm this connection really leads to the sender, so it stopped. Ask them for a new link.",
        });
        return;
      }
      verified = true;
      admitted = true;
      if (status.state === "password") setStatus({ state: "connecting" });
    };

    const onDenied = (denial: Denial) => {
      if (denial.reason === "password") {
        const left = denial.attemptsLeft;
        setStatus({
          state: "password",
          checking: false,
          error: sentPassword ? `Wrong password. ${left} ${left === 1 ? "try" : "tries"} left.` : null,
        });
      } else if (denial.reason === "locked") {
        end({ state: "locked" });
      } else if (denial.reason === "removed") {
        end({ state: "removed" });
      } else if (denial.reason === "relay") {
        end({
          state: "error",
          message:
            "Your device and the sender's can't connect directly, and files over 2 GB are too big to send through the relay. Try another network, like Wi-Fi instead of mobile data.",
        });
      } else {
        end({ state: "error", message: LINK_MISMATCH });
      }
    };

    const handleText = async (data: string) => {
      const message = parseChannelMessage(data);
      if (!message) return;
      if (!verified) {
        if (message.type === "hello") await onHello(message.password);
        else if (message.type === "accepted") await onAccepted(message.key);
        else if (message.type === "denied") onDenied(message);
        return;
      }
      if (message.type === "denied" && message.reason === "removed") {
        end({ state: "removed" });
        return;
      }
      if (message.type === "meta" && !starting) {
        meta = { title: message.title, count: message.count, totalSize: message.totalSize };
        files = [];
        offer = null;
      } else if (message.type === "files" && meta && !starting) {
        files.push(...message.files.slice(0, meta.count - files.length));
        offerReady();
      } else if (message.type === "end") {
        await finish(message.sha256).catch(() => fail("The files didn't arrive in full."));
      }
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
        queue = queue
          .then(() => (isCurrent() ? handleText(data) : undefined))
          .catch(() => fail("Couldn't connect to the sender."));
        return;
      }
      if (!(data instanceof ArrayBuffer) || !verified) return;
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
            if (message.iceServers?.length) iceServers = message.iceServers;
            if (message.senderOnline === false) setStatus({ state: "sender-offline" });
            break;
          case "sender-offline":
            if (!isActive() && !done) {
              closePeer();
              setStatus({ state: "sender-offline" });
            }
            break;
          case "sender-online":
            if (message.iceServers?.length) iceServers = message.iceServers;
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
        else if (code === CLOSE_CODES.turnedAway) {
          setStatus(admitted ? { state: "removed" } : { state: "error", message: LINK_MISMATCH });
        }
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
    submitPassword(password) {
      requestUnlock?.(password);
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

