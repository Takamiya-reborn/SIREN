// 解锁动画全屏覆盖层（游戏 ShipProfileScene.PlayCpkMovie 同语义：originsource/cpk/
// unlock_<id>.cpk 的解锁演出全屏播放，播完/点击关闭回到档案页）。视频是 CPK 里的
// MPEG-1 流（Sofdec1），烘焙端已用 ffmpeg-static 转码成 H.264 mp4，运行时原生 <video>
// 播放；无音频轨（CRI 音轨未提取），muted 满足浏览器自动播放策略。

// 解锁视频 <id>.video.mp4 是否在盘（模块级缓存：一次会话只探测一次）
const probeCache = new Map();

export function probeUnlockVideo(url) {
  if (probeCache.has(url)) return Promise.resolve(probeCache.get(url));
  const promise = fetch(url, { method: "HEAD" })
    .then((res) => {
      const ok = res.ok && (res.headers.get("content-length") ?? "1") !== "0";
      probeCache.set(url, ok);
      return ok;
    })
    .catch(() => {
      probeCache.set(url, false);
      return false;
    });
  probeCache.set(url, promise);
  return promise;
}

/** 全屏播放解锁动画；返回是否已接管（换挂收旧时经 ctx._videoCleanup 关闭） */
export function playUnlockVideo(ctx, url) {
  ctx._videoCleanup?.();
  const overlay = document.createElement("div");
  overlay.style.cssText =
    "position:fixed;inset:0;background:#000;display:flex;align-items:center;justify-content:center;z-index:100;cursor:pointer";
  const video = document.createElement("video");
  // 完整显示（contain 语义）：不裁切不拉伸，非 16:9 屏上下/左右留黑边
  video.style.cssText = "width:100vw;height:100vh;object-fit:contain";
  video.autoplay = true;
  video.muted = true; // 无音频轨；浏览器自动播放策略要求静音
  video.playsInline = true;
  video.src = url;
  overlay.appendChild(video);
  document.body.appendChild(overlay);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    video.pause();
    video.removeAttribute("src");
    video.load();
    overlay.remove();
    if (ctx._videoCleanup === cleanup) ctx._videoCleanup = null;
  };
  const cleanup = close;
  ctx._videoCleanup = cleanup;
  // 点任意处跳过（游戏同款）；播完 onended 自收
  overlay.addEventListener("pointerdown", close);
  video.addEventListener("ended", close);
  video.addEventListener("error", close);
  video.play().catch(() => {});
  return true;
}
