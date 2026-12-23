import { useEffect, useState, type RefObject } from "react";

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
    const update = () => {
      frame = 0;
      const viewport = scroll.getBoundingClientRect();
      const rect = slot.getBoundingClientRect();
      const visible = launcher.offsetWidth > 0 && rect.height > 0;
      // Hysteresis: dock once the composer is fully above the viewport, but only undock after it
      // scrolls back down past a small deadband, so jitter at the boundary can't flicker the launcher.
      const threshold = previous ? viewport.top + 24 : viewport.top + 1;
      const next = visible && scroll.scrollTop > 0 && rect.bottom <= threshold;
      if (next === previous) return;
      previous = next;
      setDocked(next);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const resize = new ResizeObserver(schedule);
    resize.observe(scroll); resize.observe(slot); resize.observe(launcher);
    scroll.addEventListener("scroll", schedule, { passive: true });
    schedule();
    return () => {
      cancelAnimationFrame(frame); resize.disconnect();
      scroll.removeEventListener("scroll", schedule);
    };
  }, [enabled, scrollRef, slotRef, launcherRef]);

  return enabled && docked;
}
