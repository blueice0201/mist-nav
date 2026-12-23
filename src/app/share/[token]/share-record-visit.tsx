"use client";

import { useEffect, useRef } from "react";

export function ShareRecordVisit({ token, linkId }: { token: string; linkId: number }) {
  const sent = useRef(false);

  useEffect(() => {
    function record() {
      if (sent.current || document.visibilityState !== "visible") return;
      sent.current = true;
      void fetch(`/api/share/${token}/visit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ linkId }),
        keepalive: true,
      }).catch(() => {});
    }

    record();
    document.addEventListener("visibilitychange", record);
    return () => document.removeEventListener("visibilitychange", record);
  }, [token, linkId]);

  return null;
}
