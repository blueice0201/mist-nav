import { probeHttp } from "../monitor-http";

function isIpLiteral(host: string) {
  if (host.includes(":")) return true;
  const parts = host.split(".");
  return parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

export function assertCloudflareMonitorHost(hostname: string) {
  const host = hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("目标为本机或本地域名");
  }
  if (isIpLiteral(host)) throw new Error("Cloudflare 检测不接受 IP 字面量");
}

export async function probeCloudflareSite(value: string) {
  await probeHttp(value, async (url) => {
    assertCloudflareMonitorHost(url.hostname);
    const response = await fetch(url, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
      headers: { "User-Agent": "Mist-Monitor/1.0", Accept: "*/*" },
    });
    await response.body?.cancel();
    return { code: response.status, location: response.headers.get("location") ?? undefined };
  });
}
