---
name: lecture-live-subtitle
description: >-
  Launch and manage the Lecture Live Subtitle bilingual presentation tool powered by
  Gemini API. Use when the user asks to start a live lecture translation subtitle app,
  prepare a slide deck glossary from PPTX/PDF before a talk, format exported lecture
  transcripts into bilingual study notes, or deploy the subtitle tool to GitHub Pages.
---

# Lecture Live Subtitle Skill

This skill packages a zero-backend, browser-based bilingual presentation and live translation subtitle tool powered by the Google Gemini API (Flash smart-chunking + Gemini Live WebSocket streaming), along with helper scripts for pre-lecture slide glossary preparation and post-lecture note formatting.

## When to Use This Skill

- Preparing a PPTX or PDF presentation deck to extract slide context, speaker notes, and technical terminology before a bilingual lecture.
- Starting the local live-subtitle web application on `localhost` (which satisfies browser microphone permissions).
- Turning exported JSON bilingual transcripts into clean, slide-aligned Markdown lecture notes.
- Deploying the static `web/` app to GitHub Pages so the presenter can use it across any computer.

## Standard Workflow

### 1. Pre-Lecture: Extract Slide Glossary & Speaker Notes (Optional)

When the user provides a `.pptx` (or `.pdf`) slide deck, generate a `glossary.json` file that can be imported directly into the web app's **語境術語 (Context)** panel:

```bash
python scripts/prepare_glossary.py "<path/to/slides.pptx>" -o glossary.json --domain "<topic>"
```

- Works out-of-the-box for `.pptx` using Python's standard library (`zipfile` + `xml.etree.ElementTree`).
- For `.pdf`, uses `pypdf` or `pymupdf` (`fitz`) if installed, or reminds the user that the web app itself extracts PDF text automatically on upload via PDF.js.

### 2. During Lecture: Launch the Web App

Start the local HTTP server serving `web/` on `http://localhost:8765`:

```bash
python scripts/start_local.py
```

- Add `--no-open` when running inside headless or agent-managed environments.
- Add `--port 9000` if port `8765` is busy (the script also auto-increments if the port is occupied).
- Remind the user to open **設定 (Settings)** in the top-right corner, paste their own Gemini API Key (stored only in browser `localStorage`), and click **偵測模型 (Detect Models)**.
- For Zoom / Google Meet / OBS / dual-screen setups, refer to [Presentation Tips](./references/presentation-tips.md).
- For API key setup and engine selection, refer to [Gemini API Setup](./references/gemini-api-setup.md).

### 3. Post-Lecture: Format Bilingual Study Notes

After the presenter exports `lecture-transcript-YYYY-MM-DD.json` from the **逐字稿 (Transcript)** panel, format it into a structured, slide-indexed Markdown handout:

```bash
python scripts/format_notes.py "<path/to/lecture-transcript.json>" -o lecture-handout.md
```

### 4. Cross-Computer Deployment (GitHub Pages)

This repository includes `.github/workflows/deploy-pages.yml`, which publishes `web/` automatically on every push to `main`.

1. Push the repository to GitHub.
2. In GitHub **Settings → Pages → Build and deployment**, set **Source** to **GitHub Actions**.
3. Open `https://<username>.github.io/<repo>/` on any computer with Chrome or Edge.

## Validation Checklist

Before concluding a setup or modification:
1. Verify `python scripts/start_local.py --check` exits with code `0` and confirms `web/index.html` is reachable.
2. Verify `python scripts/prepare_glossary.py --help` and `python scripts/format_notes.py --help` run cleanly.
3. Confirm no user Gemini API keys are committed to git.
