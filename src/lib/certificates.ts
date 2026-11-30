import type { CertificateStatus } from "./types";

export const CERTIFICATE_EXPIRY_WARNING_MS = 7 * 86400000;

export function certificateStatus(expiresAt: number, checkError = "", now = Date.now()): CertificateStatus {
  if (checkError || expiresAt <= now) return 0;
  return expiresAt - now <= CERTIFICATE_EXPIRY_WARNING_MS ? 2 : 1;
}
