export type UrlCodecAction = "encode" | "decode";
export type UrlCodecMode = "component" | "form";

export function transformUrl(text: string, action: UrlCodecAction, mode: UrlCodecMode) {
  if (action === "decode") {
    return decodeURIComponent(mode === "form" ? text.replaceAll("+", " ") : text);
  }

  if (mode === "form") {
    return new URLSearchParams([["", text]]).toString().slice(1);
  }

  return encodeURIComponent(text);
}

const urlParts = /^(?<prefix>(?:[a-z][a-z\d+.-]*:)?\/\/)?(?<authority>[^/\\?#\s]+)(?<path>\/[^?#]*)?(?<query>\?[^#]*)?(?<fragment>#[\s\S]*)?$/i;

export function transformFullUrl(text: string, action: UrlCodecAction, mode: UrlCodecMode) {
  const match = urlParts.exec(text);
  if (!match?.groups || match[0] !== text) throw new TypeError("Invalid base URL");

  const { prefix = "", authority, path = "", query, fragment } = match.groups;
  // Validate the authority without letting URL normalize its spelling or port.
  const { hostname, username, password } = new URL(`https://${authority}`);
  const isDomainOrAddress = hostname.includes(".") || hostname.startsWith("[") || hostname === "localhost";
  if (!prefix && (!isDomainOrAddress || username || password)) throw new TypeError("Invalid base URL");

  const transformComponent = (value: string) => transformUrl(value, action, "component");
  const transformParameter = (value: string) => transformUrl(value, action, mode);
  const convertedPath = path.split("/").map(transformComponent).join("/");
  const convertedQuery = query ? "?" + query.slice(1).split("&").map(parameter => {
    const equals = parameter.indexOf("=");
    if (equals === -1) return transformParameter(parameter);
    return `${transformParameter(parameter.slice(0, equals))}=${transformParameter(parameter.slice(equals + 1))}`;
  }).join("&") : "";
  const convertedFragment = fragment ? `#${transformComponent(fragment.slice(1))}` : "";

  return `${prefix}${authority}${convertedPath}${convertedQuery}${convertedFragment}`;
}

export function suggestUrlAction(text: string, mode: UrlCodecMode, transform = transformUrl): UrlCodecAction | null {
  if (!text) return null;

  try {
    if (transform(text, "decode", mode) !== text) return "decode";
  } catch {
    // An invalid escape sequence cannot be decoded as a whole.
  }

  return "encode";
}
