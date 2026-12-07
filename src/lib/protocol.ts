import { type Device, parseDevice } from "./device";

export const SMALL_CHUNK_BYTES = 16 * 1024;
export const LARGE_CHUNK_BYTES = 64 * 1024;
export const ACK_EVERY_BYTES = 1024 * 1024;
export const UNACKED_WINDOW_BYTES = 16 * 1024 * 1024;
export const MAX_FILES = 10_000;

const MAX_PATH_LENGTH = 1024;
const MAX_TITLE_LENGTH = 255;
const FILE_BATCH_JSON_BYTES = 12 * 1024;

export type FileEntry = { path: string; size: number; mime: string; modified: number };

export type Denial =
  | { type: "denied"; reason: "link" | "locked" | "removed" | "relay" }
  | { type: "denied"; reason: "password"; attemptsLeft: number };

export type ChannelMessage =
  | { type: "hello"; password: boolean }
  | { type: "proof"; key: string; password?: string; device?: Device }
  | { type: "accepted"; key: string }
  | Denial
  | { type: "meta"; title: string; count: number; totalSize: number }
  | { type: "files"; files: FileEntry[] }
  | { type: "start" }
  | { type: "ack"; received: number }
  | { type: "end"; sha256: string }
  | { type: "received"; verified: boolean };

const SHA256_HEX = /^[0-9a-f]{64}$/;
const PROOF = /^[A-Za-z0-9_-]{43}$/;

function isProof(value: unknown): value is string {
  return typeof value === "string" && PROOF.test(value);
}

function isByteCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isShortString(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max;
}

function parseFileEntry(value: unknown): FileEntry | null {
  if (typeof value !== "object" || value === null) return null;
  const { path, size, mime, modified } = value as Record<string, unknown>;
  if (!isShortString(path, MAX_PATH_LENGTH) || !isByteCount(size) || !isShortString(mime, 255)) return null;
  return { path, size, mime, modified: typeof modified === "number" && Number.isFinite(modified) ? modified : 0 };
}

export function parseChannelMessage(data: string): ChannelMessage | null {
  let message;
  try {
    message = JSON.parse(data);
  } catch {
    return null;
  }

  switch (message?.type) {
    case "hello":
      return typeof message.password === "boolean" ? { type: "hello", password: message.password } : null;
    case "proof": {
      if (!isProof(message.key)) return null;
      const device = parseDevice(message.device) ?? undefined;
      if (message.password === undefined) return { type: "proof", key: message.key, device };
      return isProof(message.password) ? { type: "proof", key: message.key, password: message.password, device } : null;
    }
    case "accepted":
      return isProof(message.key) ? { type: "accepted", key: message.key } : null;
    case "denied":
      if (
        message.reason === "link" ||
        message.reason === "locked" ||
        message.reason === "removed" ||
        message.reason === "relay"
      ) {
        return { type: "denied", reason: message.reason };
      }
      return message.reason === "password" && Number.isSafeInteger(message.attemptsLeft) && message.attemptsLeft >= 0
        ? { type: "denied", reason: "password", attemptsLeft: message.attemptsLeft }
        : null;
    case "meta":
      if (
        isShortString(message.title, MAX_TITLE_LENGTH) &&
        Number.isSafeInteger(message.count) &&
        message.count >= 1 &&
        message.count <= MAX_FILES &&
        isByteCount(message.totalSize)
      ) {
        return { type: "meta", title: message.title, count: message.count, totalSize: message.totalSize };
      }
      return null;
    case "files": {
      if (!Array.isArray(message.files)) return null;
      const files = message.files.map(parseFileEntry);
      return files.every((file: FileEntry | null) => file !== null) ? { type: "files", files } : null;
    }
    case "start":
      return { type: "start" };
    case "ack":
      return isByteCount(message.received) ? { type: "ack", received: message.received } : null;
    case "end":
      return typeof message.sha256 === "string" && SHA256_HEX.test(message.sha256)
        ? { type: "end", sha256: message.sha256 }
        : null;
    case "received":
      return typeof message.verified === "boolean"
        ? { type: "received", verified: message.verified }
        : null;
    default:
      return null;
  }
}

export function sendMessage(channel: RTCDataChannel, message: ChannelMessage) {
  channel.send(JSON.stringify(message));
}

export function sendFileList(channel: RTCDataChannel, title: string, files: FileEntry[]) {
  const totalSize = files.reduce((sum, file) => sum + file.size, 0);
  sendMessage(channel, { type: "meta", title, count: files.length, totalSize });

  let batch: FileEntry[] = [];
  let batchBytes = 0;
  for (const file of files) {
    const bytes = JSON.stringify(file).length;
    if (batch.length > 0 && batchBytes + bytes > FILE_BATCH_JSON_BYTES) {
      sendMessage(channel, { type: "files", files: batch });
      batch = [];
      batchBytes = 0;
    }
    batch.push(file);
    batchBytes += bytes;
  }
  if (batch.length > 0) sendMessage(channel, { type: "files", files: batch });
}

const UNSAFE_CHARACTERS = /[\u0000-\u001f\u007f<>:"|?*\\]/g;

export function safePaths(files: FileEntry[]): string[] {
  const used = new Set<string>();
  return files.map((file, index) => {
    const segments = file.path
      .split(/[/\\]+/)
      .map((segment) => segment.replace(UNSAFE_CHARACTERS, "_").trim())
      .filter((segment) => segment !== "" && segment !== "." && segment !== "..");
    let path = segments.join("/") || `file-${index + 1}`;
    if (used.has(path.toLowerCase())) {
      const dot = path.lastIndexOf(".");
      const slash = path.lastIndexOf("/");
      const [stem, extension] = dot > slash + 1 ? [path.slice(0, dot), path.slice(dot)] : [path, ""];
      let copy = 2;
      while (used.has(`${stem} (${copy})${extension}`.toLowerCase())) copy++;
      path = `${stem} (${copy})${extension}`;
    }
    used.add(path.toLowerCase());
    return path;
  });
}

export function safeTitle(title: string): string {
  return title.replace(UNSAFE_CHARACTERS, "_").replace(/[/]/g, "_").trim() || "Beam files";
}
