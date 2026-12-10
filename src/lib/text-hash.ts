import { blake2b, blake2s, md5, sha1, sha256, sha3, sha512 } from "hash-wasm";

export const hashAlgorithms = {
  MD5: md5,
  "SHA-1": sha1,
  "SHA-256": sha256,
  "SHA-512": sha512,
  "SHA3-256": (data: Uint8Array) => sha3(data, 256),
  "SHA3-512": (data: Uint8Array) => sha3(data, 512),
  BLAKE2b: (data: Uint8Array) => blake2b(data, 512),
  BLAKE2s: (data: Uint8Array) => blake2s(data, 256),
};

export type HashAlgorithm = keyof typeof hashAlgorithms;

export function hashText(text: string, algorithm: HashAlgorithm) {
  return hashAlgorithms[algorithm](new TextEncoder().encode(text));
}
