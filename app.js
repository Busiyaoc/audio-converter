const els = {
  engineStatus: document.getElementById("engine-status"),
  fileTab: document.getElementById("file-tab"),
  urlTab: document.getElementById("url-tab"),
  fileView: document.getElementById("file-view"),
  urlView: document.getElementById("url-view"),
  dropZone: document.getElementById("drop-zone"),
  fileInput: document.getElementById("file-input"),
  dropTitle: document.getElementById("drop-title"),
  fileMeta: document.getElementById("file-meta"),
  urlInput: document.getElementById("url-input"),
  clearUrl: document.getElementById("clear-url"),
  sourceName: document.getElementById("source-name"),
  sourceSize: document.getElementById("source-size"),
  canvas: document.getElementById("wave-canvas"),
  formatSelect: document.getElementById("format-select"),
  bitrateSelect: document.getElementById("bitrate-select"),
  startTime: document.getElementById("start-time"),
  endTime: document.getElementById("end-time"),
  convertButton: document.getElementById("convert-button"),
  resetButton: document.getElementById("reset-button"),
  progressLabel: document.getElementById("progress-label"),
  progressPercent: document.getElementById("progress-percent"),
  progressBar: document.getElementById("progress-bar"),
  resultPanel: document.getElementById("result-panel"),
  downloadLink: document.getElementById("download-link"),
  audioPlayer: document.getElementById("audio-player"),
  logOutput: document.getElementById("log-output"),
  historyList: document.getElementById("history-list"),
  clearHistory: document.getElementById("clear-history")
};

const state = {
  mode: "file",
  file: null,
  busy: false,
  ffmpeg: null,
  ffmpegReady: false,
  modulesPromise: null,
  resultUrl: null,
  history: [],
  idleSeed: 7,
  activeFiles: []
};

const formats = [
  {
    id: "mp3",
    label: "MP3",
    ext: "mp3",
    mime: "audio/mpeg",
    codecArgs: (bitrate) => ["-c:a", "libmp3lame", "-b:a", bitrate]
  },
  {
    id: "m4a",
    label: "M4A / AAC",
    ext: "m4a",
    mime: "audio/mp4",
    codecArgs: (bitrate) => ["-c:a", "aac", "-b:a", bitrate, "-movflags", "+faststart"]
  }
];

function setupFormats() {
  els.formatSelect.innerHTML = "";
  formats.forEach((format) => {
    const option = document.createElement("option");
    option.value = format.id;
    option.textContent = format.label;
    els.formatSelect.appendChild(option);
  });
  els.formatSelect.value = "mp3";
}

function getSelectedFormat() {
  return formats.find((format) => format.id === els.formatSelect.value) || formats[0];
}

function setMode(mode) {
  state.mode = mode;
  const fileActive = mode === "file";
  els.fileTab.classList.toggle("active", fileActive);
  els.urlTab.classList.toggle("active", !fileActive);
  els.fileTab.setAttribute("aria-selected", String(fileActive));
  els.urlTab.setAttribute("aria-selected", String(!fileActive));
  els.fileView.classList.toggle("active", fileActive);
  els.urlView.classList.toggle("active", !fileActive);
  updateSourceReadout();
}

function setProgress(value, label) {
  const next = Math.max(0, Math.min(100, Math.round(value)));
  els.progressBar.style.width = next + "%";
  els.progressPercent.textContent = next + "%";
  if (label) els.progressLabel.textContent = label;
}

function log(message) {
  els.logOutput.textContent = message;
}

function setStatus(message) {
  els.engineStatus.textContent = message;
}

function setBusy(isBusy) {
  state.busy = isBusy;
  els.convertButton.disabled = isBusy;
  els.resetButton.innerHTML = isBusy
    ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>停止'
    : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="m19 6-1 14H6L5 6"/></svg>重置';
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "--";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return value.toFixed(value >= 10 || unitIndex === 0 ? 0 : 1) + " " + units[unitIndex];
}

function sanitizeName(name) {
  const base = String(name || "audio")
    .replace(/\.[^.]+$/, "")
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || "audio";
}

function inferNameFromUrl(value) {
  try {
    const url = new URL(value);
    return decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() || "remote-media");
  } catch (error) {
    return "remote-media";
  }
}

