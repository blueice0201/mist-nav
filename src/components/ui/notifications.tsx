"use client";

import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Toaster } from "sonner";

const subscribe = () => () => {};
const getContainer = () => document.body;
const getServerContainer = () => null;

export function Notifications({ dark }: { dark: boolean }) {
  const container = useSyncExternalStore(subscribe, getContainer, getServerContainer);
  if (!container) return null;

  // Escape the app's isolated stacking context so dialog overlays cannot cover toasts.
  // Keep toast controls from triggering the dialog's outside-click handler.
  return createPortal(<div onPointerDown={(event) => event.stopPropagation()}>
    <Toaster position="top-center" theme={dark ? "dark" : "light"} style={{ pointerEvents: "auto" }} toastOptions={{ className: "mist-toast" }} richColors closeButton />
  </div>, container);
}
