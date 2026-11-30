import { httpUrl } from "../lib/validation";

export type HttpHop = { code: number; location?: string | string[] };

function redirectLocation(location: string | string[] | undefined) {
  return Array.isArray(location) ? location[0] : location;
}

export async function probeHttp(value: string, open: (url: URL) => Promise<HttpHop>) {
  let url = new URL(httpUrl.parse(value));
  for (let redirects = 0; redirects <= 5; redirects++) {
    const result = await open(url);
    const location = redirectLocation(result.location);
    if ([301, 302, 303, 307, 308].includes(result.code) && location) {
      url = new URL(httpUrl.parse(new URL(location, url).href));
      continue;
    }
    if (result.code < 200 || result.code >= 400) throw new Error(`HTTP ${result.code}`);
    return;
  }
  throw new Error("重定向次数超过 5 次");
}
