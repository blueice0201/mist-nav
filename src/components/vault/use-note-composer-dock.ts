import { useEffect, useState, type RefObject } from "react";

function motionAllowed() {
  return !window.matchMedia("(prefers-reduced-motion: reduce)").matches &&
    !document.querySelector('[data-motion="off"]');
}

// Animate a decorative surface instead of moving the live form out of the scroll flow.
function shrinkComposer(from: DOMRect, to: DOMRect, viewport: DOMRect) {
  const ghost = document.createElement("div");
  ghost.className = "notes-compose-flight";
  ghost.setAttribute("aria-hidden", "true");
  const top = Math.max(viewport.top + 4, from.top);
  const height = Math.min(from.height, viewport.bottom - top);
  if (height < 1) return undefined;
  Object.assign(ghost.style, { left: `${from.left}px`, top: `${top}px`, width: `${from.width}px`, height: `${height}px` });
  document.body.append(ghost);
  const animation = ghost.animate([
    { transform: "none", opacity: .85 },
    { transform: `translate(${to.left - from.left}px, ${to.top - top}px) scale(${to.width / from.width}, ${to.height / height})`, opacity: .15 },
  ], { duration: 320, easing: "cubic-bezier(.25,.7,.25,1)", fill: "both" });
  animation.onfinish = () => ghost.remove();
  return () => { animation.cancel(); ghost.remove(); };
}

export function useNoteComposerDock(enabled: boolean, scrollRef: RefObject<HTMLDivElement | null>,
  slotRef: RefObject<HTMLDivElement | null>, launcherRef: RefObject<HTMLButtonElement | null>) {
  const [docked, setDocked] = useState(false);
  useEffect(() => {
    const scroll = scrollRef.current;
    const slot = slotRef.current;
    const launcher = launcherRef.current;
    if (!enabled || !scroll || !slot || !launcher) return;
    let frame = 0;
    let previous: boolean | undefined;
    let cancelFlight: (() => void) | undefined;
    const update = () => {
      frame = 0;
      const viewport = scroll.getBoundingClientRect();
      const rect = slot.getBoundingClientRect();
      const next = launcher.offsetWidth > 0 && rect.height > 0 && scroll.scrollTop > 0 && rect.bottom <= viewport.top + 1;
      if (next === previous) return;
      cancelFlight?.();
      if (next && previous === false && motionAllowed()) cancelFlight = shrinkComposer(rect, launcher.getBoundingClientRect(), viewport);
      previous = next;
      setDocked(next);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const resize = new ResizeObserver(schedule);
    resize.observe(scroll); resize.observe(slot); resize.observe(launcher);
    scroll.addEventListener("scroll", schedule, { passive: true });
    schedule();
    return () => {
      cancelAnimationFrame(frame); cancelFlight?.(); resize.disconnect();
      scroll.removeEventListener("scroll", schedule);
    };
  }, [enabled, scrollRef, slotRef, launcherRef]);

  return enabled && docked;
}
