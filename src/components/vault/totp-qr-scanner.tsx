"use client";

import { useEffect, useRef, useState } from "react";
import { Camera, Loader2, RefreshCw } from "lucide-react";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import type { IScannerControls } from "@zxing/browser";

type TotpQrScannerProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDetected: (value: string) => void;
};

function cameraErrorMessage(error: unknown) {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "PermissionDeniedError") return "摄像头权限被禁止，请在浏览器设置中允许本站访问摄像头后重试。";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "未找到可用的摄像头，请检查设备是否已连接。";
  if (name === "NotReadableError") return "摄像头正在被其他应用使用，请关闭其他占用摄像头的应用后重试。";
  if (name === "SecurityError") return "摄像头需要在 HTTPS 或 localhost 环境下使用。";
  return "无法打开摄像头，请检查浏览器权限和设备设置后重试。";
}

export function TotpQrScanner({ open, onOpenChange, onDetected }: TotpQrScannerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const controlsRef = useRef<IScannerControls | null>(null);
  const [retry, setRetry] = useState(0);
  const [status, setStatus] = useState<"starting" | "scanning" | "error">("starting");
  const [errorMessage, setErrorMessage] = useState("");

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    const stop = () => {
      controlsRef.current?.stop();
      controlsRef.current = null;
      const stream = videoRef.current?.srcObject;
      if (stream instanceof MediaStream) stream.getTracks().forEach((track) => track.stop());
      if (videoRef.current) videoRef.current.srcObject = null;
    };

    async function start() {
      setStatus("starting");
      setErrorMessage("");
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("camera-unsupported");
        const { BrowserQRCodeReader } = await import("@zxing/browser");
        if (cancelled || !videoRef.current) return;
        const reader = new BrowserQRCodeReader();
        const controls = await reader.decodeFromConstraints(
          { audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } } },
          videoRef.current,
          (result, _error, callbackControls) => {
            if (cancelled || !result) return;
            const value = result.getText().trim();
            if (!value) return;
            cancelled = true;
            callbackControls.stop();
            controlsRef.current = null;
            onDetected(value);
            onOpenChange(false);
          },
        );
        if (cancelled) controls.stop();
        else {
          controlsRef.current = controls;
          setStatus("scanning");
        }
      } catch (error) {
        if (cancelled) return;
        const message = error instanceof Error && error.message === "camera-unsupported"
          ? "当前浏览器不支持摄像头访问，请改用支持摄像头的浏览器。"
          : cameraErrorMessage(error);
        setErrorMessage(message);
        setStatus("error");
        toast.error(message);
      }
    }

    void start();
    return () => {
      cancelled = true;
      stop();
    };
  }, [open, onDetected, onOpenChange, retry]);

  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="totp-scanner-dialog" initialFocus="content" onEscapeKeyDown={() => controlsRef.current?.stop()}>
      <DialogHeader title="扫描验证器二维码" description="将二维码放入取景框内，识别成功后会自动填入验证器密钥。" icon={<Camera size={19} aria-hidden="true" />} />
      <div className="totp-scanner-body">
        <div className="totp-scanner-stage" data-status={status}>
          <video ref={videoRef} className="totp-scanner-video" autoPlay muted playsInline aria-label="二维码摄像头取景画面" />
          <span className="totp-scanner-frame" aria-hidden="true" />
          {status === "starting" && <div className="totp-scanner-state"><Loader2 size={22} className="spin" /><span>正在请求摄像头权限…</span></div>}
          {status === "error" && <div className="totp-scanner-state totp-scanner-error"><p>{errorMessage}</p><Button type="button" variant="secondary" size="sm" onClick={() => setRetry((value) => value + 1)}><RefreshCw size={14} />重新尝试</Button></div>}
        </div>
        <p className="field-help">请确保二维码完整、清晰且光线充足。扫描内容仅会填入当前表单，不会自动提交。</p>
      </div>
      <div className="dialog-actions"><Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>取消</Button></div>
    </DialogContent>
  </Dialog>;
}


