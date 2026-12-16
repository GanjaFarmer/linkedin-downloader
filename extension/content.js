// Content script for LinkedIn Downloader
(function () {
  const logger = (globalThis.Logger && globalThis.Logger.createLogger("[LinkedIn Content]")) || console;

  const MAX_POSTS = 80;
  const MIN_VISIBLE_CARD_AREA = 4000;
  const INLINE_STYLE_ID = "serp-linkedin-inline-actions-style";
  const INLINE_CONTAINER_ATTR = "data-serp-li-actions";
  const INLINE_VIDEO_BUTTON_ATTR = "data-serp-li-video-btn";
  const MAIN_FEED_SELECTOR = [
    'div[data-testid="mainFeed"][role="list"]',
    '[data-testid="mainFeed"][data-component-type="LazyColumn"]',
  ].join(", ");
  const PRIMARY_POST_ROOT_SELECTOR = [
    `${MAIN_FEED_SELECTOR} > [role="listitem"]`,
    `${MAIN_FEED_SELECTOR} [role="listitem"][componentkey]`,
    '[role="listitem"][componentkey*="FeedType_MAIN_FEED"]',
    '[data-view-name="feed-full-update"]',
    ".feed-shared-update-v2",
    ".occludable-update",
  ].join(", ");
  const POST_ROOT_SELECTOR = [
    PRIMARY_POST_ROOT_SELECTOR,
    '[data-urn*="urn:li:activity:"]',
    '[data-activity-urn*="urn:li:activity:"]',
    '[data-view-tracking-scope*="FeedUpdateServedEvent"]',
  ].join(", ");
  const MEDIA_WRAPPER_SELECTOR = [
    '[data-sources]',
    ".update-components-linkedin-video",
    ".update-components-video",
    ".update-components-image",
    '[class*="update-components-video"]',
    '[class*="feed-shared-update-v2__content"]',
    '[class*="feed-shared-image"]',
    '[class*="update-components-image"]',
    '[class*="feed-shared-linkedin-video"]',
    '[class*="video"]',
    '[class*="image"]',
    "figure",
  ].join(", ");
  const TEXT_EXCLUDE_SELECTOR = [
    "button",
    "svg",
    "video",
    "audio",
    "input",
    "textarea",
    "label",
    "nav",
    "footer",
    "aside",
    '[role="button"]',
    '[role="dialog"]',
    '[aria-live]',
    '[data-control-name]',
    '[class*="caption"]',
    '[class*="subtitle"]',
    '[class*="transcript"]',
    '[class*="closed-caption"]',
    '[class*="video-control"]',
    '[class*="video-controls"]',
    '[class*="media-control"]',
    `[${INLINE_CONTAINER_ATTR}="1"]`,
    `[${INLINE_VIDEO_BUTTON_ATTR}="1"]`,
  ].join(", ");
  const TEXT_SELECTOR_SCORES = [
    ['[data-testid="expandable-text-box"]', 560],
    ['[data-testid*="expandable-text"]', 550],
    ['[data-view-name="feed-commentary"]', 520],
    [".update-components-text", 510],
    ['[class*="update-components-text-view"]', 505],
    ['[class*="update-components-text"]', 500],
    ['.feed-shared-inline-show-more-text', 495],
    ['[class*="feed-shared-text-view"]', 490],
    ['[class*="feed-shared-update-v2__description"]', 480],
    ['[class*="feed-shared-update-v2__commentary"]', 460],
    ['[class*="feed-shared-inline-show-more-text"]', 450],
    ['[class*="attributed-text-segment-list__container"]', 430],
    ['[class*="attributed-text-segment-list__content"]', 420],
    ['[data-test-id*="commentary"]', 380],
  ];
  const EXPAND_TEXT_SELECTOR = [
    ".feed-shared-inline-show-more-text__see-more-less-toggle.see-more",
    'button[aria-expanded="false"]',
    '[aria-label*="see more" i]',
    '[aria-label*="show more" i]',
  ].join(", ");
  const IMAGE_EXCLUDE_PATTERNS = [
    /profile-displayphoto/i,
    /profile-displaybackgroundimage/i,
    /company-logo/i,
    /ghost/i,
    /emoji/i,
    /sprite/i,
    /icon/i,
    /ads?/i,
  ];
  const VIDEO_STREAM_PATTERNS = [
    /dms\.licdn\.com\/playlist\/vid\/dash\//i,
    /\.mp4(\?|$)/i,
  ];
  const NOISE_TEXT_PATTERNS = [
    /^(like|comment|repost|send|share|follow|message|connect|promoted|sponsored)$/i,
    /^(see more|show more|read more|expand)$/i,
    /captions settings dialog/i,
    /subtitles settings dialog/i,
    /opens captions/i,
    /opens subtitles/i,
    /play video/i,
    /pause video/i,
    /seek slider/i,
    /mute/i,
    /unmute/i,
  ];

  function domainMatchesLinkedIn(hostname) {
    const host = String(hostname || "").toLowerCase();
    return host.endsWith("linkedin.com");
  }

  function isSupportedLinkedInPage() {
    const path = String(window.location.pathname || "").toLowerCase();
    if (/^\/feed(?:\/|$)/.test(path)) return true;
    if (/\/feed\/update\//.test(path)) return true;
    if (/\/posts\//.test(path)) return true;
    if (/\/video\//.test(path)) return true;
    if (/\/recent-activity\//.test(path)) return true;
    return Boolean(document.querySelector(POST_ROOT_SELECTOR));
  }

  function stripHtml(input) {
    const html = String(input || "");
    if (!html.trim()) return "";
    const temp = document.createElement("div");
    temp.innerHTML = html;
    return (temp.textContent || "").replace(/\s+/g, " ").trim();
  }

  function normalizeText(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  function looksLikeExpandButton(button) {
    if (!(button instanceof HTMLElement)) return false;

    const ariaLabel = normalizeText(button.getAttribute("aria-label") || "");
    if (/\b(see|show|read)\s+more\b/i.test(ariaLabel)) return true;

    const text = normalizeText(button.innerText || button.textContent || "");
    if (!text) return false;
    if (/^(?:see|show|read)\s+more$/i.test(text)) return true;
    if (/^(?:…|\.\.\.)\s*more$/i.test(text)) return true;
    return false;
  }

  function expandVisibleText(root = document) {
    if (!(root instanceof Element) && root !== document) return;

    const scope = root === document ? document : root;
    scope.querySelectorAll(EXPAND_TEXT_SELECTOR).forEach((button) => {
      if (!(button instanceof HTMLElement)) return;
      if (!isVisibleElement(button)) return;
      if (button.getAttribute("aria-expanded") === "true") return;
      if (!looksLikeExpandButton(button)) return;
      try {
        button.click();
      } catch (_) {}
    });
  }

  function isVisibleElement(element) {
    if (!(element instanceof Element)) return false;
    if (element.closest?.('[hidden], [aria-hidden="true"]')) return false;

    try {
      const style = window.getComputedStyle(element);
      if (!style) return true;
      return style.display !== "none" && style.visibility !== "hidden";
    } catch (_) {
      return true;
    }
  }

  function visibleAreaOfElement(element) {
    if (!(element instanceof Element) || typeof element.getBoundingClientRect !== "function") return 0;
    const rect = element.getBoundingClientRect();
    if (!Number.isFinite(rect?.left) || !Number.isFinite(rect?.top)) return 0;

    const width = Math.max(0, Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0));
    const height = Math.max(0, Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0));
    return width * height;
  }

  function cardViewportMetrics(card) {
    if (!(card instanceof Element)) {
      return { visibleArea: 0, top: Number.POSITIVE_INFINITY, ratio: 0 };
    }

    const rect = card.getBoundingClientRect();
    const visibleArea = visibleAreaOfElement(card);
    const totalArea = Math.max(1, Math.abs((rect.width || 0) * (rect.height || 0)));
    const ratio = visibleArea / totalArea;

    return {
      visibleArea,
      top: Number.isFinite(rect.top) ? rect.top : Number.POSITIVE_INFINITY,
      ratio,
    };
  }

  function toAbsoluteUrl(value) {
    const raw = String(value || "").trim();
    if (!raw) return null;
    try {
      return new URL(raw, window.location.href).toString();
    } catch (_) {
      return null;
    }
  }

  function decodeLinkedInRedirect(urlValue) {
    const absolute = toAbsoluteUrl(urlValue);
    if (!absolute) return null;
    try {
      const parsed = new URL(absolute);
      if (parsed.pathname === "/redir/redirect") {
        const target = parsed.searchParams.get("url");
        const resolved = toAbsoluteUrl(target);
        if (resolved) return resolved;
      }
    } catch (_) {}
    return absolute;
  }

  function extensionFromUrl(url) {
    try {
      const pathname = new URL(url).pathname;
      const match = pathname.match(/\.([a-z0-9]{2,6})$/i);
      if (match?.[1]) return match[1].toLowerCase();
    } catch (_) {}
    return "";
  }

  function titleFromText(text, fallback) {
    const cleaned = stripHtml(text);
    if (!cleaned) return fallback;
    return cleaned.length > 70 ? `${cleaned.slice(0, 69)}...` : cleaned;
  }

  function firstMatchingHref(card, patterns, fallbackToFirst = true) {
    const seen = new Set();
    const links = Array.from(card.querySelectorAll("a[href]"))
      .map((a) => decodeLinkedInRedirect(a.getAttribute("href")))
      .filter(Boolean)
      .filter((href) => {
        if (seen.has(href)) return false;
        seen.add(href);
        return true;
      });

    for (const pattern of patterns) {
      const found = links.find((href) => pattern.test(href));
      if (found) return found;
    }
    return fallbackToFirst ? links[0] || null : null;
  }

  function extractActivityId(value) {
    const match = String(value || "").match(/activity:(\d+)/i);
    return match?.[1] || null;
  }

  function decodeTrackingScopePayload(rawScope) {
    const source = String(rawScope || "");
    if (!source) return "";

    const directMatch = source.match(/updateUrn\\?"?\s*:\s*\\?"urn:li:activity:(\d+)/i);
    if (directMatch?.[1]) {
      return `{"updateUrn":"urn:li:activity:${directMatch[1]}"}`;
    }

    const byteMatch = source.match(/"data":\[(.*?)\]/);
    if (!byteMatch?.[1]) return "";

    const bytes = byteMatch[1]
      .split(",")
      .map((value) => Number.parseInt(String(value).trim(), 10))
      .filter((value) => Number.isInteger(value) && value >= 0 && value <= 255);

    if (!bytes.length) return "";

    let decoded = "";
    for (let index = 0; index < bytes.length; index += 4096) {
      decoded += String.fromCharCode(...bytes.slice(index, index + 4096));
    }
    return decoded;
  }

  function extractActivityIdFromTrackingScope(card) {
    if (!(card instanceof Element)) return null;

    const scopes = [];
    if (card.hasAttribute?.("data-view-tracking-scope")) {
      scopes.push(card.getAttribute("data-view-tracking-scope"));
    }

    card.querySelectorAll("[data-view-tracking-scope]").forEach((node) => {
      scopes.push(node.getAttribute("data-view-tracking-scope"));
    });

    for (const scope of scopes) {
      const raw = String(scope || "");
      if (!raw) continue;

      const directMatch = raw.match(/updateUrn\\?"?\s*:\s*\\?"urn:li:activity:(\d+)/i);
      if (directMatch?.[1]) return directMatch[1];

      const decoded = decodeTrackingScopePayload(raw);
      const payloadMatch = decoded.match(/"updateUrn"\s*:\s*"urn:li:activity:(\d+)"/i);
      if (payloadMatch?.[1]) return payloadMatch[1];
    }

    return null;
  }

  function extractPermalink(card) {
    const preferred = firstMatchingHref(card, [
      /\/feed\/update\/urn:li:(?:activity|share):\d+/i,
      /\/posts\/[^/?#]+/i,
      /\/video\//i,
    ], false);
    if (preferred) return preferred;

    const urnNode = card.querySelector('[data-urn*="urn:li:activity:"]');
    const urn = urnNode?.getAttribute("data-urn") || "";
    const activityId = extractActivityId(urn) || extractActivityIdFromTrackingScope(card);
    if (activityId) {
      return `https://www.linkedin.com/feed/update/urn:li:activity:${activityId}/`;
    }

    if (/\/feed\/update\/urn:li:activity:\d+/i.test(window.location.href) || /\/posts\//i.test(window.location.href)) {
      return window.location.href;
    }

    return null;
  }

  function extractCardComponentKey(card) {
    if (!(card instanceof Element)) return "";
    return String(card.getAttribute("componentkey") || "").trim();
  }

  function buildCardPostKey(card, permalink, activityId, index) {
    const componentKey = extractCardComponentKey(card);
    if (activityId) return `activity:${activityId}`;
    if (componentKey) return `component:${componentKey}`;
    if (permalink) return `permalink:${permalink}`;
    const dataId = normalizeText(card?.getAttribute?.("data-id") || "");
    if (dataId) return `data-id:${dataId}`;
    return `card:${index}`;
  }

  function extractAuthor(card) {
    const profileLink = firstMatchingHref(card, [
      /\/in\//i,
      /\/company\//i,
      /\/school\//i,
    ]);

    if (profileLink) {
      const anchor = Array.from(card.querySelectorAll("a[href]")).find((a) => {
        const href = decodeLinkedInRedirect(a.getAttribute("href"));
        return href === profileLink;
      });
      const name = stripHtml(anchor?.textContent || "");
      if (name && name.length > 1 && name.length < 120) return name;
    }

    const heading = card.querySelector("h1, h2, h3, h4, strong");
    const headingText = stripHtml(heading?.textContent || "");
    if (headingText && headingText.length < 120) return headingText;

    return "LinkedIn Creator";
  }

  function looksLikeNoiseText(text) {
    const normalized = normalizeText(text);
    if (!normalized) return true;
    return NOISE_TEXT_PATTERNS.some((pattern) => pattern.test(normalized));
  }

  function extractNodeText(node) {
    if (!(node instanceof Element)) return "";

    const parts = [];
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, {
      acceptNode(textNode) {
        const parent = textNode?.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (!isVisibleElement(parent)) return NodeFilter.FILTER_REJECT;
        if (parent.closest(TEXT_EXCLUDE_SELECTOR)) {
          return NodeFilter.FILTER_REJECT;
        }

        const value = normalizeText(textNode.textContent || "");
        if (!value) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    while (walker.nextNode()) {
      const value = normalizeText(walker.currentNode?.textContent || "");
      if (!value) continue;
      parts.push(value);
    }

    return normalizeText(parts.join(" "));
  }

  function scoreTextCandidate(node, text, bonus) {
    let score = Number(text.length || 0) + Number(bonus || 0);
    if (/[.!?]/.test(text)) score += 20;
    if (/#\w+/.test(text)) score += 18;
    if (/@\w+/.test(text)) score += 8;
    if ((text.match(/\s+/g) || []).length >= 6) score += 18;
    if (node?.querySelector?.("a[href*='/hashtag/']")) score += 12;
    if (node?.querySelector?.("br")) score += 10;
    if (node?.matches?.('[data-view-name="feed-commentary"]')) score += 80;
    return score;
  }

  function addTextCandidate(candidates, seenTexts, node, bonus) {
    if (!(node instanceof Element)) return;
    if (node.closest?.('[data-serp-li-actions="1"]')) return;

    const text = extractNodeText(node);
    if (!text || text.length < 20) return;
    if (looksLikeNoiseText(text)) return;
    if ((text.match(/\b\w+\b/g) || []).length < 4) return;

    const seenKey = text.toLowerCase();
    if (seenTexts.has(seenKey)) return;
    seenTexts.add(seenKey);

    candidates.push({
      text,
      score: scoreTextCandidate(node, text, bonus),
    });
  }

  function extractPostText(card) {
    const candidates = [];
    const seenTexts = new Set();

    TEXT_SELECTOR_SCORES.forEach(([selector, bonus]) => {
      card.querySelectorAll(selector).forEach((node) => addTextCandidate(candidates, seenTexts, node, bonus));
    });

    if (!candidates.length) {
      card
        .querySelectorAll(
          'p, [dir="ltr"], [class*="break-words"], [class*="feed-shared-text"], [class*="attributed-text-segment-list"]'
        )
        .forEach((node) => {
          if (node.children.length > 6) return;
          addTextCandidate(candidates, seenTexts, node, 120);
        });
    }

    candidates.sort((a, b) => b.score - a.score || b.text.length - a.text.length);
    return candidates[0]?.text || "";
  }

  function isLikelyPostImage(url, imgEl) {
    if (!url || !/^https?:\/\//i.test(url)) return false;
    if (IMAGE_EXCLUDE_PATTERNS.some((pattern) => pattern.test(url))) return false;

    const width = Number(imgEl?.naturalWidth || imgEl?.getAttribute("width") || 0);
    const height = Number(imgEl?.naturalHeight || imgEl?.getAttribute("height") || 0);
    if ((width && width < 120) || (height && height < 120)) return false;

    if (/media\.licdn\.com\/dms\/image\//i.test(url)) return true;
    if (/feedshare-|article-share-|videocover-|learning-public-cropped/i.test(url)) return true;

    return width >= 240 || height >= 240;
  }

  function findBestVideoThumbnail(card, videoEl) {
    const directPoster = decodeLinkedInRedirect(videoEl?.poster || videoEl?.getAttribute?.("poster"));
    if (directPoster) return directPoster;

    const bestImage =
      Array.from(card.querySelectorAll("img"))
        .map((imgEl) => ({
          imgEl,
          url: decodeLinkedInRedirect(imgEl.currentSrc || imgEl.src || imgEl.getAttribute("src")),
        }))
        .find(({ imgEl, url }) => {
          if (!url || !isLikelyPostImage(url, imgEl)) return false;
          return /videocover-|video/i.test(url) || imgEl.closest?.('[class*="video"]');
        }) ||
      Array.from(card.querySelectorAll("img"))
        .map((imgEl) => ({
          imgEl,
          url: decodeLinkedInRedirect(imgEl.currentSrc || imgEl.src || imgEl.getAttribute("src")),
        }))
        .find(({ imgEl, url }) => isLikelyPostImage(url, imgEl));

    if (bestImage?.url) return bestImage.url;

    const ogImage = decodeLinkedInRedirect(document.querySelector('meta[property="og:image"]')?.getAttribute("content"));
    return ogImage || null;
  }

  function collectCardImages(card, meta, index) {
    const seen = new Set();
    const images = [];

    card.querySelectorAll("img").forEach((imgEl, imageIndex) => {
      const raw = imgEl.currentSrc || imgEl.src || imgEl.getAttribute("src");
      const url = decodeLinkedInRedirect(raw);
      if (!url || seen.has(url)) return;
      if (!isLikelyPostImage(url, imgEl)) return;
      seen.add(url);

      images.push({
        id: `image:${meta.postKey || meta.activityId || index}:${imageIndex}:${url}`,
        type: "image",
        title: meta.title,
        url,
        extension: extensionFromUrl(url) || "jpg",
        source: "Feed image",
        author: meta.author,
        permalink: meta.permalink,
        postKey: meta.postKey,
        pageUrl: window.location.href,
        published: null,
      });
    });

    return images;
  }

  function parseDataSources(card) {
    const entries = [];
    card.querySelectorAll("[data-sources]").forEach((node) => {
      const raw = node.getAttribute("data-sources");
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        list.forEach((entry) => {
          const candidate = decodeLinkedInRedirect(entry?.src || entry?.url || entry?.file || "");
          if (!candidate) return;
          entries.push({
            url: candidate,
            thumbnail:
              decodeLinkedInRedirect(entry?.poster || entry?.thumbnail || entry?.still || entry?.image || "") || null,
          });
        });
      } catch (_) {}
    });
    return entries;
  }

  function extractLinkedInVideoToken(value) {
    const input = String(value || "");
    if (!input) return null;

    const match =
      input.match(/(?:playlist\/(?:vid\/)?(?:dash|v2)\/|\/dms\/image\/|urn:li:video:)([A-Z0-9]{8,})/i) ||
      input.match(/\/([A-Z0-9]{8,})\/videocover/i);
    return match?.[1] ? String(match[1]).toUpperCase() : null;
  }

  function collectCardVideoTokens(card, meta) {
    const tokens = new Set();

    const addValue = (value) => {
      const token = extractLinkedInVideoToken(value);
      if (token) tokens.add(token);
    };

    addValue(meta?.thumbnail);
    addValue(meta?.permalink);
    addValue(card?.getAttribute?.("data-urn"));
    addValue(card?.getAttribute?.("data-activity-urn"));
    addValue(card?.getAttribute?.("data-id"));

    card.querySelectorAll("video, img, a[href], [data-sources], [poster], [src]").forEach((node) => {
      if (!(node instanceof Element)) return;
      addValue(node.getAttribute("src"));
      addValue(node.getAttribute("poster"));
      addValue(node.getAttribute("href"));
      addValue(node.getAttribute("data-sources"));
    });

    return tokens;
  }

  function collectCardVideos(card, meta, index) {
    const seen = new Set();
    const videos = [];

    card.querySelectorAll("video").forEach((videoEl, videoIndex) => {
      const rawSources = [
        videoEl.currentSrc,
        videoEl.src,
        videoEl.getAttribute("src"),
        ...Array.from(videoEl.querySelectorAll("source")).map((source) => source.src || source.getAttribute("src")),
      ];

      const url = rawSources.map((value) => decodeLinkedInRedirect(value)).find(Boolean) || null;
      if (!url || seen.has(url)) return;
      seen.add(url);

      const poster = findBestVideoThumbnail(card, videoEl);
      videos.push({
        id: `video:element:${meta.postKey || meta.activityId || index}:${videoIndex}:${url}`,
        type: "video",
        title: meta.title,
        url,
        extension: extensionFromUrl(url) || (url.startsWith("blob:") ? "blob" : "mp4"),
        source: url.startsWith("blob:") ? "In-page blob stream" : "Video element",
        author: meta.author,
        permalink: meta.permalink,
        postKey: meta.postKey,
        pageUrl: window.location.href,
        thumbnail: poster || null,
        published: null,
      });
    });

    parseDataSources(card).forEach((entry, sourceIndex) => {
      const url = entry?.url || null;
      if (!url || seen.has(url)) return;
      seen.add(url);
      videos.push({
        id: `video:data:${meta.postKey || meta.activityId || index}:${sourceIndex}:${url}`,
        type: "video",
        title: meta.title,
        url,
        extension: extensionFromUrl(url) || "mp4",
        source: "Embedded source metadata",
        author: meta.author,
        permalink: meta.permalink,
        postKey: meta.postKey,
        pageUrl: window.location.href,
        thumbnail: entry?.thumbnail || meta.thumbnail || null,
        published: null,
      });
    });

    return videos;
  }

  function collectPerformanceVideoStreams(entries) {
    const seen = new Set();
    const videos = [];
    const pageThumbnail = decodeLinkedInRedirect(document.querySelector('meta[property="og:image"]')?.getAttribute("content"));

    (Array.isArray(entries) ? entries : []).forEach((entry, index) => {
      const url = decodeLinkedInRedirect(entry?.name);
      if (!url) return;
      if (!VIDEO_STREAM_PATTERNS.some((pattern) => pattern.test(url))) return;

      const key = extractVideoIdFromUrl(url) || url;
      if (seen.has(key)) return;
      seen.add(key);

      videos.push({
        id: `video:stream:${key}:${index}`,
        type: "video",
        title: key.startsWith("D") ? `LinkedIn Video ${key}` : "LinkedIn Video Stream",
        url,
        extension: extensionFromUrl(url) || (url.includes("/playlist/vid/dash/") ? "mp4" : "mp4"),
        source: "Detected stream request",
        author: "LinkedIn",
        permalink: window.location.href,
        pageUrl: window.location.href,
        thumbnail: pageThumbnail || null,
        published: null,
      });
    });

    return videos;
  }

  function collectMatchedPerformanceStreams(card, meta, index, performanceEntries) {
    const tokens = collectCardVideoTokens(card, meta);
    if (!tokens.size) return [];

    return collectPerformanceVideoStreams(performanceEntries)
      .filter((asset) => tokens.has(extractLinkedInVideoToken(asset?.url || "")))
      .map((asset, matchIndex) => ({
        ...asset,
        id: `video:matched-stream:${meta.postKey || meta.activityId || index}:${matchIndex}:${asset.url}`,
        title: meta.title,
        author: meta.author,
        permalink: meta.permalink,
        postKey: meta.postKey,
        pageUrl: window.location.href,
        thumbnail: meta.thumbnail || asset.thumbnail || null,
        source: "Detected feed video stream",
      }));
  }

  function getVideoSourceSet(videoEl) {
    return new Set(
      [
        videoEl?.currentSrc,
        videoEl?.src,
        videoEl?.getAttribute?.("src"),
        ...Array.from(videoEl?.querySelectorAll?.("source") || []).map((source) => source.src || source.getAttribute("src")),
      ]
        .map((value) => decodeLinkedInRedirect(value))
        .filter(Boolean)
    );
  }

  function resolveVideoAssetsForElement(card, videoEl, index) {
    const assets = extractAssetsFromCard(card, index).videos || [];
    if (!assets.length) return [];

    const liveSources = getVideoSourceSet(videoEl);
    if (liveSources.size) {
      const exactMatches = assets.filter((asset) => liveSources.has(asset?.url || ""));
      if (exactMatches.length) return exactMatches;
    }

    const livePoster = decodeLinkedInRedirect(videoEl?.poster || videoEl?.getAttribute?.("poster"));
    if (livePoster) {
      const posterMatches = assets.filter((asset) => asset?.thumbnail && asset.thumbnail === livePoster);
      if (posterMatches.length) return posterMatches;
    }

    if (assets.length === 1) return assets;

    const directAssets = assets.filter((asset) => asset?.source !== "Detected stream request");
    return directAssets.length ? directAssets : assets;
  }

  function findVideoMountWrapper(card, videoEl) {
    if (!(videoEl instanceof Element)) return card;
    return videoEl.closest(MEDIA_WRAPPER_SELECTOR) || videoEl.parentElement || card;
  }

  function collectVideoMountWrappers(card) {
    const wrappers = [];
    const seen = new Set();

    card.querySelectorAll("video, .update-components-linkedin-video, .update-components-video").forEach((node) => {
      if (!(node instanceof Element)) return;
      const wrapper = node.matches("video") ? findVideoMountWrapper(card, node) : node.closest(MEDIA_WRAPPER_SELECTOR) || node;
      if (!(wrapper instanceof Element)) return;
      if (seen.has(wrapper)) return;
      seen.add(wrapper);
      wrappers.push(wrapper);
    });

    return wrappers;
  }

  function extractVideoIdFromUrl(url) {
    const match = String(url || "").match(/playlist\/vid\/(?:dash|v2)\/([^/?#]+)/i);
    return match?.[1] || null;
  }

  function cardContainsRealFeedSignals(card) {
    if (!(card instanceof Element)) return false;

    const componentKey = extractCardComponentKey(card);
    const permalink = extractPermalink(card) || "";
    const activityId =
      extractActivityId(card.getAttribute?.("data-urn") || card.getAttribute?.("data-activity-urn") || "") ||
      extractActivityId(permalink) ||
      extractActivityIdFromTrackingScope(card);
    const inMainFeed = Boolean(card.closest(MAIN_FEED_SELECTOR));
    const hasMedia = Boolean(card.querySelector("video, img, .update-components-linkedin-video, .update-components-video"));
    const hasText = extractPostText(card).length >= 20;
    const hasFeedTracking =
      String(card.getAttribute?.("data-view-tracking-scope") || "").includes("FeedUpdateServedEvent") ||
      Boolean(card.querySelector('[data-view-tracking-scope*="FeedUpdateServedEvent"]'));
    const hasExplicitPermalink = /\/feed\/update\/urn:li:(?:activity|share):\d+/i.test(permalink) || /\/posts\//i.test(permalink);

    if (/FeedType_MAIN_FEED/i.test(componentKey)) return true;
    if (activityId) return true;
    if (hasFeedTracking) return true;

    if (/^auto-component-/i.test(componentKey) && !hasMedia && !hasText && !hasExplicitPermalink) {
      return false;
    }

    if (inMainFeed && (hasMedia || hasText || hasExplicitPermalink)) return true;
    if (!inMainFeed && (hasMedia || hasText || hasExplicitPermalink)) return true;
    return false;
  }

  function cardHasPotentialAssets(card) {
    if (!(card instanceof Element)) return false;
    if (card.matches?.("main, body, html")) return false;
    if (card.matches?.(`[${INLINE_CONTAINER_ATTR}="1"], [${INLINE_VIDEO_BUTTON_ATTR}="1"]`)) return false;
    if (!cardContainsRealFeedSignals(card)) return false;
    if (card.querySelector("video")) return true;
    if (card.querySelector(".update-components-linkedin-video, .update-components-video")) return true;
    if (card.querySelector("img")) return true;
    if (card.querySelector('[data-view-name="feed-commentary"]')) return true;
    if (card.querySelector('[data-testid="expandable-text-box"]')) return true;
    return Boolean(extractPermalink(card) || extractPostText(card));
  }

  function addCardCandidate(candidates, card) {
    if (!(card instanceof Element)) return;
    if (!cardHasPotentialAssets(card)) return;

    for (let index = 0; index < candidates.length; index += 1) {
      const existing = candidates[index];
      if (existing === card) return;
      if (existing.contains(card)) {
        candidates[index] = card;
        return;
      }
      if (card.contains(existing)) {
        return;
      }
    }

    candidates.push(card);
  }

  function buildPostCards() {
    const candidates = [];
    const mainFeed = document.querySelector(MAIN_FEED_SELECTOR);

    if (mainFeed) {
      Array.from(mainFeed.querySelectorAll('[role="listitem"][componentkey], [role="listitem"]')).forEach((node) => {
        addCardCandidate(candidates, node);
      });
    }

    Array.from(document.querySelectorAll(PRIMARY_POST_ROOT_SELECTOR)).forEach((node) => {
      addCardCandidate(candidates, node);
    });

    Array.from(document.querySelectorAll('[data-urn*="urn:li:activity:"]')).forEach((node) => {
      const card =
        node.closest?.(PRIMARY_POST_ROOT_SELECTOR) ||
        node.closest?.("article") ||
        node.closest?.("li") ||
        node;
      addCardCandidate(candidates, card);
    });

    // Public (signed-out) post pages wrap the post in <article data-activity-urn="urn:li:activity:...">.
    Array.from(document.querySelectorAll('article[data-activity-urn*="urn:li:activity:"]')).forEach((node) => {
      addCardCandidate(candidates, node);
    });

    Array.from(document.querySelectorAll('[data-view-tracking-scope*="FeedUpdateServedEvent"]')).forEach((node) => {
      const card =
        node.closest?.('[role="listitem"][componentkey]') ||
        node.closest?.('[role="listitem"]') ||
        node.closest?.(PRIMARY_POST_ROOT_SELECTOR) ||
        node;
      addCardCandidate(candidates, card);
    });

    if (!candidates.length) {
      Array.from(document.querySelectorAll("main [role='listitem'], main li, main article")).forEach((item) =>
        addCardCandidate(candidates, item)
      );
    }

    const ranked = candidates
      .map((card) => ({
        card,
        metrics: cardViewportMetrics(card),
      }))
      .filter(({ card }) => card instanceof Element)
      .sort((a, b) => {
        if (b.metrics.visibleArea !== a.metrics.visibleArea) {
          return b.metrics.visibleArea - a.metrics.visibleArea;
        }
        return a.metrics.top - b.metrics.top;
      });

    const visible = ranked.filter(({ metrics }) => metrics.visibleArea >= MIN_VISIBLE_CARD_AREA || metrics.ratio >= 0.08);
    const selected = visible.length ? visible : ranked;
    return selected.slice(0, MAX_POSTS).map(({ card }) => card);
  }

  function extractAssetsFromCard(card, index = 0) {
    const permalink = extractPermalink(card);
    const activityId =
      extractActivityId(permalink || card.getAttribute?.("data-urn") || card.getAttribute?.("data-activity-urn") || "") || extractActivityIdFromTrackingScope(card);
    const postKey = buildCardPostKey(card, permalink, activityId, index);
    const author = extractAuthor(card);
    const text = extractPostText(card);
    const title = titleFromText(text, `${author} post ${index + 1}`);
    const thumbnail = findBestVideoThumbnail(card, card.querySelector("video"));
    const performanceEntries = typeof performance?.getEntriesByType === "function" ? performance.getEntriesByType("resource").slice(-180) : [];

    const meta = {
      title,
      author,
      permalink,
      activityId,
      postKey,
      thumbnail,
    };

    const texts = [];
    if (text) {
      texts.push({
        id: `text:${postKey}`,
        type: "text",
        title,
        text,
        source: "Post content",
        author,
        permalink,
        postKey,
        pageUrl: window.location.href,
        published: null,
      });
    }

    const directVideos = collectCardVideos(card, meta, index);
    const streamVideos = directVideos.length ? [] : collectMatchedPerformanceStreams(card, meta, index, performanceEntries);

    return {
      meta,
      texts,
      images: collectCardImages(card, meta, index),
      videos: mergeAssets([...directVideos, ...streamVideos]).videos,
    };
  }

  function mergeAssets(assets) {
    const videos = new Map();
    const images = new Map();
    const texts = new Map();

    const qualityScore = (asset) => {
      const url = String(asset?.url || "");
      let score = 0;
      if (/^https?:\/\//i.test(url)) score += 10;
      if (/\.mp4(\?|$)/i.test(url)) score += 8;
      if (/playlist\/vid\/v2\//i.test(url)) score += 6;
      if (url.startsWith("blob:")) score -= 4;
      if (String(asset?.source || "").includes("Detected stream")) score += 2;
      if (asset?.thumbnail) score += 1;
      return score;
    };

    const videoMergeKey = (asset) => {
      const postKey = asset?.postKey || asset?.permalink || "";
      const token =
        extractLinkedInVideoToken(asset?.url || "") ||
        extractLinkedInVideoToken(asset?.thumbnail || "") ||
        extractVideoIdFromUrl(asset?.url || "") ||
        normalizeText(asset?.thumbnail || "") ||
        normalizeText(asset?.title || "");
      return `video:${postKey}:${token || asset?.url || ""}`;
    };

    assets.forEach((asset) => {
      if (!asset) return;

      let key = `${asset.type}:${asset.url || ""}`;
      if (asset.type === "text") {
        key = `text:${asset.postKey || asset.permalink || ""}:${asset.text || ""}`;
      } else if (asset.type === "image") {
        key = `image:${asset.postKey || asset.permalink || ""}:${asset.url || asset.title || ""}`;
      } else if (asset.type === "video") {
        key = videoMergeKey(asset);
      }

      if (asset.type === "video") {
        const existing = videos.get(key);
        if (!existing || qualityScore(asset) > qualityScore(existing)) {
          videos.set(key, asset);
        }
      } else if (asset.type === "image") {
        if (!images.has(key)) images.set(key, asset);
      } else if (asset.type === "text") {
        if (!texts.has(key)) texts.set(key, asset);
      }
    });

    return {
      page: {
        url: window.location.href,
        title: document.title || "LinkedIn",
      },
      counts: {
        videos: videos.size,
        images: images.size,
        texts: texts.size,
      },
      videos: Array.from(videos.values()),
      images: Array.from(images.values()),
      texts: Array.from(texts.values()),
    };
  }

  async function extractLinkedInAssets() {
    if (!domainMatchesLinkedIn(window.location.hostname)) {
      throw new Error("This page is not a supported LinkedIn domain.");
    }

    if (!isSupportedLinkedInPage()) {
      throw new Error("Open a LinkedIn feed or post page before scanning.");
    }

    expandVisibleText(document);

    const cards = buildPostCards();
    const assets = [];

    cards.forEach((card, index) => {
      const cardAssets = extractAssetsFromCard(card, index);
      cardAssets.texts.forEach((item) => assets.push(item));
      cardAssets.images.forEach((item) => assets.push(item));
      cardAssets.videos.forEach((item) => assets.push(item));
    });

    logger.log("LinkedIn extraction complete", { cards: cards.length, total: assets.length });
    return mergeAssets(assets);
  }

  async function triggerPageDownload(url, filename) {
    if (!url) {
      throw new Error("No URL provided for in-page download.");
    }

    const anchor = document.createElement("a");
    anchor.href = String(url);
    anchor.download = String(filename || "");
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }

  function ensureInlineStyles() {
    if (document.getElementById(INLINE_STYLE_ID)) return;

    const style = document.createElement("style");
    style.id = INLINE_STYLE_ID;
    style.textContent = `
      [${INLINE_CONTAINER_ATTR}="1"] {
        position: absolute;
        top: 10px;
        right: 56px;
        z-index: 2147483646;
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        max-width: calc(100% - 72px);
        pointer-events: auto;
      }

      [${INLINE_CONTAINER_ATTR}="1"] button,
      [${INLINE_VIDEO_BUTTON_ATTR}="1"] {
        border: 0;
        border-radius: 999px;
        padding: 6px 10px;
        font: 600 12px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        cursor: pointer;
        color: #ffffff;
        background: linear-gradient(135deg, #0077b5, #005e93);
        box-shadow: 0 6px 14px rgba(0, 119, 181, 0.18);
        pointer-events: auto;
      }

      [${INLINE_CONTAINER_ATTR}="1"] button:hover,
      [${INLINE_VIDEO_BUTTON_ATTR}="1"]:hover {
        filter: brightness(1.05);
      }

      [${INLINE_CONTAINER_ATTR}="1"] button[data-variant="image"] {
        background: linear-gradient(135deg, #0a8fdc, #0067a8);
      }

      [${INLINE_CONTAINER_ATTR}="1"] button[data-variant="text"] {
        background: linear-gradient(135deg, #1b9960, #0f7e4c);
      }

      [${INLINE_CONTAINER_ATTR}="1"] button:disabled,
      [${INLINE_VIDEO_BUTTON_ATTR}="1"]:disabled {
        opacity: 0.72;
        cursor: progress;
      }
    `;
    document.documentElement.appendChild(style);
  }

  function applyInlineButtonAppearance(button, variant) {
    if (!(button instanceof HTMLElement)) return;

    const background =
      variant === "text"
        ? "linear-gradient(135deg, #1b9960, #0f7e4c)"
        : variant === "image"
          ? "linear-gradient(135deg, #0a8fdc, #0067a8)"
          : "linear-gradient(135deg, #0077b5, #005e93)";

    const styles = {
      display: "inline-flex",
      "align-items": "center",
      "justify-content": "center",
      gap: "6px",
      padding: "6px 10px",
      border: "0",
      "border-radius": "999px",
      background,
      color: "#ffffff",
      opacity: "1",
      "text-shadow": "0 1px 1px rgba(0,0,0,0.22)",
      "box-shadow": "0 6px 14px rgba(0, 119, 181, 0.18)",
      cursor: "pointer",
      "font-family": 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      "font-size": "12px",
      "font-weight": "700",
      "line-height": "1.2",
      "white-space": "nowrap",
      "pointer-events": "auto",
      appearance: "none",
      "-webkit-appearance": "none",
    };

    Object.entries(styles).forEach(([property, value]) => {
      button.style.setProperty(property, value, "important");
    });
  }

  async function sendInlineDownloads(assets, button, label) {
    const list = Array.isArray(assets) ? assets.filter(Boolean) : [];
    if (!list.length) return;

    const originalText = label;
    button.disabled = true;
    button.textContent = "Starting...";

    let started = 0;
    let firstError = null;

    for (let index = 0; index < list.length; index += 1) {
      const asset = list[index];
      button.textContent = list.length > 1 ? `Starting ${index + 1}/${list.length}...` : "Starting...";
      try {
        const response = await chrome.runtime.sendMessage({
          action: "downloadVideo",
          asset,
        });
        if (!response?.success) {
          throw new Error(response?.error || "Download failed.");
        }
        started += 1;
      } catch (error) {
        firstError = firstError || error;
      }
    }

    button.textContent = started > 0 ? (started === list.length ? "Started" : `Started ${started}/${list.length}`) : "Failed";
    if (firstError) {
      logger.warn("LinkedIn inline download reported an error", firstError?.message || String(firstError));
    }

    setTimeout(() => {
      button.disabled = false;
      button.textContent = originalText;
    }, 1300);
  }

  function buildInlineButton(label, variant, resolveAssets) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.dataset.variant = variant;
    button.title = label;
    applyInlineButtonAppearance(button, variant);

    const swallowEvent = (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === "function") {
        event.stopImmediatePropagation();
      }
    };

    ["pointerdown", "mousedown", "mouseup", "touchstart", "touchend", "auxclick"].forEach((eventName) => {
      button.addEventListener(eventName, swallowEvent, true);
    });

    button.addEventListener("click", async (event) => {
      swallowEvent(event);

      let assets = [];
      try {
        const resolved = await resolveAssets();
        assets = Array.isArray(resolved) ? resolved.filter(Boolean) : resolved ? [resolved] : [];
      } catch (error) {
        logger.warn("Failed to resolve LinkedIn inline asset", error?.message || String(error));
      }

      if (!assets.length) {
        button.disabled = true;
        button.textContent = "Unavailable";
        setTimeout(() => {
          button.disabled = false;
          button.textContent = label;
        }, 1000);
        return;
      }

      await sendInlineDownloads(assets, button, label);
    });

    return button;
  }

  function ensurePerVideoButtons(card, index) {
    if (!(card instanceof Element)) return;

    const wrappers = collectVideoMountWrappers(card);
    Array.from(card.querySelectorAll(`button[${INLINE_VIDEO_BUTTON_ATTR}="1"]`)).forEach((button) => button.remove());

    wrappers.forEach((wrapper) => {
      const currentPosition = window.getComputedStyle(wrapper).position;
      if (!currentPosition || currentPosition === "static") {
        wrapper.style.setProperty("position", "relative", "important");
      }

      const button = buildInlineButton("Download video", "video", () => {
        const liveWrapper = button.parentElement || wrapper;
        const liveVideo = liveWrapper?.querySelector?.("video") || null;
        if (liveVideo) {
          return resolveVideoAssetsForElement(card, liveVideo, index);
        }
        return extractAssetsFromCard(card, index).videos;
      });
      button.setAttribute(INLINE_VIDEO_BUTTON_ATTR, "1");
      button.style.setProperty("position", "absolute", "important");
      button.style.setProperty("top", "8px", "important");
      button.style.setProperty("right", "8px", "important");
      button.style.setProperty("z-index", "2147483647", "important");
      button.style.setProperty("max-width", "calc(100% - 16px)", "important");
      wrapper.appendChild(button);
    });
  }

  function ensureInlineActionsForCard(card, index) {
    if (!(card instanceof Element)) return;

    const { texts, images, videos } = extractAssetsFromCard(card, index);
    const videoMountCount = collectVideoMountWrappers(card).length;
    const showCardVideoButton = videos.length > 0 && videoMountCount === 0;
    ensurePerVideoButtons(card, index);

    const counts = {
      videos: showCardVideoButton ? videos.length : 0,
      images: images.length,
      texts: texts.length,
    };
    const signature = `${counts.videos}:${counts.images}:${counts.texts}`;

    let container = card.querySelector(`[${INLINE_CONTAINER_ATTR}="1"]`);
    if (!counts.videos && !counts.images && !counts.texts) {
      container?.remove();
      return;
    }

    if (container?.dataset.sig === signature) {
      return;
    }

    const currentPosition = window.getComputedStyle(card).position;
    if (!currentPosition || currentPosition === "static") {
      card.style.setProperty("position", "relative", "important");
    }

    if (!container) {
      container = document.createElement("div");
      container.setAttribute(INLINE_CONTAINER_ATTR, "1");
      card.appendChild(container);
    } else {
      container.innerHTML = "";
    }

    container.dataset.sig = signature;

    if (counts.videos) {
      container.appendChild(
        buildInlineButton(counts.videos > 1 ? `Download videos (${counts.videos})` : "Download video", "video", () => {
          return extractAssetsFromCard(card, index).videos;
        })
      );
    }

    if (counts.images) {
      container.appendChild(
        buildInlineButton(counts.images > 1 ? `Download images (${counts.images})` : "Download image", "image", () => {
          return extractAssetsFromCard(card, index).images;
        })
      );
    }

    if (counts.texts) {
      container.appendChild(
        buildInlineButton("Save text", "text", () => {
          return extractAssetsFromCard(card, index).texts[0] || null;
        })
      );
    }
  }

  function removeStaleInlineArtifacts(activeCards) {
    const cards = Array.isArray(activeCards) ? activeCards.filter((card) => card instanceof Element) : [];
    const belongsToActiveCard = (node) => cards.some((card) => card === node || card.contains(node));

    document.querySelectorAll(`[${INLINE_CONTAINER_ATTR}="1"]`).forEach((container) => {
      const owner = container.parentElement;
      if (!(owner instanceof Element) || !belongsToActiveCard(owner)) {
        container.remove();
      }
    });

    document.querySelectorAll(`button[${INLINE_VIDEO_BUTTON_ATTR}="1"]`).forEach((button) => {
      if (!belongsToActiveCard(button)) {
        button.remove();
      }
    });
  }

  function refreshInlineActions() {
    if (!isSupportedLinkedInPage()) return;
    ensureInlineStyles();
    expandVisibleText(document);
    const cards = buildPostCards();
    removeStaleInlineArtifacts(cards);
    cards.forEach((card, index) => ensureInlineActionsForCard(card, index));
  }

  function setupInlineActions() {
    if (globalThis.__SERP_LINKEDIN_INLINE_ACTIONS_READY__) return;
    globalThis.__SERP_LINKEDIN_INLINE_ACTIONS_READY__ = true;

    let timer = null;
    const scheduleRefresh = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        try {
          refreshInlineActions();
        } catch (error) {
          logger.warn("LinkedIn inline action refresh failed", error?.message || String(error));
        }
      }, 180);
    };

    scheduleRefresh();

    const observer = new MutationObserver((mutations) => {
      const changed = mutations.some((mutation) => {
        if (mutation.type === "attributes") {
          const target = mutation.target;
          if (!(target instanceof Element)) return true;
          if (target.matches?.(`[${INLINE_CONTAINER_ATTR}="1"], [${INLINE_VIDEO_BUTTON_ATTR}="1"]`)) return false;
          if (target.closest?.(`[${INLINE_CONTAINER_ATTR}="1"], [${INLINE_VIDEO_BUTTON_ATTR}="1"]`)) return false;
          return true;
        }

        if (mutation.type !== "childList" || mutation.addedNodes.length === 0) return false;
        return Array.from(mutation.addedNodes).some((node) => {
          if (!(node instanceof Element)) return true;
          if (node.matches?.(`[${INLINE_CONTAINER_ATTR}="1"], [${INLINE_VIDEO_BUTTON_ATTR}="1"]`)) return false;
          if (node.closest?.(`[${INLINE_CONTAINER_ATTR}="1"], [${INLINE_VIDEO_BUTTON_ATTR}="1"]`)) return false;
          return true;
        });
      });

      if (changed) scheduleRefresh();
    });

    const observe = () => {
      try {
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["src", "poster", "data-sources", "class", "style", "data-view-name"],
        });
      } catch (_) {}
    };

    if (document.body) {
      observe();
    } else {
      document.addEventListener("DOMContentLoaded", observe, { once: true });
    }

    ["play", "playing", "loadeddata", "loadedmetadata"].forEach((eventName) => {
      document.addEventListener(eventName, scheduleRefresh, true);
    });
  }

  chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
    const action = request?.action;

    if (
      action === "extractLinkedInAssets" ||
      action === "getLinkedInAssets" ||
      action === "extractCoomerAssets" ||
      action === "getCoomerAssets"
    ) {
      extractLinkedInAssets()
        .then((assets) => sendResponse({ success: true, assets }))
        .catch((error) => sendResponse({ success: false, error: String(error?.message || error) }));
      return true;
    }

    if (action === "downloadAssetInPage") {
      triggerPageDownload(request?.url, request?.filename)
        .then(() => sendResponse({ success: true }))
        .catch((error) => sendResponse({ success: false, error: String(error?.message || error) }));
      return true;
    }

    return false;
  });

  setupInlineActions();
  logger.log("LinkedIn content script ready");
})();
