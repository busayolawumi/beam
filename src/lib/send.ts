import { createSHA256 } from "hash-wasm";
import { randomId } from "./files";
import { applySignal, createPeerConnection, type Route, sendOffer, watchConnection } from "./peer";
import type { PickedFile } from "./pick";
import { createProgressReporter, type TransferProgress } from "./progress";
import {
  type FileEntry,
  LARGE_CHUNK_BYTES,
  parseChannelMessage,
  sendFileList,
  sendMessage,
  SMALL_CHUNK_BYTES,
  UNACKED_WINDOW_BYTES,
} from "./protocol";
import { CLOSE_CODES, connectSignal, type OutgoingSignal, type SignalState } from "./signal";

const READ_BLOCK_BYTES = 1024 * 1024;
const HIGH_WATER_MARK = 1024 * 1024;
const LOW_WATER_MARK = 256 * 1024;

export type ReceiverStatus =
  | { state: "connecting" }
  | { state: "ready" }
  | { state: "sending"; progress: TransferProgress }
  | { state: "delivered"; verified: boolean }
  | { state: "failed"; message: string };

export type ReceiverView = {
  id: string;
  number: number | null;
  route: Route | null;
  unstable: boolean;
  status: ReceiverStatus;
};

export type SendSnapshot = {
  link: SignalState | "error";
  error: string | null;
  receivers: ReceiverView[];
  hash: string | null;
};

export type SendSource = { title: string; files: PickedFile[] };

type Receiver = ReceiverView & {
  peer: RTCPeerConnection;
  connection: string;
  restarted: boolean;
  stopWatching: () => void;
};

export function startSending(
  source: SendSource,
  roomId: string,
  onChange: (snapshot: SendSnapshot) => void,
): () => void {
  const entries: FileEntry[] = source.files.map(({ file, path }) => ({
    path,
    size: file.size,
    mime: file.type,
    modified: file.lastModified,
  }));
  const totalSize = entries.reduce((sum, entry) => sum + entry.size, 0);
  const receivers = new Map<string, Receiver>();
  let iceServers: RTCIceServer[] | null = null;
  let waiting: string[] = [];
  let link: SendSnapshot["link"] = "connecting";
  let error: string | null = null;
  let hash: string | null = null;
  let stopped = false;
  let nextNumber = 1;

  const emit = () => {
    if (stopped) return;
    onChange({
      link,
      error,
      hash,
      receivers: Array.from(receivers.values(), ({ id, number, route, unstable, status }) => ({
        id,
        number,
        route,
        unstable,
        status,
      })),
    });
  };

  const sendTo = (to: string) => (message: OutgoingSignal) => signal.send({ ...message, to });

  const update = (receiver: Receiver, changes: Partial<ReceiverView>) => {
    if (receivers.get(receiver.id) !== receiver) return;
    Object.assign(receiver, changes);
    emit();
  };

  const disconnect = (receiver: Receiver) => {
    receiver.stopWatching();
    receiver.peer.close();
  };

  const remove = (receiver: Receiver) => {
    disconnect(receiver);
    if (receivers.get(receiver.id) === receiver) receivers.delete(receiver.id);
    emit();
  };

  const fail = (receiver: Receiver, message: string) => {
    disconnect(receiver);
    update(receiver, { unstable: false, status: { state: "failed", message } });
  };

  const connect = (id: string) => {
    const existing = receivers.get(id);
    if (existing && (existing.peer.connectionState !== "closed" || existing.status.state === "delivered")) return;
    if (!iceServers) {
      waiting.push(id);
      return;
    }

    const connection = randomId();
    const send = sendTo(id);
    const peer = createPeerConnection(iceServers, connection, send);
    const receiver: Receiver = {
      id,
      number: existing?.number ?? null,
      route: null,
      unstable: false,
      status: { state: "connecting" },
      peer,
      connection,
      restarted: false,
      stopWatching: () => {},
    };
    receivers.set(id, receiver);
    emit();

    const channel = peer.createDataChannel("file", { ordered: true });
    channel.binaryType = "arraybuffer";
    const acks = createAckTracker(channel);
    let started = false;
    let sentHash: string | null = null;

    receiver.stopWatching = watchConnection(peer, {
      onConnected: (route) => update(receiver, { route, unstable: false }),
      onUnstable: () => {
        update(receiver, { unstable: true });
        if (!receiver.restarted && signal.isOpen()) {
          receiver.restarted = true;
          peer.restartIce();
          sendOffer(peer, connection, send).catch(() => {});
        }
      },
      onLost: (neverConnected) => {
        const state = receiver.status.state;
        if (state === "delivered") disconnect(receiver);
        else if (state === "sending") fail(receiver, "The connection dropped. They can reload the link to try again.");
        else if (neverConnected) fail(receiver, "Couldn't connect to this person. Their network may be blocking it.");
        else remove(receiver);
      },
    });

    channel.addEventListener("open", () => {
      sendFileList(channel, source.title, entries);
      update(receiver, { number: receiver.number ?? nextNumber++, status: { state: "ready" } });
    });

    channel.addEventListener("message", ({ data }) => {
      if (receivers.get(id) !== receiver || typeof data !== "string") return;
      const message = parseChannelMessage(data);
      if (message?.type === "ack") {
        acks.update(message.received);
      } else if (message?.type === "start" && !started) {
        started = true;
        const report = createProgressReporter(totalSize, (progress) =>
          update(receiver, { status: { state: "sending", progress } }),
        );
        sendFiles(channel, source.files, chunkSize(peer), acks, report)
          .then((result) => {
            sentHash = result;
          })
          .catch(() => {
            if (receiver.status.state === "sending") fail(receiver, "The transfer was interrupted.");
          });
      } else if (message?.type === "received" && sentHash) {
        if (message.verified) hash = sentHash;
        update(receiver, { unstable: false, status: { state: "delivered", verified: message.verified } });
      }
    });

    sendOffer(peer, connection, send).catch(() => fail(receiver, "Couldn't start the connection."));
  };

  const signal = connectSignal(
    roomId,
    { role: "sender", token: randomId(), reconnect: true },
    {
      onState(state) {
        link = state;
        if (state === "open") error = null;
        emit();
      },
      onMessage(message) {
        switch (message.type) {
          case "welcome": {
            iceServers = message.iceServers ?? [];
            const ids = [...(message.receivers ?? []), ...waiting];
            waiting = [];
            for (const id of ids) connect(id);
            break;
          }
          case "peer-joined":
            connect(message.peer);
            break;
          case "peer-left": {
            const receiver = receivers.get(message.peer);
            const state = receiver?.status.state;
            if (receiver && state !== "sending" && state !== "delivered") remove(receiver);
            break;
          }
          case "description":
          case "candidate": {
            const receiver = receivers.get(message.from);
            if (receiver && message.connection === receiver.connection && receiver.peer.connectionState !== "closed") {
              applySignal(receiver.peer, message, sendTo(receiver.id)).catch(() => {});
            }
            break;
          }
        }
      },
      onClose(code) {
        link = "error";
        error =
          code === CLOSE_CODES.rateLimited
            ? "Too many links were made from your network. Wait a minute and try again."
            : "This link stopped working. Choose the files again to get a new link.";
        emit();
      },
    },
  );

  return () => {
    stopped = true;
    for (const receiver of receivers.values()) disconnect(receiver);
    signal.close();
  };
}

