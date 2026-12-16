"use client";

import { useEffect, useRef, useState } from "react";
import { Tooltip } from "@/components/ui/tooltip";
import { visibleSiteTagCount } from "@/lib/site-tags";

function TagChip({ tag }: { tag: string }) {
  return <span className="site-tag-chip"><span>{tag}</span></span>;
}

export function CompactSiteTags({ tags }: { tags: string[] }) {
  const slotRef = useRef<HTMLSpanElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(0);

  useEffect(() => {
    const slot = slotRef.current;
    const measure = measureRef.current;
    if (!slot || !measure) return;
    const children = Array.from(measure.children);
    const counter = children.pop();
    if (!counter) return;

    const observer = new ResizeObserver(() => {
      const width = (element: Element) => element.getBoundingClientRect().width;
      setVisible(visibleSiteTagCount(children.map(width), width(slot), parseFloat(getComputedStyle(measure).columnGap), width(counter)));
    });
    observer.observe(slot);
    children.forEach((child) => observer.observe(child));
    observer.observe(counter);
    return () => observer.disconnect();
  }, [tags]);

  const remaining = tags.length - visible;
  return <span className="site-card-tag-slot" ref={slotRef} aria-hidden="true">
    <Tooltip content={`标签：${tags.join("、")}`}>
      <span className="site-tags-compact">
        {tags.slice(0, visible).map((tag) => <TagChip key={tag} tag={tag} />)}
        {remaining > 0 && <span className="site-tag-more">+{remaining}</span>}
      </span>
    </Tooltip>
    {/* Measure at natural widths, without letting hidden tags affect the layout. */}
    <span className="site-tags-compact site-tags-measure" ref={measureRef}>
      {tags.map((tag) => <TagChip key={tag} tag={tag} />)}
      <span className="site-tag-more">+{tags.length}</span>
    </span>
  </span>;
}

export function SiteTags({ tags }: { tags: string[] }) {
  if (tags.length === 0) return null;
  return <ul className="site-tags site-tags-detail" role="list" aria-label="站点标签">
    {tags.map((tag) => <li key={tag} className="site-tag-chip"><span>{tag}</span></li>)}
  </ul>;
}
