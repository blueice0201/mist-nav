export function sessionCookieHeader(response: Response) {
  const header = response.headers.getSetCookie().find(value => value.startsWith("mist_session="));
  if (!header || !header.split(";", 1)[0].slice("mist_session=".length)) {
    throw new Error(`Missing session cookie after ${new URL(response.url).pathname} (HTTP ${response.status})`);
  }
  return header;
}

export function sessionCookie(response: Response) {
  return sessionCookieHeader(response).split(";", 1)[0];
}
