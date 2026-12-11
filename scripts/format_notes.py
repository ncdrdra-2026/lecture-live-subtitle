#!/usr/bin/env python3
"""
課後雙語逐字稿整理腳本
讀取 Lecture Live Subtitle 匯出的 JSON 檔，依簡報頁碼與時間軸產出結構化 Markdown 雙語講義。
"""

import argparse
import json
import sys
from collections import OrderedDict
from pathlib import Path


def format_clock(offset_ms: int) -> str:
    safe = max(0, int(offset_ms or 0))
    mins = safe // 60000
    secs = (safe % 60000) // 1000
    return f"{mins:02d}:{secs:02d}"


def build_handout(data: dict) -> str:
    deck_name = data.get("deckName") or "線上講課紀錄"
    source_lang = data.get("sourceLang") or "auto"
    target_lang = data.get("targetLang") or "English"
    domain_hint = data.get("domainHint") or ""
    exported_at = data.get("exportedAt") or ""
    entries = data.get("entries") or []
    glossary = data.get("glossary") or []

    lines = [
        f"# {deck_name} — 雙語課後講義",
        "",
        "## 課程資訊",
        f"- **簡報名稱**：{deck_name}",
        f"- **語言方向**：{source_lang} → {target_lang}",
    ]
    if domain_hint:
        lines.append(f"- **課程領域**：{domain_hint}")
    if exported_at:
        lines.append(f"- **匯出時間**：{exported_at}")
    lines.append(f"- **總記錄句數**：{len(entries)}")
    lines.append("")

    # 依簡報頁碼分組（保持出現順序）
    grouped: OrderedDict[str, list[dict]] = OrderedDict()
    for entry in entries:
        page = entry.get("slidePage")
        title = (entry.get("slideTitle") or "").strip()
        key = f"第 {page} 頁" + (f"：{title}" if title else "") if page else "未對應投影片段落"
        grouped.setdefault(key, []).append(entry)

    lines.append("## 逐頁雙語內容整理")
    lines.append("")
    if not grouped:
        lines.append("_（本次紀錄無逐字稿內容）_")
    else:
        for section_title, items in grouped.items():
            lines.append(f"### {section_title}")
            lines.append("")
            lines.append("| 時間 | 譯文（字幕） | 原文（講者口述） |")
            lines.append("| :--- | :--- | :--- |")
            for item in items:
                clock = format_clock(item.get("offsetMs", 0))
                trans = (item.get("translatedText") or "").replace("|", "\\|").replace("\n", " ")
                src = (item.get("sourceText") or "").replace("|", "\\|").replace("\n", " ")
                lines.append(f"| `{clock}` | {trans} | {src} |")
            lines.append("")

    if glossary:
        lines.append("## 課堂專有名詞表（Glossary）")
        lines.append("")
        for term in glossary:
            lines.append(f"- {term}")
        lines.append("")

    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="將 Lecture Live Subtitle 匯出的 JSON 整理成雙語 Markdown 講義")
    parser.add_argument("input_json", help="網頁匯出的 lecture-transcript-*.json 檔案路徑")
    parser.add_argument("-o", "--output", default="", help="輸出 Markdown 路徑（預設與輸入同名 .md）")
    args = parser.parse_args()

    in_path = Path(args.input_json).expanduser().resolve()
    if not in_path.is_file():
        print(f"[ERROR] 找不到檔案：{in_path}", file=sys.stderr)
        return 1

    try:
        data = json.loads(in_path.read_text(encoding="utf-8"))
    except Exception as exc:
        print(f"[ERROR] JSON 解析失敗：{exc}", file=sys.stderr)
        return 1

    md_content = build_handout(data)
    out_path = Path(args.output).expanduser().resolve() if args.output else in_path.with_suffix(".handout.md")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(md_content, encoding="utf-8")

    print(f"[OK] 已整理 {len(data.get('entries') or [])} 筆雙語紀錄。")
    print(f"輸出講義：{out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
