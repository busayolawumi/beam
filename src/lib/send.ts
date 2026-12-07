import { createSHA256 } from "hash-wasm";
import {
  checkProof,
  derivePasswordKey,
  importLinkKey,
  type LinkKey,
  MAX_PASSWORD_ATTEMPTS,
  prove,
  transcriptOf,
} from "./auth";
import { type Device, detectDevice, parseDevice } from "./device";
import { randomId } from "./files";
import {
  applySignal,
  connectionRoute,
  createPeerConnection,
  describeConnection,
  type Route,
  sendOffer,
  watchConnection,
} from "./peer";
import type { PickedFile } from "./pick";
import { createProgressReporter, type TransferProgress } from "./progress";
import {
  type ChannelMessage,
  type Denial,
  type FileEntry,
  LARGE_CHUNK_BYTES,
  parseChannelMessage,
  sendFileList,
  sendMessage,
  SMALL_CHUNK_BYTES,
  UNACKED_WINDOW_BYTES,
} from "./protocol";
import { CLOSE_CODES, connectSignal, type Outcome, type OutgoingSignal, type SignalState } from "./signal";

const READ_BLOCK_BYTES = 1024 * 1024;
const HIGH_WATER_MARK = 1024 * 1024;
const LOW_WATER_MARK = 256 * 1024;
const TURN_AWAY_DELAY_MS = 1000;
const REMOVE_FLUSH_MS = 15_000;
const RELAY_LIMIT_BYTES = 2 * 1024 ** 3;

export type ReceiverStatus =
  | { state: "connecting" }
  | { state: "checking" }
  | { state: "ready" }
  | { state: "sending"; progress: TransferProgress }
  | { state: "delivered"; verified: boolean }
  | { state: "failed"; message: string };

export type ReceiverView = {
  id: string;
  number: number | null;
  device: Device | null;
  route: Route | null;
  unstable: boolean;
  status: ReceiverStatus;
};

export type SendSnapshot = {
  link: SignalState | "error";
  error: "rate-limited" | "check-failed" | "closed" | null;
  receivers: ReceiverView[];
  hash: string | null;
  password: boolean;
  wrongPasswords: number;
  locked: boolean;
};

export type SendSource = { title: string; files: PickedFile[] };

export interface SendSession {
  setPassword(password: string | null): void;
  remove(id: string): void;
  stop(): void;
}

type Receiver = ReceiverView & {
  peer: RTCPeerConnection;
  channel: RTCDataChannel;
  connection: string;
  restarted: boolean;
  verified: boolean;
  removed: boolean;
  claimedDevice: Device | null;
  stopWatching: () => void;
};

type Proof = Extract<ChannelMessage, { type: "proof" }>;