function parseTime(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  if (/^\d+(\.\d+)?$/.test(raw)) return Number(raw);
  const parts = raw.split(":").map((part) => Number(part));
  if (parts.some((part) => !Number.isFinite(part) || part < 0) || parts.length > 3) {
    throw new Error("时间格式无效，请使用 90、01:30 或 00:01:30");
  }
  return parts.reduce((total, part) => total * 60 + part, 0);
}

function secondsToFFmpegTime(seconds) {
  return Math.max(0, Number(seconds)).toFixed(3);
}

function getBitrate() {
  return Math.round(Number(els.bitrateSelect.value) / 1000) + "k";
}

function getSourceLabel() {
  if (state.mode === "file") return state.file ? state.file.name : "未选择来源";
  return els.urlInput.value.trim() || "未填写链接";
}

function getInputName(label) {
  const match = String(label || "").match(/\.([a-zA-Z0-9]{2,8})(?:[?#].*)?$/);
  const ext = match ? "." + match[1].toLowerCase() : ".media";
  return "input" + ext;
}

function createOutputName(sourceLabel, format) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return sanitizeName(sourceLabel) + "-audio-" + stamp + "." + format.ext;
}

function updateSourceReadout() {
  if (state.mode === "file" && state.file) {
    els.dropTitle.textContent = state.file.name;
    els.fileMeta.textContent = formatBytes(state.file.size) + " · " + (state.file.type || "媒体文件");
    els.sourceName.textContent = state.file.name;
    els.sourceSize.textContent = formatBytes(state.file.size);
    state.idleSeed = state.file.name.length + Math.max(1, Math.round(state.file.size / 1000000));
  } else if (state.mode === "url" && els.urlInput.value.trim()) {
    const label = inferNameFromUrl(els.urlInput.value.trim());
    els.sourceName.textContent = label;
    els.sourceSize.textContent = "远程媒体";
    state.idleSeed = label.length + 3;
  } else {
    els.dropTitle.textContent = "选择视频或音频文件";
    els.fileMeta.textContent = "MP4、WEBM、MOV、MP3、M4A、WAV";
    els.sourceName.textContent = "未选择来源";
    els.sourceSize.textContent = "--";
    state.idleSeed = 7;
  }
}

function chooseFile(file) {
  if (!file) return;
  state.file = file;
  setMode("file");
  updateSourceReadout();
  setStatus("已选择文件");
  log("已载入：" + file.name);
  setProgress(0, "空闲");
}

async function loadFFmpegModules() {
  if (!state.modulesPromise) {
    state.modulesPromise = Promise.all([
      import("./vendor/ffmpeg/index.js"),
      import("./vendor/ffmpeg-util/index.js")
    ]).then(([ffmpegModule, utilModule]) => ({
      FFmpeg: ffmpegModule.FFmpeg,
      fetchFile: utilModule.fetchFile
    }));
  }
  return state.modulesPromise;
}

async function ensureFFmpegLoaded() {
  if (state.ffmpegReady && state.ffmpeg) return state.ffmpeg;

  const { FFmpeg } = await loadFFmpegModules();
  const ffmpeg = new FFmpeg();

  ffmpeg.on("progress", ({ progress }) => {
    if (Number.isFinite(progress)) {
      setProgress(15 + progress * 80, "转换中");
    }
  });

  ffmpeg.on("log", ({ message }) => {
    if (/error|invalid|failed|unknown/i.test(message)) {
      console.warn(message);
    }
  });

  const coreBase = new URL("./vendor/ffmpeg-core/", location.href).href;
  setStatus("正在加载转码核心");
  log("首次使用需要加载转码核心，请稍等。");
  setProgress(6, "加载中");

  await ffmpeg.load({
    classWorkerURL: new URL("./vendor/ffmpeg/worker.js", location.href).href,
    coreURL: coreBase + "ffmpeg-core.js",
    wasmURL: coreBase + "ffmpeg-core.wasm"
  });

  state.ffmpeg = ffmpeg;
  state.ffmpegReady = true;
  setStatus("转码核心已就绪");
  return ffmpeg;
}

async function readInputBytes() {
  const { fetchFile } = await loadFFmpegModules();
  if (state.mode === "file") {
    if (!state.file) throw new Error("请先选择文件");
    return {
      bytes: await fetchFile(state.file),
      label: state.file.name,
      size: state.file.size
    };
  }

  const value = els.urlInput.value.trim();
  if (!value) throw new Error("请先输入媒体直链");
  try {
    new URL(value);
  } catch (error) {
    throw new Error("链接格式无效");
  }
  return {
    bytes: await fetchFile(value),
    label: inferNameFromUrl(value),
    size: null
  };
}

function buildArgs(inputName, outputName, format) {
  const startAt = parseTime(els.startTime.value);
  const endAt = parseTime(els.endTime.value);
  if (startAt !== null && endAt !== null && endAt <= startAt) {
    throw new Error("结束时间必须晚于开始时间");
  }

  const args = ["-hide_banner", "-y"];
  if (startAt !== null) args.push("-ss", secondsToFFmpegTime(startAt));
  args.push("-i", inputName);
  if (endAt !== null) {
    const duration = endAt - (startAt || 0);
    args.push("-t", secondsToFFmpegTime(duration));
  }
  args.push("-vn", "-map", "0:a:0", "-ac", "2", "-ar", "44100");
  args.push(...format.codecArgs(getBitrate()));
  args.push(outputName);
  return args;
}

async function cleanupFFmpegFiles(ffmpeg) {
  const files = state.activeFiles.splice(0);
  await Promise.all(files.map(async (file) => {
    try {
      await ffmpeg.deleteFile(file);
    } catch (error) {}
  }));
}

async function convert() {
  if (state.busy) return;
  setBusy(true);
  setProgress(1, "准备");
  setStatus("准备转换");
  log("正在准备媒体。");

  try {
    const ffmpeg = await ensureFFmpegLoaded();
    await cleanupFFmpegFiles(ffmpeg);

    setProgress(12, "读取中");
    log(state.mode === "file" ? "正在读取本地文件。" : "正在读取远程媒体。");
    const source = await readInputBytes();
    const format = getSelectedFormat();
    const inputName = getInputName(source.label);
    const outputName = createOutputName(source.label, format);

    state.activeFiles.push(inputName, outputName);
    await ffmpeg.writeFile(inputName, source.bytes);
    const args = buildArgs(inputName, outputName, format);

    setProgress(18, "转换中");
    setStatus("正在转换为 " + format.label);
    log("正在生成 " + format.label + "，大文件会需要更久。");
    await ffmpeg.exec(args);

    setProgress(96, "整理中");
    const outputData = await ffmpeg.readFile(outputName);
    const blob = new Blob([outputData], { type: format.mime });
    if (!blob.size) throw new Error("没有生成音频数据");

    publishResult(blob, outputName);
    setProgress(100, "完成");
    setStatus("转换完成");
  } catch (error) {
    const message = friendlyError(error);
    setProgress(0, "未完成");
    setStatus("需要处理");
    log(message);
  } finally {
    if (state.ffmpeg) await cleanupFFmpegFiles(state.ffmpeg);
    setBusy(false);
  }
}

function publishResult(blob, outputName) {
  if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
  const url = URL.createObjectURL(blob);
  state.resultUrl = url;
  els.audioPlayer.src = url;
  els.downloadLink.href = url;
  els.downloadLink.download = outputName;
  els.resultPanel.hidden = false;
  log("已生成：" + outputName + " · " + formatBytes(blob.size));
  addHistory(outputName, blob, url);
}

function addHistory(name, blob, url) {
  state.history.unshift({ name, size: blob.size, url, time: new Date() });
  if (state.history.length > 8) {
    const removed = state.history.pop();
    if (removed && removed.url !== state.resultUrl) URL.revokeObjectURL(removed.url);
  }
  renderHistory();
}

function renderHistory() {
  els.historyList.innerHTML = "";
  if (!state.history.length) {
    const empty = document.createElement("p");
    empty.className = "empty-history";
    empty.textContent = "暂无记录";
    els.historyList.appendChild(empty);
    return;
  }

  state.history.forEach((item) => {
    const row = document.createElement("div");
    row.className = "history-item";

    const text = document.createElement("div");
    const name = document.createElement("div");
    name.className = "history-name";
    name.textContent = item.name;
    const meta = document.createElement("div");
    meta.className = "history-meta";
    meta.textContent = formatBytes(item.size) + " · " + item.time.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit"
    });
    text.append(name, meta);

    const link = document.createElement("a");
    link.href = item.url;
    link.download = item.name;
    link.textContent = "下载";
    row.append(text, link);
    els.historyList.appendChild(row);
  });
}

