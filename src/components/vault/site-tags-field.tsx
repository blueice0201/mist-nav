"use client";

import { useId, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MAX_SITE_TAGS, MAX_SITE_TAG_LENGTH, siteTagInput } from "@/lib/site-tags";

export type SiteTagsDraft = { tags: string[]; draft: string };

export function collectSiteTags({ tags, draft }: SiteTagsDraft) {
  return draft.trim() ? [...tags, draft] : tags;
}

export function SiteTagsField({ value, onChange, disabled }: { value: SiteTagsDraft; onChange: (value: SiteTagsDraft) => void; disabled: boolean }) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const { tags, draft } = value;
  const atLimit = tags.length >= MAX_SITE_TAGS;

  function addTag() {
    if (disabled || atLimit || !draft.trim()) return;
    const parsed = siteTagInput.safeParse(draft);
    if (!parsed.success) { setError(parsed.error.issues[0].message); return; }
    if (tags.some((tag) => tag.toLowerCase() === parsed.data.toLowerCase())) {
      setError("这个标签已添加");
      inputRef.current?.focus();
      return;
    }
    onChange({ tags: [...tags, parsed.data], draft: "" });
    setError("");
    inputRef.current?.focus();
  }

  return <div className="field site-tags-field">
    <div className="site-tags-field-heading"><label htmlFor={id}>标签 <span className="optional">可选</span></label><span role="status" aria-label={`已添加 ${tags.length} 个标签，最多 ${MAX_SITE_TAGS} 个`}>{tags.length}/{MAX_SITE_TAGS}</span></div>
    {tags.length > 0 && <ul className="site-tags site-tags-edit" aria-label="已添加的标签">
      {tags.map((tag) => <li key={tag} className="site-tag-chip"><span>{tag}</span>
        <button type="button" disabled={disabled} aria-label={`移除标签 ${tag}`} onClick={() => {
          onChange({ tags: tags.filter((item) => item !== tag), draft });
          setError("");
          inputRef.current?.focus();
        }}><X size={12} aria-hidden="true" /></button>
      </li>)}
    </ul>}
    <div className="site-tags-entry">
      <Input ref={inputRef} id={id} value={draft} disabled={disabled} readOnly={atLimit} maxLength={MAX_SITE_TAG_LENGTH}
        placeholder={atLimit ? "移除一个标签后可继续添加" : "例如：开发工具"} aria-invalid={!!error} aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`}
        onChange={(event) => { setError(""); onChange({ tags, draft: event.target.value }); }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          addTag();
        }} />
      <Button type="button" variant="secondary" disabled={disabled || atLimit || !draft.trim()} onClick={addTag}><Plus size={14} aria-hidden="true" />添加</Button>
    </div>
    <p id={`${id}-hint`} className="field-help">按回车添加，每个标签最多 {MAX_SITE_TAG_LENGTH} 字。</p>
    {error && <p id={`${id}-error`} className="form-error" role="alert">{error}</p>}
  </div>;
}
