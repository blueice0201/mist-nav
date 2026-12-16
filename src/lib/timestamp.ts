import { Temporal } from "@js-temporal/polyfill";

export type TimestampUnit = "auto" | "seconds" | "milliseconds";

export function parseTimestamp(text: string, unit: TimestampUnit) {
  const input = text.trim();
  if (!/^[+-]?\d+$/.test(input)) throw new Error("请输入整数时间戳。");
  const value = Number(input);
  const seconds = unit === "seconds" || (unit === "auto" && Math.abs(value) < 10_000_000_000);
  const milliseconds = seconds ? value * 1000 : value;
  if (Math.abs(milliseconds) > 8_640_000_000_000_000) throw new Error("时间戳超出日期范围。");
  return milliseconds;
}

export function formatTimestamp(milliseconds: number, timeZone: string, includeOffset = false) {
  return Temporal.Instant.fromEpochMilliseconds(milliseconds).toZonedDateTimeISO(timeZone)
    .toString({ timeZoneName: "never", offset: includeOffset ? "auto" : "never" }).replace("T", " ");
}

export function parseDateTime(text: string, timeZone: string) {
  const value = text.trim().replace(" ", "T");
  const match = /^(?:\d{4}|[+-]\d{6})-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::[0-5]\d(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?)?$/.exec(value);
  if (!match) throw new Error("请输入有效的日期时间，如 2024-12-31 23:59:59。");

  let local: Temporal.PlainDateTime;
  try {
    if (match[1]) return Temporal.Instant.from(value).epochMilliseconds;
    local = Temporal.PlainDateTime.from(value);
  } catch {
    throw new Error("日期或时间无效，请检查后重试。");
  }

  try {
    return local.toZonedDateTime(timeZone, { disambiguation: "reject" }).epochMilliseconds;
  } catch {
    throw new Error("该日期时间在所选时区不存在或有两个对应的时间戳。请调整时间，或在末尾注明 UTC 偏移量。");
  }
}
