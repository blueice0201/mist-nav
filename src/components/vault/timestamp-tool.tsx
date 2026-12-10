import { Temporal } from "@js-temporal/polyfill";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchSelect } from "@/components/ui/search-select";
import { formatTimestamp, parseDateTime, parseTimestamp, type TimestampUnit } from "@/lib/timestamp";
import { ToolError } from "./tool-controls";

const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const commonZones = [
  { value: "local", label: "本地时区", keywords: localZone },
  { value: "UTC", label: "UTC" },
  { value: "Asia/Shanghai", label: "北京时间（Asia/Shanghai）" },
  { value: "Asia/Tokyo", label: "东京（Asia/Tokyo）" },
  { value: "Europe/London", label: "伦敦（Europe/London）" },
  { value: "America/New_York", label: "纽约（America/New_York）" },
];
const zones = [...commonZones, ...(Intl.supportedValuesOf?.("timeZone") ?? [])
  .filter(value => !commonZones.some(zone => zone.value === value))
  .map(value => ({ value, label: value }))];
const units = [
  { value: "auto", label: "自动识别" },
  { value: "seconds", label: "秒" },
  { value: "milliseconds", label: "毫秒" },
];

type Conversion<T> = { value: T; error?: never } | { value?: never; error: string };

function convert<T>(getValue: () => T): Conversion<T> {
  try {
    return { value: getValue() };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "转换失败，请检查输入。" };
  }
}

function TimestampClock({ now }: { now: number }) {
  const second = Math.floor(now / 1000);
  return <section className="timestamp-clock" aria-labelledby="timestamp-clock-heading">
    <h2 id="timestamp-clock-heading">当前时间</h2>
    <dl className="timestamp-values">
      <div><dt>本地时间</dt><dd>{formatTimestamp(second * 1000, localZone)}</dd></div>
      <div><dt>时间戳（秒）</dt><dd>{second}</dd></div>
      <div><dt>时间戳（毫秒）</dt><dd>{now}</dd></div>
      <div><dt>UTC 时间</dt><dd>{formatTimestamp(second * 1000, "UTC")}</dd></div>
    </dl>
  </section>;
}

export default function TimestampTool() {
  const [now, setNow] = useState(() => Date.now());
  const [zone, setZone] = useState("local");
  const [timestamp, setTimestamp] = useState("");
  const [unit, setUnit] = useState<TimestampUnit>("auto");
  const [dateTime, setDateTime] = useState("");
  const [dateResult, setDateResult] = useState<Conversion<string> | null>(null);
  const [timestampResult, setTimestampResult] = useState<Conversion<number> | null>(null);
  const timeZone = zone === "local" ? localZone : zone;
  const currentYear = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(timeZone).year;
  const timestampValue = timestampResult?.value;

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  function changeTimestamp(value: string, nextUnit = unit) {
    setTimestamp(value);
    setUnit(nextUnit);
    setDateResult(null);
  }

  function changeDateTime(value: string) {
    setDateTime(value);
    setTimestampResult(null);
  }

  return <>
    <TimestampClock now={now} />
    <div className="tool-option timestamp-zone">
      <span>时区</span>
      <SearchSelect label="时区" value={zone} options={zones} searchPlaceholder="搜索时区…" onValueChange={value => {
        if (value === zone) return;
        setZone(value);
        setDateResult(null);
        setTimestampResult(null);
      }} />
    </div>
    <div className="timestamp-converters">
      <form className="timestamp-converter" aria-labelledby="timestamp-to-date-heading" onSubmit={event => {
        event.preventDefault();
        setDateResult(convert(() => formatTimestamp(parseTimestamp(timestamp, unit), timeZone, true)));
      }}>
        <h2 id="timestamp-to-date-heading">时间戳转日期</h2>
        <div className="timestamp-fields">
          <label>时间戳
            <Input value={timestamp} onChange={event => changeTimestamp(event.target.value)} placeholder="输入秒或毫秒时间戳" autoComplete="off" />
          </label>
          <div className="tool-option timestamp-unit">
            <span>单位</span>
            <SearchSelect label="时间戳单位" value={unit} options={units} searchable={false} onValueChange={value => changeTimestamp(timestamp, value as TimestampUnit)} contentClassName="tool-option-menu" />
          </div>
        </div>
        <p className="tool-help">自动识别时，绝对值达到 100 亿按毫秒处理。</p>
        <div className="tool-actions" role="group" aria-label="时间戳示例">
          <Button size="sm" variant="outline" type="button" onClick={() => changeTimestamp(String(Date.now()), "milliseconds")}>当前时间</Button>
          <Button size="sm" variant="outline" type="button" onClick={() => changeTimestamp("0", "seconds")}>Unix 纪元</Button>
          <Button size="sm" variant="outline" type="button" onClick={() => changeTimestamp("946684800", "seconds")}>2000 年</Button>
          <Button size="sm" variant="outline" type="button" onClick={() => changeTimestamp("1234567890", "seconds")}>经典时间戳</Button>
        </div>
        <Button size="sm" type="submit">转换为日期</Button>
        <ToolError message={dateResult?.error ?? ""} />
        <output className="timestamp-result" aria-label="日期转换结果">
          {dateResult?.value ? <code>{dateResult.value}</code> : <span className="tool-help">转换后的日期将在此显示…</span>}
        </output>
      </form>
      <form className="timestamp-converter" aria-labelledby="date-to-timestamp-heading" onSubmit={event => {
        event.preventDefault();
        setTimestampResult(convert(() => parseDateTime(dateTime, timeZone)));
      }}>
        <h2 id="date-to-timestamp-heading">日期转时间戳</h2>
        <label>日期时间
          <Input value={dateTime} onChange={event => changeDateTime(event.target.value)} placeholder="YYYY-MM-DD HH:mm:ss" autoComplete="off" />
        </label>
        <p className="tool-help">未注明 UTC 偏移量时，按所选时区转换。</p>
        <div className="tool-actions" role="group" aria-label="日期时间示例">
          <Button size="sm" variant="outline" type="button" onClick={() => changeDateTime(formatTimestamp(Date.now(), timeZone, true))}>当前时间</Button>
          <Button size="sm" variant="outline" type="button" onClick={() => changeDateTime("2000-01-01 00:00:00")}>2000 年</Button>
          <Button size="sm" variant="outline" type="button" onClick={() => changeDateTime(formatTimestamp(0, timeZone, true))}>Unix 纪元</Button>
          <Button size="sm" variant="outline" type="button" onClick={() => changeDateTime(`${currentYear}-12-31 23:59:59`)}>{currentYear}年末</Button>
        </div>
        <Button size="sm" type="submit">转换为时间戳</Button>
        <ToolError message={timestampResult?.error ?? ""} />
        <div className="timestamp-result" aria-live="polite">
          {timestampValue != null ? <dl className="timestamp-values">
            <div><dt>时间戳（秒）</dt><dd>{Math.floor(timestampValue / 1000)}</dd></div>
            <div><dt>时间戳（毫秒）</dt><dd>{timestampValue}</dd></div>
          </dl> : <span className="tool-help">转换后的时间戳将在此显示…</span>}
        </div>
      </form>
    </div>
  </>;
}
