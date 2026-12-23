export function shareVisitorIp(headers: Headers, cloudflare: boolean): string | null {
  const value = cloudflare
    ? headers.get("cf-connecting-ip")
    : process.env.TRUST_SHARE_PROXY === "true" ? headers.get("x-real-ip") : null;
  const ip = value?.trim();
  if (!ip || ip.length > 45) return null;

  if (!ip.includes(":")) {
    const parts = ip.split(".");
    return parts.length === 4 && parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255) ? ip : null;
  }

  if (!/^[\da-f:.]+$/i.test(ip)) return null;
  try {
    const canonical = new URL(`http://[${ip}]`).hostname.slice(1, -1);
    const mapped = /^::ffff:([\da-f]+):([\da-f]+)$/.exec(canonical);
    if (!mapped) return canonical;
    const high = Number.parseInt(mapped[1], 16);
    const low = Number.parseInt(mapped[2], 16);
    return [high >> 8, high & 255, low >> 8, low & 255].join(".");
  } catch {
    return null;
  }
}
