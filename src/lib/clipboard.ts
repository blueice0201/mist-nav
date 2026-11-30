import { toast } from "sonner";

export async function copyText(value: string, label = "内容") {
  try { await navigator.clipboard.writeText(value); toast.success(`${label}已复制`); return true; }
  catch { toast.error("无法访问剪贴板，请使用 HTTPS 或手动复制"); return false; }
}
