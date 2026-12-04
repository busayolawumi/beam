import { fromBase64Url, toBase64Url } from "./files";

const LINK_KEY_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const PASSWORD_ITERATIONS = 210_000;
const HMAC = { name: "HMAC", hash: "SHA-256" } as const;

export const MAX_PASSWORD_ATTEMPTS = 5;

export type LinkKey = Uint8Array<ArrayBuffer>;

type ProofKind = "sender" | "receiver" | "password";

export function newLinkKey(): { key: LinkKey; text: string } {
  const key = crypto.getRandomValues(new Uint8Array(16));
  return { key, text: toBase64Url(key) };
}

export function isLinkKey(text: string): boolean {
  return LINK_KEY_PATTERN.test(text);
}

export function parseLinkKey(text: string): LinkKey | null {
  return isLinkKey(text) ? fromBase64Url(text) : null;
}

export function importLinkKey(key: LinkKey): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", key, HMAC, false, ["sign", "verify"]);
}

export async function derivePasswordKey(key: LinkKey, password: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password.normalize("NFC")),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: key, iterations: PASSWORD_ITERATIONS, hash: "SHA-256" },
    material,
    { ...HMAC, length: 256 },
    false,
    ["sign", "verify"],
  );
}

function fingerprints(description: RTCSessionDescription | null): string | null {
  if (!description) return null;
  const found = Array.from(
    description.sdp.matchAll(/^a=fingerprint:(\S+) ([0-9A-Fa-f:]+)\s*$/gm),
    ([, algorithm, value]) => `${algorithm.toLowerCase()} ${value.toUpperCase()}`,
  );
  return found.length > 0 ? Array.from(new Set(found)).sort().join(",") : null;
}

export function transcriptOf(peer: RTCPeerConnection, side: "sender" | "receiver"): string | null {
  const local = fingerprints(peer.currentLocalDescription ?? peer.localDescription);
  const remote = fingerprints(peer.currentRemoteDescription ?? peer.remoteDescription);
  if (!local || !remote) return null;
  const [sender, receiver] = side === "sender" ? [local, remote] : [remote, local];
  return `sender=${sender};receiver=${receiver}`;
}

function proofInput(kind: ProofKind, transcript: string) {
  return new TextEncoder().encode(`beam-v1|${kind}|${transcript}`);
}

export async function prove(key: CryptoKey, kind: ProofKind, transcript: string): Promise<string> {
  const signature = await crypto.subtle.sign(HMAC, key, proofInput(kind, transcript));
  return toBase64Url(new Uint8Array(signature));
}

export function checkProof(key: CryptoKey, kind: ProofKind, transcript: string, proof: string): Promise<boolean> {
  return crypto.subtle.verify(HMAC, key, fromBase64Url(proof), proofInput(kind, transcript));
}
