"use client";

import { useEffect } from "react";
import { api } from "@/lib/utils";

// ?p= 直达访问时，在客户端写入访问 cookie（附件等后续请求需要），并去掉搜索参数重新加载。
export function ShareAutoVerify({ token, password }: { token: string; password: string }) {
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        await api(`/share/${token}/verify`, { method: "POST", body: JSON.stringify({ password }) });
        if (mounted) window.location.replace(window.location.pathname);
      } catch {}
    })();
    return () => { mounted = false; };
  }, [token, password]);
  return null;
}