function resetAll() {
  if (state.busy) {
    log("当前正在转换，浏览器版暂不支持中途取消。请等待当前任务结束。");
    return;
  }
  state.file = null;
  els.fileInput.value = "";
  els.urlInput.value = "";
  els.startTime.value = "";
  els.endTime.value = "";
  if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
  state.resultUrl = null;
  els.audioPlayer.removeAttribute("src");
  els.downloadLink.removeAttribute("href");
  els.resultPanel.hidden = true;
  updateSourceReadout();
  setProgress(0, "空闲");
  setStatus(state.ffmpegReady ? "转码核心已就绪" : "本地处理，等待文件");
  log("准备就绪。");
}

function clearHistory() {
  state.history.forEach((item) => {
    if (item.url !== state.resultUrl) URL.revokeObjectURL(item.url);
  });
  state.history = [];
  renderHistory();
}

function friendlyError(error) {
  const message = error && error.message ? error.message : String(error);
  if (/fetch|network|cors|failed to fetch/i.test(message)) {
    return "这个链接无法被浏览器读取。请使用直接媒体链接，或先下载到本地再上传。";
  }
  if (/does not contain any stream|stream map|0:a:0/i.test(message)) {
    return "没有检测到可转换的音频轨道。";
  }
  if (/memory|allocation|abort/i.test(message)) {
    return "浏览器内存不够。请换小一点的文件，或在电脑浏览器里转换。";
  }
  if (/libmp3lame|aac|encoder/i.test(message)) {
    return "当前浏览器转码核心不支持所选格式，请换另一个格式再试。";
  }
  return message || "转换失败，请换一个文件再试。";
}

