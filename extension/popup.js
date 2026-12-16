(function () {
  const logger = globalThis.sLogger || console;

  const state = {
    assets: {
      page: { url: "", title: "" },
      counts: { videos: 0, images: 0, texts: 0 },
      videos: [],
      images: [],
      texts: [],
    },
    activeTab: "videos",
    loading: false,
    downloading: false,
    activated: false,
    activationRefreshInFlight: false,
  };

  const els = {
    bootSplash: document.getElementById("bootSplash"),
    activationSection: document.getElementById("activationSection"),
    mainContent: document.getElementById("mainContent"),
    status: document.getElementById("status"),
    refreshBtn: document.getElementById("refreshBtn"),
    downloadAllBtn: document.getElementById("downloadAllBtn"),
    assetList: document.getElementById("assetList"),
    videoCount: document.getElementById("videoCount"),
    imageCount: document.getElementById("imageCount"),
    textCount: document.getElementById("textCount"),
    tabButtons: Array.from(document.querySelectorAll(".tab-btn")),
  };

  function emptyAssets() {
    return {
      page: { url: "", title: "" },
      counts: { videos: 0, images: 0, texts: 0 },
      videos: [],
      images: [],
      texts: [],
    };
  }

  function isSupportedLinkedInUrl(url) {
    return /^https:\/\/(?:[a-z0-9-]+\.)?linkedin\.com\//i.test(String(url || ""));
  }

  async function getActiveTab() {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    return tabs?.[0] || null;
  }

  function setStatus(message, type = "info") {
    if (!els.status) return;
    els.status.textContent = String(message || "");
    els.status.className = `status ${type}`;
  }

  function setLoading(isLoading) {
    state.loading = Boolean(isLoading);
    if (els.refreshBtn) {
      els.refreshBtn.disabled = state.loading || state.downloading;
      els.refreshBtn.textContent = state.loading ? "Scanning..." : "Rescan";
    }
    if (els.downloadAllBtn) {
      els.downloadAllBtn.disabled = state.loading || state.downloading;
    }
  }

  function isRetryableMessageChannelError(error) {
    const message = String(error?.message || error || "");
    return (
      message.includes("A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received") ||
      message.includes("The message port closed before a response was received")
    );
  }

  function requestBackground(message, options = {}) {
    const retries = Number(options?.retries ?? 1);
    const retryDelayMs = Number(options?.retryDelayMs ?? 120);

    return new Promise((resolve, reject) => {
      const send = (attempt) => {
        try {
          chrome.runtime.sendMessage(message, (response) => {
            const runtimeError = chrome.runtime.lastError;
            if (!runtimeError) {
              resolve(response || null);
              return;
            }

            const error = new Error(runtimeError.message);
            if (attempt < retries && isRetryableMessageChannelError(error)) {
              setTimeout(() => send(attempt + 1), retryDelayMs);
              return;
            }

            reject(error);
          });
        } catch (error) {
          reject(error);
        }
      };

      send(0);
    });
  }

  function setMainVisible(visible) {
    if (!els.mainContent) return;
    if (visible) {
      els.mainContent.classList.remove("hidden");
      els.mainContent.style.removeProperty("display");
    } else {
      els.mainContent.classList.add("hidden");
      els.mainContent.style.display = "none";
    }
  }

  function setActivationVisible(visible) {
    if (!els.activationSection) return;

    if (visible) {
      document.body?.setAttribute("data-auth-screen", "visible");
      els.activationSection.setAttribute("data-serp-auth-ui", "1");
      els.activationSection.classList.remove("hidden");
      els.activationSection.style.removeProperty("display");
    } else {
      document.body?.removeAttribute("data-auth-screen");
      els.activationSection.classList.add("hidden");
      els.activationSection.style.display = "none";
    }
  }

  function updateCounts() {
    els.videoCount.textContent = String(state.assets?.counts?.videos || 0);
    els.imageCount.textContent = String(state.assets?.counts?.images || 0);
    els.textCount.textContent = String(state.assets?.counts?.texts || 0);
  }

  function activeAssets() {
    if (state.activeTab === "videos") return state.assets.videos || [];
    if (state.activeTab === "images") return state.assets.images || [];
    return state.assets.texts || [];
  }

  function escapeHtml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function clampText(value, max = 180) {
    const text = String(value || "").trim();
    if (text.length <= max) return text;
    return `${text.slice(0, max - 1)}...`;
  }

  function isDirectPreviewableVideoUrl(url) {
    const value = String(url || "").trim();
    if (!/^https?:\/\//i.test(value)) return false;
    if (/\.mpd(\?|$)/i.test(value)) return false;
    if (/\/playlist\/vid\/dash\//i.test(value)) return false;
    return true;
  }

  function tabLabel(tab) {
    if (tab === "videos") return "Videos";
    if (tab === "images") return "Images";
    return "Text posts";
  }

  function renderAssetList() {
    if (!els.assetList) return;

    const assets = activeAssets();
    els.assetList.innerHTML = "";

    if (!assets.length) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.innerHTML = `
        <h3>No ${escapeHtml(tabLabel(state.activeTab).toLowerCase())} found</h3>
        <p>Open a LinkedIn feed/post page, then click <strong>Rescan</strong>.</p>
      `;
      els.assetList.appendChild(empty);
      return;
    }

    assets.forEach((asset, index) => {
      const card = document.createElement("article");
      card.className = "asset-card";
      if (state.activeTab === "texts") {
        card.classList.add("text-card");
      }

      const title = asset.title || `${tabLabel(state.activeTab).slice(0, -1)} ${index + 1}`;
      const source = [asset.published || null, asset.source || null].filter(Boolean).join(" | ") || "LinkedIn asset";

      let mediaHtml = "";
      if (state.activeTab === "videos") {
        const thumbnail = escapeHtml(asset.thumbnail || asset.poster || "");
        const url = escapeHtml(asset.url || "");
        if (thumbnail) {
          mediaHtml = `<img class="asset-thumb" src="${thumbnail}" alt="Video thumbnail" />`;
        } else if (isDirectPreviewableVideoUrl(asset.url)) {
          mediaHtml = `<video class="asset-thumb video-preview" src="${url}" preload="metadata" muted playsinline></video>`;
        } else {
          mediaHtml = `<div class="asset-thumb placeholder">VIDEO</div>`;
        }
      } else if (state.activeTab === "images") {
        const url = escapeHtml(asset.url || "");
        mediaHtml = `<img class="asset-thumb" src="${url}" alt="Image preview" />`;
      }

      const bodyText =
        state.activeTab === "texts"
          ? clampText(asset.text || "", 240)
          : clampText(asset.url || asset.permalink || "", 140);

      card.innerHTML = `
        ${mediaHtml}
        <div class="asset-meta">
          <h3>${escapeHtml(title)}</h3>
          <p class="subline">${escapeHtml(source)}</p>
          <p class="body">${escapeHtml(bodyText)}</p>
          <div class="asset-actions">
            <button class="download-btn" type="button">Download</button>
            ${asset.permalink ? `<a class="link-btn" href="${escapeHtml(asset.permalink)}" target="_blank" rel="noreferrer">Open post</a>` : ""}
          </div>
        </div>
      `;

      const btn = card.querySelector(".download-btn");
      if (btn) {
        btn.addEventListener("click", async () => {
          await downloadAsset(asset, btn);
        });
      }

      els.assetList.appendChild(card);
    });
  }

  function renderTabs() {
    els.tabButtons.forEach((button) => {
      const active = button.dataset.tab === state.activeTab;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    });

    if (els.downloadAllBtn) {
      els.downloadAllBtn.textContent = `Download ${tabLabel(state.activeTab)}`;
    }

    renderAssetList();
  }

  async function extractAssets() {
    const tab = await getActiveTab();
    if (!tab?.id || !isSupportedLinkedInUrl(tab.url)) {
      state.assets = emptyAssets();
      updateCounts();
      renderTabs();
      setStatus("Open a LinkedIn feed or post page first, then rescan.", "warning");
      return;
    }

    setLoading(true);
    setStatus("Scanning visible LinkedIn posts...", "info");

    try {
      const response = await requestBackground({
        action: "extractLinkedInAssets",
        tabId: tab.id,
      });

      if (!response?.success || !response.assets) {
        throw new Error(response?.error || "Failed to extract assets.");
      }

      state.assets = response.assets;
      updateCounts();
      renderTabs();

      const total =
        (state.assets.counts?.videos || 0) +
        (state.assets.counts?.images || 0) +
        (state.assets.counts?.texts || 0);

      setStatus(`Found ${total} assets.`, "success");
    } catch (error) {
      logger.error("extractAssets failed", error);
      setStatus(error?.message || String(error), "error");
    } finally {
      setLoading(false);
    }
  }

  async function downloadAsset(asset, buttonRef) {
    if (!asset) return;

    const button = buttonRef || null;
    if (button) {
      button.disabled = true;
      button.textContent = "Starting...";
    }

    try {
      const tab = await getActiveTab();
      const response = await requestBackground({
        action: "downloadVideo",
        asset,
        tabId: tab?.id ?? null,
      });

      if (!response?.success) {
        throw new Error(response?.error || "Download failed.");
      }

      setStatus("Download started.", "success");
    } catch (error) {
      logger.error("downloadAsset failed", error);
      setStatus(error?.message || String(error), "error");
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = "Download";
      }
    }
  }

  async function downloadAllVisible() {
    const assets = activeAssets();
    if (!assets.length) {
      setStatus(`No ${tabLabel(state.activeTab).toLowerCase()} to download.`, "warning");
      return;
    }

    state.downloading = true;
    setLoading(true);

    try {
      for (let i = 0; i < assets.length; i += 1) {
        setStatus(`Starting ${i + 1}/${assets.length}...`, "info");
        // eslint-disable-next-line no-await-in-loop
        await downloadAsset(assets[i]);
      }
      setStatus(`Started ${assets.length} downloads.`, "success");
    } finally {
      state.downloading = false;
      setLoading(false);
    }
  }

  async function isActivated() {
    const auth = globalThis.Auth;

    if (auth?.checkActivationStatus) {
      const status = await auth.checkActivationStatus();
      return !!status?.isActivated;
    }

    try {
      const data = await chrome.storage.local.get(["isActivated"]);
      return !!data?.isActivated;
    } catch (_) {
      return false;
    }
  }

  async function refreshActivation() {
    if (state.activationRefreshInFlight) return;
    state.activationRefreshInFlight = true;
    try {
      state.activated = await isActivated();
      if (!state.activated) {
        setMainVisible(false);
        setActivationVisible(true);
        setStatus("Activate LinkedIn Downloader to start scanning and downloading.", "info");
        return;
      }

      setActivationVisible(false);
      setMainVisible(true);
      setStatus("LinkedIn Downloader ready.", "success");
      await extractAssets();
    } catch (error) {
      logger.error("refreshActivation failed", error);
      setMainVisible(false);
      setActivationVisible(true);
      setStatus("Activation check failed.", "error");
    } finally {
      state.activationRefreshInFlight = false;
    }
  }

  function bindEvents() {
    els.refreshBtn?.addEventListener("click", () => {
      if (!state.loading && state.activated) {
        void extractAssets();
      }
    });

    els.downloadAllBtn?.addEventListener("click", () => {
      if (!state.loading && state.activated) {
        void downloadAllVisible();
      }
    });

    els.tabButtons.forEach((button) => {
      button.addEventListener("click", () => {
        const nextTab = button.dataset.tab;
        if (!nextTab || nextTab === state.activeTab) return;
        state.activeTab = nextTab;
        renderTabs();
      });
    });

    try {
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== "local") return;
        const activationChange = changes?.isActivated;
        if (!activationChange) return;
        if (state.activationRefreshInFlight) return;

        const nextActivated = Boolean(activationChange.newValue);
        if (!nextActivated || state.activated) return;

        void refreshActivation();
      });
    } catch (_) {}
  }

  async function init() {
    bindEvents();
    renderTabs();
    await refreshActivation();

    try {
      els.bootSplash?.classList.add("hidden");
    } catch (_) {}
  }

  void init();
})();