export function startSending(
  source: SendSource,
  roomId: string,
  linkKey: LinkKey,
  check: Promise<string>,
  onChange: (snapshot: SendSnapshot) => void,
): SendSession {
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
  let opened = false;
  let error: SendSnapshot["error"] = null;
  let hash: string | null = null;
  let stopped = false;
  let nextNumber = 1;
  let passwordKey: Promise<CryptoKey> | null = null;
  let wrongPasswords = 0;
  let locked = false;
  const linkCryptoKey = importLinkKey(linkKey);

  const emit = () => {
    if (stopped) return;
    onChange({
      link,
      error,
      hash,
      password: passwordKey !== null,
      wrongPasswords,
      locked,
      receivers: Array.from(receivers.values(), ({ id, number, device, route, unstable, status }) => ({
        id,
        number,
        device,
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

  const reportOutcome = (receiver: Receiver, outcome: Outcome | "delivered") => {
    describeConnection(receiver.peer)
      .catch(() => null)
      .then((described) => {
        let event: Outcome = outcome === "delivered" ? "direct" : outcome;
        if (outcome === "delivered") {
          if (described?.route) update(receiver, { route: described.route });
          event = described?.route ?? receiver.route ?? "direct";
        }
        const detail = described && {
          ...described.detail,
          sender: detectDevice(),
          receiver: receiver.device ?? receiver.claimedDevice,
        };
        signal.send({ type: "stats", to: receiver.id, event, ...(detail && { detail }) });
      });
  };

  const fail = (receiver: Receiver, message: string) => {
    disconnect(receiver);
    update(receiver, { unstable: false, status: { state: "failed", message } });
  };

  const turnAway = (receiver: Receiver, denial: Denial) => {
    if (receiver.channel.readyState === "open") sendMessage(receiver.channel, denial);
    setTimeout(() => {
      signal.send({ type: "kick", to: receiver.id });
      remove(receiver);
    }, TURN_AWAY_DELAY_MS);
  };

  const kickOut = (receiver: Receiver) => {
    if (receivers.get(receiver.id) !== receiver) return;
    receiver.removed = true;
    receiver.stopWatching();
    receivers.delete(receiver.id);
    emit();
    const close = () => {
      signal.send({ type: "kick", to: receiver.id });
      disconnect(receiver);
    };
    if (receiver.channel.readyState !== "open") {
      close();
      return;
    }
    sendMessage(receiver.channel, { type: "denied", reason: "removed" });
    flushed(receiver.channel, REMOVE_FLUSH_MS).then(() => setTimeout(close, TURN_AWAY_DELAY_MS));
  };

  const refuseRelay = (receiver: Receiver) => {
    sendMessage(receiver.channel, { type: "denied", reason: "relay" });
    receiver.stopWatching();
    update(receiver, {
      unstable: false,
      status: {
        state: "failed",
        message: "Your device and theirs can't connect directly, and files over 2 GB are too big to send through the relay. They could try another network.",
      },
    });
    flushed(receiver.channel, REMOVE_FLUSH_MS).then(() => setTimeout(() => receiver.peer.close(), TURN_AWAY_DELAY_MS));
  };

  const lock = () => {
    locked = true;
    for (const receiver of receivers.values()) {
      if (!receiver.verified) turnAway(receiver, { type: "denied", reason: "locked" });
    }
    emit();
  };

  const accept = async (receiver: Receiver, proof: Proof) => {
    const isCurrent = () => receivers.get(receiver.id) === receiver && receiver.channel.readyState === "open";
    const transcript = transcriptOf(receiver.peer, "sender");
    const key = await linkCryptoKey;
    if (!transcript || !(await checkProof(key, "receiver", transcript, proof.key))) {
      if (isCurrent()) turnAway(receiver, { type: "denied", reason: "link" });
      return;
    }
    if (!isCurrent()) return;
    if (locked) {
      turnAway(receiver, { type: "denied", reason: "locked" });
      return;
    }

    const required = passwordKey;
    if (required) {
      const correct = proof.password !== undefined && (await checkProof(await required, "password", transcript, proof.password));
      if (!isCurrent()) return;
      if (!correct) {
        if (proof.password !== undefined) wrongPasswords++;
        if (wrongPasswords >= MAX_PASSWORD_ATTEMPTS) {
          lock();
        } else {
          sendMessage(receiver.channel, {
            type: "denied",
            reason: "password",
            attemptsLeft: MAX_PASSWORD_ATTEMPTS - wrongPasswords,
          });
          emit();
        }
        return;
      }
    }

    if (totalSize > RELAY_LIMIT_BYTES) {
      const route = (await connectionRoute(receiver.peer).catch(() => null)) ?? receiver.route;
      if (!isCurrent()) return;
      if (route === "relay") {
        refuseRelay(receiver);
        return;
      }
    }

    const reply = await prove(key, "sender", transcript);
    if (!isCurrent()) return;
    receiver.verified = true;
    sendMessage(receiver.channel, { type: "accepted", key: reply });
    sendFileList(receiver.channel, source.title, entries);
    update(receiver, { number: receiver.number ?? nextNumber++, status: { state: "ready" } });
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
    const channel = peer.createDataChannel("file", { ordered: true });
    channel.binaryType = "arraybuffer";
    const receiver: Receiver = {
      id,
      number: existing?.number ?? null,
      device: existing?.device ?? null,
      route: null,
      unstable: false,
      status: { state: "connecting" },
      peer,
      channel,
      connection,
      restarted: false,
      verified: false,
      removed: false,
      claimedDevice: null,
      stopWatching: () => {},
    };
    receivers.set(id, receiver);
    emit();

    const acks = createAckTracker(channel);
    let started = false;
    let checking = false;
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
        else if (state === "sending") {
          reportOutcome(receiver, "dropped");
          fail(receiver, "The connection dropped. They can reload the link to try again.");
        } else if (neverConnected) {
          reportOutcome(receiver, "failed");
          fail(receiver, "Couldn't connect to this person. Their network may be blocking it.");
        }
        else remove(receiver);
      },
    });

    channel.addEventListener("open", () => {
      if (locked) {
        turnAway(receiver, { type: "denied", reason: "locked" });
        return;
      }
      sendMessage(channel, { type: "hello", password: passwordKey !== null });
      update(receiver, { status: { state: "checking" } });
    });

    channel.addEventListener("message", ({ data }) => {
      if (receivers.get(id) !== receiver || typeof data !== "string") return;
      const message = parseChannelMessage(data);
      if (message?.type === "proof") {
        if (message.device && !receiver.device) update(receiver, { device: message.device });
        if (receiver.verified || checking) return;
        checking = true;
        accept(receiver, message)
          .catch(() => fail(receiver, "Couldn't check this person's link."))
          .finally(() => {
            checking = false;
          });
        return;
      }
      if (!receiver.verified) return;
      if (message?.type === "ack") {
        acks.update(message.received);
      } else if (message?.type === "start" && !started) {
        started = true;
        const report = createProgressReporter(totalSize, (progress) =>
          update(receiver, { status: { state: "sending", progress } }),
        );
        sendFiles(channel, source.files, chunkSize(peer), acks, report, () => receiver.removed)
          .then((result) => {
            sentHash = result;
          })
          .catch(() => {
            if (receiver.removed || receiver.status.state !== "sending") return;
            reportOutcome(receiver, "dropped");
            fail(receiver, "The transfer was interrupted.");
          });
      } else if (message?.type === "received" && sentHash) {
        if (message.verified) hash = sentHash;
        update(receiver, { unstable: false, status: { state: "delivered", verified: message.verified } });
        reportOutcome(receiver, "delivered");
      }
    });

    sendOffer(peer, connection, send).catch(() => fail(receiver, "Couldn't start the connection."));
  };

  const signal = connectSignal(
    roomId,
    { role: "sender", token: randomId(), check, reconnect: true },
    {
      onState(state) {
        link = state;
        if (state === "open") opened = true;
        if (state === "open") error = null;
        emit();
      },
      onMessage(message) {
        switch (message.type) {
          case "welcome": {
            iceServers = message.iceServers?.length ? message.iceServers : (iceServers ?? []);
            const ids = [...(message.receivers ?? []), ...waiting];
            waiting = [];
            for (const id of ids) connect(id);
            break;
          }
          case "peer-joined":
            if (message.iceServers?.length) iceServers = message.iceServers;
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
              if (message.type === "description") receiver.claimedDevice ??= parseDevice(message.device);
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
            ? "rate-limited"
            : code === CLOSE_CODES.checkFailed && !opened
              ? "check-failed"
              : "closed";
        emit();
      },
    },
  );

  return {
    setPassword(password) {
      passwordKey = password ? derivePasswordKey(linkKey, password) : null;
      emit();
    },
    remove(id) {
      const receiver = receivers.get(id);
      if (receiver) kickOut(receiver);
    },
    stop() {
      stopped = true;
      for (const receiver of receivers.values()) disconnect(receiver);
      signal.close();
    },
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
  cancelled: () => boolean,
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
        if (cancelled()) throw new Error("Removed");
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

function flushed(channel: RTCDataChannel, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const check = () => {
      if (channel.bufferedAmount === 0 || channel.readyState !== "open" || Date.now() >= deadline) resolve();
      else setTimeout(check, 100);
    };
    check();
  });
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
