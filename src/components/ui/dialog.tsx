"use client";
import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;
export const DialogTitle = DialogPrimitive.Title;
export const DialogDescription = DialogPrimitive.Description;
export function DialogContent({ children, className, overlayClassName, drawer = false, initialFocus = "first-control", entranceKey, onOpenAutoFocus, ...props }: React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & { drawer?: boolean; overlayClassName?: string; initialFocus?: "content" | "first-control"; entranceKey?: string }) {
  const contentRef = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    if (!entranceKey) return;
    const content = contentRef.current;
    const entrance = content?.getAnimations().find((animation) => animation instanceof CSSAnimation && animation.animationName === "glass-dialog-in");
    if (!content || !(entrance?.effect instanceof KeyframeEffect)) return;
    // Reuse the CSS entrance, including its easing and reduced-motion timing.
    // Keep the portal and backdrop mounted; cancel the previous replay on view changes.
    const animation = content.animate(entrance.effect.getKeyframes(), { ...entrance.effect.getTiming(), fill: "none" });
    animation.id = "dialog-view-entrance";
    return () => animation.cancel();
  }, [entranceKey]);
  return <DialogPrimitive.Portal>
    <DialogPrimitive.Overlay className={cn("dialog-overlay", drawer && "dialog-overlay-drawer", overlayClassName)} />
    <DialogPrimitive.Content ref={contentRef} className={cn("dialog-content", drawer && "dialog-drawer", className)} {...props} onOpenAutoFocus={(event) => {
      onOpenAutoFocus?.(event);
      if (event.defaultPrevented) return;
      if (initialFocus === "content") { event.preventDefault(); contentRef.current?.focus(); return; }
      // Keep the initial focus on the content after moving Close into the header.
      const firstControl = contentRef.current?.querySelector<HTMLElement>('button:not(.dialog-close):not(:disabled), input:not([type="hidden"]):not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]:not(.dialog-close)');
      if (firstControl) { event.preventDefault(); firstControl.focus(); }
    }}>
      {children}
    </DialogPrimitive.Content>
  </DialogPrimitive.Portal>;
}
export function DialogHeader({ title, description, icon, action, closeDisabled }: { title: string; description?: string; icon?: React.ReactNode; action?: React.ReactNode; closeDisabled?: boolean }) {
  return <div className="dialog-header"><div className="dialog-title-row">{icon}<DialogTitle>{title}</DialogTitle>{action}<DialogPrimitive.Close className="dialog-close" aria-label="关闭" disabled={closeDisabled}><X size={19} /></DialogPrimitive.Close></div><DialogDescription className={cn(!description && "sr-only")}>{description || title}</DialogDescription></div>;
}
