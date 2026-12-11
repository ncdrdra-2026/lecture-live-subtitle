#!/usr/bin/env python3
"""
課前簡報語境與專有名詞抽取工具（零依賴支援 PPTX；可選支援 PDF）
產出 glossary.json，可直接匯入 Lecture Live Subtitle 網頁的「語境術語」分頁。
"""

import argparse
import datetime
import json
import re
import sys
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

STOP_WORDS = {
    "The", "This", "That", "With", "From", "Into", "About", "Slide", "Page",
    "And", "For", "Are", "Was", "Were", "Have", "Has", "Will", "Can", "All",
    "Not", "But", "You", "Your", "Our", "New", "Use", "Using", "How", "Why",
    "What", "When", "Where", "Which", "Who", "More", "Less", "Also",
}


def extract_slide_num(path_str: str) -> int:
    m = re.search(r"(\d+)\.xml$", path_str, re.IGNORECASE)
    return int(m.group(1)) if m else 0


def parse_drawing_xml(xml_bytes: bytes) -> str:
    root = ET.fromstring(xml_bytes)
    ns = {"a": "http://schemas.openxmlformats.org/drawingml/2006/main"}
    paragraphs = []
    for p in root.findall(".//a:p", ns):
        runs = [t.text for t in p.findall(".//a:t", ns) if t.text]
        line = "".join(runs).strip()
        if line:
            paragraphs.append(line)
    return "\n".join(paragraphs)


def extract_pptx(file_path: Path) -> list[dict]:
    slides_map: dict[int, dict] = {}
    with zipfile.ZipFile(file_path, "r") as zf:
        names = zf.namelist()
        slide_files = sorted(
            [n for n in names if re.match(r"^ppt/slides/slide\d+\.xml$", n, re.I)],
            key=extract_slide_num,
        )
        note_files = sorted(
            [n for n in names if re.match(r"^ppt/notesSlides/notesSlide\d+\.xml$", n, re.I)],
            key=extract_slide_num,
        )

        for sf in slide_files:
            num = extract_slide_num(sf)
            slides_map[num] = {
                "page": num,
                "text": parse_drawing_xml(zf.read(sf)),
                "note": "",
            }

        for nf in note_files:
            num = extract_slide_num(nf)
            note_text = parse_drawing_xml(zf.read(nf))
            if num in slides_map:
                slides_map[num]["note"] = note_text

    return [slides_map[k] for k in sorted(slides_map.keys())]


def extract_pdf(file_path: Path) -> list[dict]:
    # 嘗試使用 pypdf 或 pymupdf (fitz)
    try:
        from pypdf import PdfReader  # type: ignore

        reader = PdfReader(str(file_path))
        return [
            {"page": i + 1, "text": (page.extract_text() or "").strip(), "note": ""}
            for i, page in enumerate(reader.pages)
        ]
    except ImportError:
        pass

    try:
        import fitz  # type: ignore

        doc = fitz.open(str(file_path))
        return [
            {"page": i + 1, "text": page.get_text("text").strip(), "note": ""}
            for i, page in enumerate(doc)
        ]
    except ImportError:
        raise RuntimeError(
            "解析 PDF 需要安裝 pypdf（`pip install pypdf`）或 PyMuPDF；"
            "或者直接將 PDF 拖入網頁版，瀏覽器內建 PDF.js 會自動抽取每頁文字與術語。"
        )


def extract_candidate_terms(all_text: str, limit: int = 40) -> list[str]:
    pairs: list[str] = []
    seen_lower: set[str] = set()

    # 1. 中英括號對照，例如：國家災害防救科技中心（NCDR）
    for zh, en in re.findall(
        r"([\u4e00-\u9fff]{2,18})\s*[（(]\s*([A-Za-z0-9][A-Za-z0-9\s._-]{1,32})\s*[）)]",
        all_text,
    ):
        entry = f"{en.strip()} = {zh.strip()}"
        if entry.lower() not in seen_lower:
            seen_lower.add(entry.lower())
            seen_lower.add(en.strip().lower())
            pairs.append(entry)

    # 2. 英文專有名詞 / 縮寫
    singles: list[str] = []
    for token in re.findall(r"\b[A-Z][A-Za-z0-9.+-]{1,24}\b", all_text):
        if token in STOP_WORDS:
            continue
        if token.lower() not in seen_lower:
            seen_lower.add(token.lower())
            singles.append(token)

    return (pairs + singles)[:limit]


def main() -> int:
    parser = argparse.ArgumentParser(description="從 PPTX 或 PDF 簡報抽取翻譯語境與專有名詞表 (glossary.json)")
    parser.add_argument("input_file", help="輸入簡報檔案路徑（.pptx 或 .pdf）")
    parser.add_argument("-o", "--output", default="glossary.json", help="輸出 JSON 路徑（預設 glossary.json）")
    parser.add_argument("--domain", default="", help="課程領域主題提示（例如：氣象防災簡報、AI 工程架構）")
    parser.add_argument("--max-terms", type=int, default=40, help="最多抽取候選術語數量（預設 40）")
    args = parser.parse_args()

    in_path = Path(args.input_file).expanduser().resolve()
    if not in_path.is_file():
        print(f"[ERROR] 找不到檔案：{in_path}", file=sys.stderr)
        return 1

    ext = in_path.suffix.lower()
    try:
        if ext == ".pptx":
            slides = extract_pptx(in_path)
        elif ext == ".pdf":
            slides = extract_pdf(in_path)
        else:
            print(f"[ERROR] 不支援的副檔名：{ext}（僅支援 .pptx / .pdf）", file=sys.stderr)
            return 1
    except Exception as exc:
        print(f"[ERROR] 解析失敗：{exc}", file=sys.stderr)
        return 1

    all_text = "\n".join(f"{s['text']}\n{s['note']}" for s in slides)
    terms = extract_candidate_terms(all_text, limit=args.max_terms)

    payload = {
        "format": "lecture-live-subtitle-glossary",
        "version": 1,
        "generatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "deckName": in_path.name,
        "domainHint": args.domain,
        "terms": terms,
        "slides": slides,
    }

    out_path = Path(args.output).expanduser().resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"[OK] 已從 {in_path.name} 解析 {len(slides)} 頁投影片，抽出 {len(terms)} 個候選術語。")
    print(f"輸出檔案：{out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