function drawVisualizer() {
  const canvas = els.canvas;
  const rect = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  const width = Math.max(320, Math.floor(rect.width * ratio));
  const height = Math.max(160, Math.floor(rect.height * ratio));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }

  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, width, height);

  const time = Date.now() / 1000;
  const centerX = width * 0.52;
  const centerY = height * 0.48;
  const pulse = state.busy ? 1.16 : 1;

  const haze = ctx.createRadialGradient(centerX, centerY, 0, centerX, centerY, width * 0.55);
  haze.addColorStop(0, "rgba(105, 222, 255, 0.18)");
  haze.addColorStop(0.42, "rgba(120, 97, 255, 0.08)");
  haze.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = haze;
  ctx.fillRect(0, 0, width, height);

  for (let i = 0; i < 92; i += 1) {
    const seed = Math.sin((i + 1) * 78.233 + state.idleSeed * 9.17) * 43758.5453;
    const x = (seed - Math.floor(seed)) * width;
    const ySeed = Math.sin((i + 3) * 41.917 + state.idleSeed) * 24634.6345;
    const y = (ySeed - Math.floor(ySeed)) * height;
    const twinkle = 0.35 + Math.abs(Math.sin(time * 1.8 + i * 0.73)) * 0.65;
    const radius = (0.7 + (i % 5) * 0.18) * ratio * twinkle;
    ctx.beginPath();
    ctx.fillStyle = i % 9 === 0 ? "rgba(255, 214, 126, 0.9)" : "rgba(214, 239, 255, 0.78)";
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.save();
  ctx.translate(centerX, centerY);
  for (let ring = 0; ring < 4; ring += 1) {
    const radiusX = (width * (0.19 + ring * 0.075)) * pulse;
    const radiusY = (height * (0.16 + ring * 0.035)) * pulse;
    const tilt = -0.42 + ring * 0.24 + Math.sin(time * 0.2 + ring) * 0.05;
    ctx.save();
    ctx.rotate(tilt);
    ctx.beginPath();
    ctx.ellipse(0, 0, radiusX, radiusY, 0, 0, Math.PI * 2);
    ctx.strokeStyle = ring % 2 === 0 ? "rgba(120, 226, 255, 0.24)" : "rgba(255, 199, 113, 0.2)";
    ctx.lineWidth = (1.2 + ring * 0.35) * ratio;
    ctx.stroke();
    ctx.restore();
  }

  const bodyGradient = ctx.createRadialGradient(0, 0, 0, 0, 0, height * 0.2);
  bodyGradient.addColorStop(0, "rgba(255, 230, 150, 0.96)");
  bodyGradient.addColorStop(0.46, "rgba(74, 208, 255, 0.72)");
  bodyGradient.addColorStop(1, "rgba(91, 72, 184, 0.06)");
  ctx.beginPath();
  ctx.arc(0, 0, height * 0.115 * pulse, 0, Math.PI * 2);
  ctx.fillStyle = bodyGradient;
  ctx.fill();
  ctx.restore();

  const lineGradient = ctx.createLinearGradient(0, 0, width, 0);
  lineGradient.addColorStop(0, "#66f0ff");
  lineGradient.addColorStop(0.38, "#b998ff");
  lineGradient.addColorStop(0.68, "#ffd36d");
  lineGradient.addColorStop(1, "#ff816d");

  for (let layer = 0; layer < 3; layer += 1) {
    ctx.beginPath();
    for (let x = 0; x <= width; x += 8 * ratio) {
      const progress = x / width;
      const drift = time * (state.busy ? 2.2 : 0.75);
      const amp = height * (0.07 + layer * 0.025) * pulse;
      const y = centerY
        + Math.sin(progress * Math.PI * (4.2 + layer) + drift + state.idleSeed) * amp
        + Math.cos(progress * Math.PI * (8.6 + layer * 1.4) - drift * 0.7) * amp * 0.38;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = layer === 0 ? lineGradient : `rgba(180, 225, 255, ${0.17 - layer * 0.04})`;
    ctx.lineWidth = (layer === 0 ? 2.8 : 1.4) * ratio;
    ctx.shadowColor = "rgba(103, 234, 255, 0.6)";
    ctx.shadowBlur = (layer === 0 ? 14 : 7) * ratio;
    ctx.stroke();
    ctx.shadowBlur = 0;
  }

  for (let i = 0; i < 18; i += 1) {
    const angle = time * 0.45 + i * 0.85;
    const orbit = width * (0.16 + (i % 4) * 0.07);
    const x = centerX + Math.cos(angle) * orbit;
    const y = centerY + Math.sin(angle * 1.34) * height * (0.12 + (i % 3) * 0.035);
    ctx.beginPath();
    ctx.fillStyle = i % 4 === 0 ? "rgba(255, 214, 109, 0.9)" : "rgba(105, 234, 255, 0.82)";
    ctx.arc(x, y, (1.2 + (i % 3) * 0.45) * ratio, 0, Math.PI * 2);
    ctx.fill();
  }

  requestAnimationFrame(drawVisualizer);
}

function roundRect(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

els.fileTab.addEventListener("click", () => setMode("file"));
els.urlTab.addEventListener("click", () => setMode("url"));
els.fileInput.addEventListener("change", (event) => chooseFile(event.target.files[0]));
els.urlInput.addEventListener("input", updateSourceReadout);
els.clearUrl.addEventListener("click", () => {
  els.urlInput.value = "";
  updateSourceReadout();
});

["dragenter", "dragover"].forEach((name) => {
  els.dropZone.addEventListener(name, (event) => {
    event.preventDefault();
    els.dropZone.classList.add("dragging");
  });
});

["dragleave", "drop"].forEach((name) => {
  els.dropZone.addEventListener(name, (event) => {
    event.preventDefault();
    els.dropZone.classList.remove("dragging");
  });
});

els.dropZone.addEventListener("drop", (event) => {
  const file = event.dataTransfer && event.dataTransfer.files ? event.dataTransfer.files[0] : null;
  chooseFile(file);
});

els.convertButton.addEventListener("click", convert);
els.resetButton.addEventListener("click", resetAll);
els.clearHistory.addEventListener("click", clearHistory);

setupFormats();
updateSourceReadout();
renderHistory();
drawVisualizer();
