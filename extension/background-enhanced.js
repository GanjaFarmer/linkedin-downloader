// Background worker for LinkedIn Downloader

function stableTrialIntentValue(value) {
  if (value == null) return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value).trim();
  }
  return '';
}

function hashTrialIntentKey(input) {
  const text = String(input || 'download');
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function collectTrialIntentParts(value, parts = []) {
  if (!value || parts.length >= 8) return parts;
  if (typeof value === 'string') {
    parts.push(value);
    return parts;
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 4)) collectTrialIntentParts(item, parts);
    return parts;
  }
  if (typeof value !== 'object') return parts;
  const keys = [
    'assetKey', 'downloadIntentId', 'videoId', 'id', 'postId', 'mediaId', 'itemId',
    'url', 'downloadUrl', 'videoUrl', 'src', 'permalink', 'pageUrl', 'title', 'filename', 'fileName',
  ];
  for (const key of keys) {
    const part = stableTrialIntentValue(value[key]);
    if (part) parts.push(part);
    if (parts.length >= 8) return parts;
  }
  for (const key of ['asset', 'videoInfo', 'embedInfo', 'selectedFormat', 'format', 'playlistVideo']) {
    if (value[key]) collectTrialIntentParts(value[key], parts);
    if (parts.length >= 8) return parts;
  }
  return parts;
}

// Authorization is never cached or shared between executions: every execution builds a fresh
// context (with its own downloadIntentId) and calls the auth boundary. assetKey only describes
// the asset; it must never be used as a client-side authorization grant.
function buildTrialDownloadAccessContext(...sources) {
  const parts = [];
  for (const source of sources) collectTrialIntentParts(source, parts);
  const rawKey = parts.filter(Boolean).join('|').slice(0, 1000) || ('download|' + Date.now());
  const assetKey = 'asset:' + hashTrialIntentKey(rawKey);
  return {
    downloadIntentId: 'intent:' + assetKey + ':' + Date.now().toString(36) + ':' + Math.random().toString(36).slice(2, 8),
    assetKey,
    operationType: 'download',
    metadata: { source: 'extension-background' },
    // The detector's provider name (videoInfo / embedInfo .platform) for the download funnel's source
    // field; Auth maps it to a slug and the site's own player to "native". Never sent to /trial/*.
    downloadSource:
      sources
        .map((s) => (s && typeof s === 'object' ? s.platform || s.videoInfo?.platform || s.video?.platform || s.embedInfo?.platform : null))
        .find((value) => typeof value === 'string' && value.trim()) || null,
  };
}

async function ensureTrialDownloadAccess(...sources) {
  const context = buildTrialDownloadAccessContext(...sources);
  if (globalThis.Auth?.ensureDownloadAccess) {
    return trialReservationTracker.holdAccess(await globalThis.Auth.ensureDownloadAccess(withTrialReservation(context)));
  }
  if (globalThis.Auth?.checkActivationStatus) {
    const status = await globalThis.Auth.checkActivationStatus();
    if (!status?.isActivated) throw new Error('Please sign in to continue.');
    return { ok: true, mode: status?.mode || null, remaining: status?.remaining ?? null, ...context };
  }
  throw new Error('Auth is not available.');
}
import "./site-config.js";
import "./logger.js";
import "./auth.js";
import { createTrialReservationTracker, withTrialReservation } from './trial-reservation.js';
// Settles serp-auth trial reservations on Chrome's own download outcome (trial-reservation.js).
const trialReservationTracker = createTrialReservationTracker();
// trial:early-release:start
// Early-failure release (owner decision 2026-10-27). ensureTrialDownloadAccess() opens an
// access-scoped trial hold that the next Chrome file this extension creates settles. A download that
// failed before Chrome created any file used to keep that hold until the 3 h sweep.
// withTrialEarlyRelease(access, work) runs the download work for that access. When the work throws,
// the hold is released through settleApp() only if no Chrome download at all was created since the
// work started (checked again after TRIAL_EARLY_RELEASE_SETTLE_MS, because Chrome reports a new file
// a moment after it starts) and the error is not a timeout (work that timed out may still finish
// and create its file). settleApp() itself releases only while the hold has no Chrome file. Anything
// else stays with Chrome and the sweep (success-only charging, one charge per file).
const TRIAL_EARLY_RELEASE_SETTLE_MS = 3000;
const TRIAL_EARLY_RELEASE_LATE_WORK = /time[sd]?[\s-]*out|did not respond|no response/i;
let trialChromeDownloadsCreated = 0;
try {
  chrome.downloads.onCreated.addListener(() => { trialChromeDownloadsCreated += 1; });
} catch (_) {}
function releaseTrialAccessIfNoFile(access, createdBefore, error) {
  if (!access || typeof access !== 'object') return;
  const message = String((error && error.message) || error || '');
  if (TRIAL_EARLY_RELEASE_LATE_WORK.test(message)) return;
  const outcome = /cancel/i.test(message) ? 'cancelled' : 'failed';
  const release = () => {
    if (trialChromeDownloadsCreated !== createdBefore) return;
    try {
      const appId = 'trial-release:' + (access.downloadIntentId || access.reservationId || Date.now().toString(36));
      if (trialReservationTracker.linkAccess(access, appId)) void trialReservationTracker.settleApp(appId, outcome);
    } catch (_) {}
  };
  const timer = setTimeout(release, TRIAL_EARLY_RELEASE_SETTLE_MS);
  if (timer && typeof timer === 'object' && typeof timer.unref === 'function') timer.unref();
}
async function withTrialEarlyRelease(access, work) {
  const createdBefore = trialChromeDownloadsCreated;
  try {
    return await work();
  } catch (error) {
    releaseTrialAccessIfNoFile(access, createdBefore, error);
    throw error;
  }
}
// trial:early-release:end

