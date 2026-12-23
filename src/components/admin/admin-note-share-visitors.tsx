"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { noteLinkVisitLabel, type NoteLinkSummary, type NoteLinkVisitorPage } from "@/lib/notes";
import { api } from "@/lib/utils";
import { AdminPagination } from "./admin-pagination";

function VisitorList({ noteId, linkId, regionId }: { noteId: number; linkId: number; regionId: string }) {
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<NoteLinkVisitorPage | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    api<NoteLinkVisitorPage>(`admin/notes/${noteId}/shares/${linkId}/visitors?page=${page}`, { signal: controller.signal })
      .then((value) => { if (!controller.signal.aborted) setResult(value); })
      .catch((err) => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "访问 IP 加载失败"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [noteId, linkId, page, retry]);

  return <div id={regionId} className="share-visitor-details" role="region" aria-label="访问 IP 明细" aria-busy={loading}>
    {error ? <div className="admin-list-error" role="alert">
      <span>{error}</span><Button type="button" variant="ghost" size="sm" onClick={() => {
        setError(""); setLoading(true); setRetry((value) => value + 1);
      }}>重试</Button>
    </div> : result ? <>
      {result.items.length === 0 ? <p>暂无可识别的访问 IP</p> : <>
        <ul className="share-visitor-list">
          {result.items.map(({ ip, visitCount, firstSeenAt, lastSeenAt }) => <li key={ip}>
            <code>{ip}</code><span>{visitCount.toLocaleString("zh-CN")} 次</span>
            <span>首次 <time dateTime={new Date(firstSeenAt).toISOString()}>{new Date(firstSeenAt).toLocaleString("zh-CN")}</time></span>
            <span>最近 <time dateTime={new Date(lastSeenAt).toISOString()}>{new Date(lastSeenAt).toLocaleString("zh-CN")}</time></span>
          </li>)}
        </ul>
        {result.total > result.pageSize && <AdminPagination {...result} disabled={loading} onPageChange={(nextPage) => {
          setLoading(true); setPage(nextPage);
        }} />}
      </>}
    </> : <p role="status">正在加载访问 IP…</p>}
    {result && result.visitCount > 0 && result.total === 0 && <p>当前浏览记录未包含可信来源提供的 IP。</p>}
  </div>;
}

export function AdminNoteShareVisitors({ noteId, link }: { noteId: number; link: NoteLinkSummary }) {
  const [open, setOpen] = useState(false);
  const regionId = `share-visitors-${link.id}`;
  return <div className="share-link-traffic">
    <span>{noteLinkVisitLabel(link)}</span>
    <button type="button" className="admin-note-share-link" aria-expanded={open} aria-controls={open ? regionId : undefined}
      aria-label={`${open ? "收起" : "查看"} /share/${link.token} 的访问 IP`} onClick={() => setOpen((value) => !value)}>
      {open ? "收起访问 IP" : "查看访问 IP"}
    </button>
    {open && <VisitorList noteId={noteId} linkId={link.id} regionId={regionId} />}
  </div>;
}
