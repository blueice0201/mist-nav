import { useRef, useState, type SyntheticEvent } from "react";
import { Pause, Play, Volume2, VolumeX } from "lucide-react";
import { SearchSelect } from "@/components/ui/search-select";
import { usePreviewZoom } from "@/components/ui/use-preview-zoom";

const playbackRates = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((rate) => ({ value: String(rate), label: `${rate}×` }));

function formatTime(seconds: number) {
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  const remainder = String(total % 60).padStart(2, "0");
  return minutes < 60 ? `${minutes}:${remainder}` : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${remainder}`;
}

export function ZoomablePreviewVideo({ source, name, onError }: { source: string; name: string; onError: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [paused, setPaused] = useState(true);
  const [progress, setProgress] = useState({ time: 0, duration: 0 });
  const [audio, setAudio] = useState({ volume: 1, muted: false });
  const [rate, setRate] = useState("1");
  const { viewportRef, zoomed, dragging, transform, pointerHandlers, isActivation } = usePreviewZoom(videoRef);

  function syncProgress({ currentTarget: video }: SyntheticEvent<HTMLVideoElement>) {
    const duration = Number.isFinite(video.duration) ? video.duration
      : video.seekable.length ? video.seekable.end(video.seekable.length - 1) : 0;
    setProgress({ time: video.currentTime, duration });
  }

  function togglePlayback() {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void video.play().catch(() => {});
    else video.pause();
  }

  const playbackLabel = paused ? "播放视频" : "暂停视频";
  const PlaybackIcon = paused ? Play : Pause;
  const silent = audio.muted || audio.volume === 0;
  const VolumeIcon = silent ? VolumeX : Volume2;

  return <>
    <div ref={viewportRef} className="attachment-preview-video" data-zoomed={zoomed || undefined} data-dragging={dragging || undefined}>
      <video ref={videoRef} className="attachment-preview-media" src={source} aria-label={name} playsInline preload="metadata"
        style={{ transform }} onError={onError} onPlay={() => setPaused(false)} onPause={() => setPaused(true)} onEnded={() => setPaused(true)}
        onLoadedMetadata={syncProgress} onDurationChange={syncProgress} onTimeUpdate={syncProgress} onProgress={syncProgress}
        onRateChange={({ currentTarget }) => setRate(String(currentTarget.playbackRate))}
        onVolumeChange={({ currentTarget }) => setAudio({ volume: currentTarget.volume, muted: currentTarget.muted })} />
      <button type="button" className="attachment-preview-video-hit" aria-label={playbackLabel} {...pointerHandlers}
        onClick={(event) => { if (isActivation(event)) togglePlayback(); }}>
        {paused && <span className="attachment-preview-video-play"><Play size={24} fill="currentColor" aria-hidden="true" /></span>}
      </button>
    </div>
    <div className="attachment-preview-video-controls" role="group" aria-label="视频控制">
      <button type="button" aria-label={playbackLabel} onClick={togglePlayback}><PlaybackIcon size={16} aria-hidden="true" /></button>
      <span>{formatTime(progress.time)} / {progress.duration ? formatTime(progress.duration) : "—"}</span>
      <input className="attachment-preview-video-seek" type="range" aria-label="播放进度" min={0} max={progress.duration || 1} step="any"
        aria-valuetext={formatTime(progress.time)} value={Math.min(progress.time, progress.duration)} disabled={!progress.duration}
        onChange={(event) => {
          const video = videoRef.current;
          if (!video) return;
          const time = event.currentTarget.valueAsNumber;
          video.currentTime = time;
          setProgress((current) => ({ ...current, time }));
        }} />
      <button type="button" aria-label={silent ? "开启声音" : "静音"} onClick={() => {
        const video = videoRef.current;
        if (!video) return;
        if (video.volume === 0) video.volume = 1;
        video.muted = !silent;
      }}><VolumeIcon size={16} aria-hidden="true" /></button>
      <input className="attachment-preview-video-volume" type="range" aria-label="音量" min={0} max={1} step={0.05} value={audio.muted ? 0 : audio.volume}
        onChange={(event) => {
          const video = videoRef.current;
          if (!video) return;
          video.volume = event.currentTarget.valueAsNumber;
          video.muted = false;
        }} />
      <SearchSelect label="播放速度" value={rate} options={playbackRates} searchable={false} side="top" align="end"
        className="attachment-preview-video-rate" contentClassName="attachment-preview-video-rate-options"
        onValueChange={(value) => { if (videoRef.current) videoRef.current.playbackRate = Number(value); }} />
    </div>
  </>;
}
