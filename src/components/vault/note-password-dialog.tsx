import { useId, useRef, useState, type FormEvent } from "react";
import { KeyRound, Loader2, LockKeyhole, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SearchSelect } from "@/components/ui/search-select";
import { NOTE_ACCESS_HINT_MAX_LENGTH, NOTE_PASSWORD_MAX_LENGTH, type NoteAccessChanges, type NotePasswordMode } from "@/lib/notes";

type PasswordChoice = "keep" | NotePasswordMode;
type NotePasswordDialogProps = { currentMode: NotePasswordMode | null; trigger: HTMLElement | null; onClose: () => void } & (
  { mode: "unlock" | "relock" | "protect" | "change"; currentHint?: string; onSubmit: (value: string, hint?: string) => Promise<void> } |
  { mode: "configure"; initialHint?: string; onSubmit: (changes: NoteAccessChanges) => void; onRemove?: () => void }
);

export function NotePasswordDialog(props: NotePasswordDialogProps) {
  const { currentMode, trigger, onClose } = props;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [choice, setChoice] = useState<PasswordChoice>(props.mode === "change" ? "custom" : "keep");
  const passwordField = useRef<HTMLInputElement>(null);
  const hintField = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const confirmed = useRef(false);
  const card = useRef(trigger?.closest<HTMLElement>("article"));
  const unlock = props.mode === "unlock";
  const relock = props.mode === "relock";
  const configure = props.mode === "configure";
  const protect = props.mode === "protect";
  const changing = props.mode === "change";
  const locksOnSubmit = relock || protect || changing;
  const hint = props.mode === "relock" ? props.currentHint ?? "" : protect ? "" : props.mode === "configure" ? props.initialHint : undefined;
  const showModeSelect = (configure && currentMode) || (changing && currentMode === "custom");
  const showPassword = unlock || protect || (configure && (!currentMode || choice === "custom")) || (changing && choice === "custom");
  const title = unlock ? "解锁笔记" : relock ? "重新上锁" : protect ? "加密笔记" : changing ? "修改访问密码" : currentMode ? "访问密码设置" : "设置访问密码";
  const actionLabel = unlock ? "解锁" : relock ? "重新上锁" : protect ? "确认加密" : changing ? "确认改密" : "确认设置";
  const description = unlock
    ? currentMode === "login" ? "输入当前登录密码以查看这篇笔记。" : "输入这篇笔记的访问密码以查看内容。"
    : relock ? "确认后立即锁定笔记，原密码保持不变。"
    : protect ? "确认后立即锁定笔记。自定义密码留空则使用登录密码。"
    : changing ? "确认后立即锁定笔记，之后请用新密码解锁。锁定提示不变。"
    : hint === undefined ? "密码设置将在保存笔记后生效。锁定提示可在重新上锁时修改。"
    : "自定义密码留空则使用登录密码。设置将在保存笔记后生效。";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const password = passwordField.current?.value ?? "";
    if (props.mode === "configure") {
      const accessPassword = !currentMode || choice === "custom" ? password : choice === "login" ? "" : undefined;
      props.onSubmit({ accessPassword, accessHint: hintField.current?.value.trim() });
      onClose();
      return;
    }
    setBusy(true); setError("");
    try {
      const nextHint = hintField.current?.value.trim();
      await props.onSubmit(relock ? nextHint ?? "" : changing && choice === "login" ? "" : password, protect ? nextHint : undefined);
      confirmed.current = true;
      onClose();
    }
    catch (error) { setError(error instanceof Error ? error.message : "操作未完成，请重试"); }
    finally { setBusy(false); }
  }

  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
    <DialogContent className="note-password-dialog dialog-fixed-header" onOpenAutoFocus={(event) => {
      const field = passwordField.current ?? hintField.current;
      if (field) { event.preventDefault(); field.focus(); }
    }} onCloseAutoFocus={(event) => {
      event.preventDefault();
      const target = confirmed.current ? (locksOnSubmit && card.current?.querySelector<HTMLElement>(".notes-unlock-button")) || card.current : trigger;
      if (target?.isConnected) target.focus({ preventScroll: true });
    }}>
      <DialogHeader title={title} description={description} icon={<LockKeyhole size={19} aria-hidden="true" />} closeDisabled={busy} />
      <div className="dialog-scroll-body">
      <form className="form-stack" onSubmit={submit}>
        {showModeSelect && <div className="field">
          <span>访问密码</span>
          <SearchSelect label="访问密码" value={choice} onValueChange={(value) => setChoice(value as PasswordChoice)} searchable={false}
            className="note-password-select" contentClassName="note-password-options" options={[
              ...(configure ? [{ value: "keep", label: "保留当前密码", description: currentMode === "login" ? "继续使用登录密码" : "继续使用当前的自定义密码", icon: <LockKeyhole size={16} aria-hidden="true" /> }] : []),
              ...(currentMode === "custom" ? [{ value: "login", label: "改用登录密码", description: "用当前账号的登录密码解锁", icon: <UserRound size={16} aria-hidden="true" /> }] : []),
              { value: "custom", label: "设置新的自定义密码", description: "为这篇笔记设置独立的访问密码", icon: <KeyRound size={16} aria-hidden="true" /> },
            ]} disabled={busy} />
        </div>}
        {showPassword && <label className="field">{unlock ? (currentMode === "login" ? "登录密码" : "访问密码") : currentMode ? "新的自定义密码" : "自定义密码（选填）"}
          <Input ref={passwordField} type="password" required={unlock || choice === "custom"} maxLength={NOTE_PASSWORD_MAX_LENGTH} readOnly={busy}
            autoComplete={unlock ? (currentMode === "login" ? "current-password" : "off") : "new-password"}
            onChange={() => setError("")} />
        </label>}
        {hint !== undefined && <div className="field">
          <label htmlFor={hintId}>锁定提示（选填）</label>
          <Input id={hintId} ref={hintField} type="text" defaultValue={hint} placeholder="例如：11 月项目复盘" autoComplete="off" readOnly={busy}
            maxLength={NOTE_ACCESS_HINT_MAX_LENGTH} aria-describedby={`${hintId}-help`} onChange={() => setError("")} />
          <span id={`${hintId}-help`} className="field-help">锁定时仍会显示，请勿填写密码或敏感内容。</span>
        </div>}
        {error && <p className="notes-error" role="alert">{error}</p>}
        <div className="notes-delete-actions">
          {locksOnSubmit && <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>取消</Button>}
          {props.mode === "configure" && props.onRemove && <Button type="button" variant="ghost" onClick={() => { props.onRemove?.(); onClose(); }}>移除密码</Button>}
          <Button type="submit" disabled={busy}>{busy && <Loader2 size={16} className="spin" aria-hidden="true" />}{actionLabel}</Button>
        </div>
      </form>
      </div>
    </DialogContent>
  </Dialog>;
}