try {
  if (!globalThis.__serpAuthListenerInstalled) {
    globalThis.__serpAuthListenerInstalled = true;
    globalThis.Auth?.registerAuthMessageListener?.();
  }
} catch (_) {}

const logger = globalThis.sLogger || console;
const objectUrlByDownloadId = new Map();

function errorMessage(error) {
  return String(error?.message || error || "Unknown error");
}

function sanitizeFilenamePart(value, fallback = "linkedin", maxLen = 72) {
  const cleaned = String(value || "")
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return fallback;
  return cleaned.slice(0, maxLen);
}

function decodeUrl(value) {
  if (!value) return null;
  try {
    return new URL(String(value)).toString();
  } catch (_) {
    return null;
  }
}

function extensionFromUrl(url, fallback = "bin") {
  try {
    const pathname = new URL(url).pathname;
    const match = pathname.match(/\.([a-z0-9]{2,6})$/i);
    if (match?.[1]) return match[1].toLowerCase();
    if (/\/playlist\/vid\/dash\//i.test(pathname)) return "mpd";
  } catch (_) {}
  return fallback;
}

function normalizeMediaExtension(ext, type) {
  const value = String(ext || "").toLowerCase();
  if (!value) return type === "video" ? "mp4" : "jpg";

  if (type === "video") {
    if (["m3u8", "mpd", "txt", "json", "xml"].includes(value)) return "mp4";
    return value;
  }

  if (type === "image") {
    if (["jpg", "jpeg", "png", "gif", "webp", "avif", "bmp"].includes(value)) return value;
    return "jpg";
  }

  return value;
}

function buildFilename(asset) {
  const type = String(asset?.type || "video").toLowerCase();
  const author = sanitizeFilenamePart(asset?.author || "creator", "creator", 48);
  const title = sanitizeFilenamePart(asset?.title || "post", "post", 96);
  const published = String(asset?.published || "").slice(0, 10);
  const prefix = published ? `${published} - ` : "";

  if (type === "text") {
    return `LinkedIn Downloader/${author}/${prefix}${title}.txt`;
  }

  const url = decodeUrl(asset?.url);
  const ext = normalizeMediaExtension(extensionFromUrl(url || "", type === "video" ? "mp4" : "jpg"), type);
  return `LinkedIn Downloader/${author}/${prefix}${title}.${ext}`;
}

function buildTextDocument(asset) {
  const title = String(asset?.title || "LinkedIn Text Post");
  const text = String(asset?.text || "").trim();
  const permalink = String(asset?.permalink || "").trim();
  const pageUrl = String(asset?.pageUrl || "").trim();

  const lines = [title, "=".repeat(Math.max(8, Math.min(80, title.length))), ""];

  if (permalink) {
    lines.push(`Post URL: ${permalink}`);
    lines.push("");
  }

  lines.push(text || "(No text content)");
  lines.push("");

  if (pageUrl) {
    lines.push(`Captured from: ${pageUrl}`);
  }
  lines.push(`Saved at: ${new Date().toISOString()}`);

  return lines.join("\n");
}

async function startObjectUrlDownload(blob, filename, reason) {
  if (typeof URL?.createObjectURL !== "function") {
    throw new Error("Object URLs are not available in this extension context.");
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    const downloadId = await chrome.downloads.download({
      url: objectUrl,
      filename,
      conflictAction: "uniquify",
      saveAs: false,
    });
    objectUrlByDownloadId.set(downloadId, objectUrl);
    logger.info("Started object URL download", { downloadId, reason, filename, size: blob.size });
    return downloadId;
  } catch (error) {
    try {
      URL.revokeObjectURL(objectUrl);
    } catch (_) {}
    throw error;
  }
}

function buildTextDataUrl(text) {
  return `data:text/plain;charset=utf-8,${encodeURIComponent(String(text || ""))}`;
}

async function startDataUrlDownload(dataUrl, filename, reason) {
  const downloadId = await chrome.downloads.download({
    url: dataUrl,
    filename,
    conflictAction: "uniquify",
    saveAs: false,
  });
  logger.info("Started data URL download", { downloadId, reason, filename });
  return downloadId;
}

async function fetchMediaBlob(url, referrer) {
  const response = await fetch(url, {
    method: "GET",
    credentials: "omit",
    cache: "no-store",
    redirect: "follow",
    referrer,
    referrerPolicy: "strict-origin-when-cross-origin",
    headers: {
      Accept: "*/*",
      Referer: referrer || "https://www.linkedin.com/",
      Origin: "https://www.linkedin.com",
    },
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${response.statusText || ""}`.trim());
  }

  const blob = await response.blob();
  if (!blob || blob.size <= 0) {
    throw new Error("Downloaded file was empty.");
  }

  return blob;
}

function resolveTabId(sender, request) {
  if (Number.isInteger(request?.tabId)) return request.tabId;
  if (Number.isInteger(sender?.tab?.id)) return sender.tab.id;
  return null;
}

async function ensureDownloadAccess(...sources) {
  const auth = globalThis.Auth;
  if (auth?.ensureDownloadAccess) {
    return await ensureTrialDownloadAccess(...sources);
  }

  const status = await auth?.checkActivationStatus?.();
  if (!status?.isActivated) {
    throw new Error("Please activate LinkedIn Downloader before downloading.");
  }

  return { ok: true, mode: status?.mode || null, remaining: status?.remaining ?? null };
}

async function ensureActivated() {
  const auth = globalThis.Auth;
  if (!auth?.checkActivationStatus) return;

  const status = await auth.checkActivationStatus();
  if (!status?.isActivated) {
    throw new Error("Please activate LinkedIn Downloader before scanning pages.");
  }
}

function isSupportedLinkedInUrl(url) {
  return /^https:\/\/(?:[a-z0-9-]+\.)?linkedin\.com\//i.test(String(url || ""));
}

async function ensureContentScript(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (!isSupportedLinkedInUrl(tab?.url)) {
    throw new Error("Open a LinkedIn feed or post page first.");
  }

  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["site-config.js", "logger.js", "content.js"],
  });
}

function isNoReceiverError(error) {
  const message = errorMessage(error);
  return message.includes("Receiving end does not exist") || message.includes("Could not establish connection");
}

async function sendToTab(tabId, payload) {
  try {
    return await chrome.tabs.sendMessage(tabId, payload);
  } catch (error) {
    if (isNoReceiverError(error)) {
      await ensureContentScript(tabId);
      await new Promise((resolve) => setTimeout(resolve, 80));
      return await chrome.tabs.sendMessage(tabId, payload);
    }
    throw error;
  }
}

async function handleExtractAssets(request, sender) {
  await ensureActivated();

  let tabId = resolveTabId(sender, request);
  if (!tabId) {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    tabId = tabs?.[0]?.id ?? null;
  }

  if (!tabId) {
    throw new Error("No active tab found.");
  }

  const response = await sendToTab(tabId, { action: "extractLinkedInAssets" });
  if (!response?.success || !response.assets) {
    throw new Error(response?.error || "Failed to extract LinkedIn assets.");
  }

  return response;
}

async function startTextDownload(asset) {
  const filename = buildFilename(asset);
  const payload = buildTextDocument(asset);
  const downloadId = await startDataUrlDownload(buildTextDataUrl(payload), filename, "text");
  return { downloadId, filename };
}

async function tryInPageDownload(tabId, mediaUrl, filename) {
  if (!Number.isInteger(tabId)) return false;
  const pageResult = await sendToTab(tabId, {
    action: "downloadAssetInPage",
    url: mediaUrl,
    filename,
  });
  return !!pageResult?.success;
}

async function startMediaDownload(asset, tabId) {
  const mediaUrl = decodeUrl(asset?.url);
  if (!mediaUrl) {
    throw new Error("Invalid media URL.");
  }

  const filename = buildFilename(asset);
  const isBlob = mediaUrl.startsWith("blob:");

  if (isBlob) {
    const ok = await tryInPageDownload(tabId, mediaUrl, filename);
    if (ok) return { downloadId: null, filename };
    throw new Error("Blob URL download requires an active LinkedIn tab.");
  }

  try {
    const downloadId = await chrome.downloads.download({
      url: mediaUrl,
      filename,
      conflictAction: "uniquify",
      saveAs: false,
    });

    logger.info("Started direct media download", { downloadId, filename });
    return { downloadId, filename };
  } catch (directError) {
    logger.warn("Direct media download failed, falling back to blob fetch", {
      filename,
      error: errorMessage(directError),
    });

    try {
      const referrer = String(asset?.permalink || asset?.pageUrl || "https://www.linkedin.com/");
      const blob = await fetchMediaBlob(mediaUrl, referrer);
      const downloadId = await startObjectUrlDownload(blob, filename, "blob-fallback");
      return { downloadId, filename };
    } catch (fallbackError) {
      try {
        const delegated = await tryInPageDownload(tabId, mediaUrl, filename);
        if (delegated) {
          logger.info("Delegated media download to page context", { filename, tabId });
          return { downloadId: null, filename };
        }
      } catch (_) {}

      throw new Error(`Download failed (direct: ${errorMessage(directError)}; fallback: ${errorMessage(fallbackError)})`);
    }
  }
}

async function handleDownload(request, sender) {
  const rawAsset = request?.asset || request?.videoInfo || null;
  if (!rawAsset || typeof rawAsset !== "object") {
    throw new Error("No downloadable asset provided.");
  }

  const asset = { ...rawAsset };
  const tabId = resolveTabId(sender, request);
  const trialAccess = await ensureDownloadAccess(asset, request);

  logger.info("Download request received", {
    type: String(asset?.type || "unknown"),
    title: String(asset?.title || "").slice(0, 90),
    hasUrl: Boolean(asset?.url),
    tabId,
  });

  if (String(asset?.type || "").toLowerCase() === "text") {
    const result = await withTrialEarlyRelease(trialAccess, () => startTextDownload(asset));
    return { success: true, ...result };
  }

  const result = await withTrialEarlyRelease(trialAccess, () => startMediaDownload(asset, tabId));
  return { success: true, ...result };
}

chrome.downloads.onChanged.addListener((delta) => {
  if (!delta?.id || !delta?.state?.current) return;
  if (delta.state.current !== "complete" && delta.state.current !== "interrupted") return;

  const objectUrl = objectUrlByDownloadId.get(delta.id);
  if (objectUrl) {
    objectUrlByDownloadId.delete(delta.id);
    try {
      URL.revokeObjectURL(objectUrl);
    } catch (_) {}
  }
});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  const action = request?.action;

  if (
    action === "extractLinkedInAssets" ||
    action === "getLinkedInAssets" ||
    action === "extractFacebookAssets" ||
    action === "extractCoomerAssets"
  ) {
    handleExtractAssets(request, sender)
      .then((result) => sendResponse(result))
      .catch((error) => sendResponse({ success: false, error: errorMessage(error) }));
    return true;
  }

  if (action === "downloadVideo" || action === "downloadAsset") {
    handleDownload(request, sender)
      .then((result) => sendResponse(result))
      .catch((error) => sendResponse({ success: false, error: errorMessage(error) }));
    return true;
  }

  return false;
});

logger.info("LinkedIn Downloader background initialized");
