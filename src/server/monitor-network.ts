import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { checkServerIdentity, connect } from "node:tls";
import { certificateInput } from "../lib/validation";
import { probeHttp } from "./monitor-http";
import { certificateStatus } from "../lib/certificates";
import type { CertificateStatus } from "../lib/types";

const blocked = new BlockList();
for (const [address, prefix] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const) blocked.addSubnet(address, prefix);
blocked.addSubnet("2001:db8::", 32, "ipv6");
blocked.addSubnet("2001::", 32, "ipv6");
blocked.addSubnet("2002::", 16, "ipv6");
export function isPublicAddress(address: string) {
  if (isIP(address) === 4) return !blocked.check(address, "ipv4");
  // Restrict IPv6 to global unicast; mapped/private/tunnel forms cannot bypass IPv4 checks.
  return isIP(address) === 6 && /^[23][0-9a-f]{3}:/i.test(address) && !blocked.check(address, "ipv6");
}
async function target(url: URL) {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const addresses = await Promise.race([
    isIP(hostname) ? Promise.resolve([{ address: hostname, family: isIP(hostname) }]) : lookup(hostname, { all: true }),
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("DNS 查询超时")), 5000); }),
  ]).finally(() => clearTimeout(timer));
  if (!addresses.length) throw new Error("域名没有可用地址");
  if (process.env.MONITOR_ALLOW_PRIVATE_NETWORK !== "true" && addresses.some(({ address }) => !isPublicAddress(address))) throw new Error("目标为内网或保留地址；内网站点需在服务器启用 MONITOR_ALLOW_PRIVATE_NETWORK");
  return { hostname, address: addresses[0].address };
}
async function openMonitoredUrl(url: URL) {
  const { hostname, address } = await target(url);
  return new Promise<{ code: number; location?: string | string[] }>((resolve, reject) => {
    const request = (url.protocol === "https:" ? httpsRequest : httpRequest)({
      protocol: url.protocol, hostname: address, port: url.port || undefined, servername: isIP(hostname) ? undefined : hostname,
      path: `${url.pathname}${url.search}`, method: "GET", headers: { Host: url.host, "User-Agent": "Mist-Monitor/1.0", Accept: "*/*" },
      signal: AbortSignal.timeout(10000), agent: false,
      // Verify the original hostname even though the connection is pinned to a vetted IP.
      checkServerIdentity: (_, cert) => checkServerIdentity(hostname, cert),
    }, (response) => {
      const result = { code: response.statusCode || 0, location: response.headers.location };
      response.destroy(); resolve(result);
    });
    request.on("error", reject); request.end();
  });
}
export async function probeSite(value: string) {
  await probeHttp(value, openMonitoredUrl);
}
export type CertificateProbe = { issuer: string; validFrom: number; expiresAt: number; fingerprint: string; status: CertificateStatus; checkError: string };
export async function probeCertificate(value: string): Promise<CertificateProbe> {
  const url = new URL(certificateInput.shape.url.parse(value));
  const { hostname, address } = await target(url);
  return new Promise((resolve, reject) => {
    const socket = connect({ host: address, port: Number(url.port || 443), servername: isIP(hostname) ? undefined : hostname, rejectUnauthorized: false });
    const timer = setTimeout(() => socket.destroy(new Error("TLS 连接超时")), 10000);
    socket.once("close", () => clearTimeout(timer)); socket.once("error", reject);
    socket.once("secureConnect", () => {
      try {
        const cert = socket.getPeerCertificate();
        const validFrom = Date.parse(cert.valid_from); const expiresAt = Date.parse(cert.valid_to);
        if (!Number.isFinite(validFrom) || !Number.isFinite(expiresAt) || !cert.fingerprint256) throw new Error("服务器未提供有效证书");
        const now = Date.now();
        const checkError = expiresAt <= now ? "证书已过期" : validFrom > now ? "证书尚未生效" : checkServerIdentity(hostname, cert)?.message || (!socket.authorized ? String(socket.authorizationError || "证书链验证失败") : "");
        resolve({ issuer: String(cert.issuer?.O || cert.issuer?.CN || ""), validFrom, expiresAt, fingerprint: cert.fingerprint256, status: certificateStatus(expiresAt, checkError, now), checkError });
      } catch (error) { reject(error); }
      finally { socket.destroy(); }
    });
  });
}
