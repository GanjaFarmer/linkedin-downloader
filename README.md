# LinkedIn Downloader

A Chromium Manifest V3 extension (`v4.0.16`) that saves native videos, images, and post text from posts in your LinkedIn feed and on profile activity pages.

## Install

- **Chrome, Edge, Brave, Opera, Vivaldi:** [Chrome Web Store](https://chromewebstore.google.com/detail/fmhjikfghlnfghkcdidmifehjmedonej)
- **Firefox:** [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/linkedin-downloader/)
- **Manual install:** `linkedin-downloader-v4.0.16.zip` from [GitHub Releases](https://github.com/GanjaFarmer/linkedin-downloader/releases) — see *Loading Unpacked Locally*.

## How LinkedIn Media Is Captured

LinkedIn hosts native video and images on `media.licdn.com` and `dms.licdn.com`. A lightweight content script (`content.js`) finds posts that are rendered on screen and reads the media URLs LinkedIn already loaded for them.

This is the smallest build in the family: no offscreen remuxing is needed because LinkedIn delivers progressive MP4 files.

### What It Does

- **Per-post download** for a post's video, its images, or its text.
- **Media tab:** list everything visible in the feed and save a selection.
- **Text export** for keeping the wording of useful posts.
- **Lightweight:** five permissions and no background media processing.

## Repository Layout

```text
.
├── extension/                 # Unpacked MV3 extension (load this folder directly)
│   ├── manifest.json          # v4.0.16
│   ├── background-enhanced.js    # Service worker and download queue
│   ├── popup.html             # Toolbar popup and activation
│   ├── auth/                  # SERP email one-time-code activation
│   └── icons/
├── scripts/package-extension.mjs  # Manifest validator and ZIP release packager
├── CHANGELOG.md
└── LICENSE
```

## Loading Unpacked Locally

1. Download `linkedin-downloader-v4.0.16.zip` from [GitHub Releases](https://github.com/GanjaFarmer/linkedin-downloader/releases), or build it from this checkout:
   ```bash
   node scripts/package-extension.mjs
   ```
2. Extract the archive to a folder you will keep (or point the browser at `extension/`).
3. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and choose the folder.
4. Open linkedin.com, sign in if needed, and use the on-page buttons or the toolbar popup.

## Permissions Explained

- Host access: `linkedin.com`, `*.linkedin.com`, `media.licdn.com`, `*.media.licdn.com`, `dms.licdn.com`, `*.dms.licdn.com` for the site and its media hosts; `auth.serp.co` for activation; `api.github.com` for update checks.
- `downloads` — writes the saved file to your Downloads folder.
- `activeTab` — reads the tab you are on when you open the popup.
- `storage` — keeps activation state, settings, and the download queue.
- `tabs` — finds the open tab so the popup and the page stay in sync.
- `scripting` — mounts the download buttons on the page.

No browsing history is collected, and media is processed locally in your browser.

## Links & Help

- Product page: [LinkedIn Downloader](https://apps.serp.co/linkedin-downloader?via=github)
- Documentation & support: [help.serp.store](https://help.serp.store/en/)

## Usage Notice & Licensing

Save posts you authored or have permission to keep. Respect LinkedIn's user agreement and the rights of the authors.

- Extension source in this repository is released under the MIT License — see [LICENSE](./LICENSE).