function chunkSize(peer: RTCPeerConnection): number {
  const max = peer.sctp?.maxMessageSize ?? 0;
  return max >= LARGE_CHUNK_BYTES ? LARGE_CHUNK_BYTES : SMALL_CHUNK_BYTES;
}

async function sendFiles(
  channel: RTCDataChannel,
  files: PickedFile[],
  chunkBytes: number,
  acks: AckTracker,
  report: (sent: number) => void,
): Promise<string> {
  const hasher = await createSHA256();
  hasher.init();
  channel.bufferedAmountLowThreshold = LOW_WATER_MARK;
  let sent = 0;
  report(0);

  for (const { file } of files) {
    for (let offset = 0; offset < file.size; offset += READ_BLOCK_BYTES) {
      const block = new Uint8Array(await file.slice(offset, offset + READ_BLOCK_BYTES).arrayBuffer());
      hasher.update(block);

      for (let start = 0; start < block.byteLength; start += chunkBytes) {
        if (channel.bufferedAmount > HIGH_WATER_MARK) await drained(channel);
        await acks.waitForRoom(sent);
        const chunk = block.subarray(start, start + chunkBytes);
        channel.send(chunk);
        sent += chunk.byteLength;
        report(sent);
      }
    }
  }

  const hash = hasher.digest("hex");
  sendMessage(channel, { type: "end", sha256: hash });
  return hash;
}

type AckTracker = ReturnType<typeof createAckTracker>;

function createAckTracker(channel: RTCDataChannel) {
  let acked = 0;
  let wake: (() => void) | null = null;
  const wakeUp = () => {
    wake?.();
    wake = null;
  };
  channel.addEventListener("close", wakeUp);

  return {
    update(received: number) {
      acked = Math.max(acked, received);
      wakeUp();
    },
    async waitForRoom(sent: number) {
      while (sent - acked >= UNACKED_WINDOW_BYTES) {
        if (channel.readyState !== "open") throw new Error("Channel closed");
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    },
  };
}

function drained(channel: RTCDataChannel): Promise<void> {
  return new Promise((resolve, reject) => {
    const onLow = () => {
      channel.removeEventListener("close", onClose);
      resolve();
    };
    const onClose = () => {
      channel.removeEventListener("bufferedamountlow", onLow);
      reject(new Error("Channel closed"));
    };
    channel.addEventListener("bufferedamountlow", onLow, { once: true });
    channel.addEventListener("close", onClose, { once: true });
  });
}
