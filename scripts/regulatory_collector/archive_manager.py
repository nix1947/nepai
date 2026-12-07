"""Permanent immutable archive manager, deduplication registry, revision tracker, and daily report generator."""

from __future__ import annotations

import hashlib
import json
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from .adapters import RawRegulatoryDiscovery, _RowAndLinkHTMLParser, _normalize_url, DOC_EXT_RE
from .dates_and_sanitize import (
    detect_language,
    get_nepal_now,
    get_nepal_today_str,
    parse_publication_date,
    sanitize_untrusted_text,
)
from .pdf_and_http import (
    SafeRegulatoryFetcher,
    extract_text_from_pdf,
    html_to_clean_text,
)

SUBDIR_BY_SOURCE = {
    "cdsc": "cdsc",
    "nrb": "nrb",
    "nia": "nia",
    "sebon": "sebon",
}


def slugify(text: str, max_len: int = 56) -> str:
    ascii_only = re.sub(r"[^a-zA-Z0-9]+", "-", (text or "").lower()).strip("-")
    if not ascii_only:
        ascii_only = "notice"
    return ascii_only[:max_len].strip("-") or "notice"


def compute_doc_id(source_id: str, detail_url: str, title: str) -> str:
    base = f"{source_id}::{detail_url.strip()}::{title.strip().lower()[:140]}"
    short_hash = hashlib.sha256(base.encode("utf-8")).hexdigest()[:12]
    return f"{source_id}-{short_hash}"


def compute_text_diff_summary(prev_text: str, new_text: str) -> str:
    prev_lines = [line.strip() for line in (prev_text or "").splitlines() if line.strip()]
    new_lines = [line.strip() for line in (new_text or "").splitlines() if line.strip()]
    prev_set = set(prev_lines)
    new_set = set(new_lines)
    added = [line for line in new_lines if line not in prev_set][:5]
    removed = [line for line in prev_lines if line not in new_set][:5]
    parts = []
    if added:
        parts.append("Added: " + " | ".join(a[:140] for a in added))
    if removed:
        parts.append("Removed: " + " | ".join(r[:140] for r in removed))
    return " ; ".join(parts) if parts else "Binary/formatting revision with matching text lines."


def _safe_child_path(root: Path, relative: str) -> Path:
    resolved_root = root.resolve()
    target = (resolved_root / relative).resolve()
    if resolved_root not in target.parents and target != resolved_root:
        raise ValueError(f"Path traversal blocked: {relative}")
    return target


def _read_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def _write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, path)


class RegulatoryArchiveManager:
    def __init__(self, archive_root: Path) -> None:
        self.root = archive_root.resolve()
        self.metadata_dir = _safe_child_path(self.root, "metadata")
        self.daily_reports_dir = _safe_child_path(self.root, "daily-reports")
        self.registry_path = self.metadata_dir / "source-registry.json"
        self.processed_path = self.metadata_dir / "processed-documents.json"
        self.run_history_path = self.metadata_dir / "daily-run-history.json"
        self.ensure_layout()

    def ensure_layout(self) -> None:
        for sub in ("cdsc", "nrb", "nia", "sebon", "daily-reports", "metadata"):
            _safe_child_path(self.root, sub).mkdir(parents=True, exist_ok=True)

    def load_registry(self) -> Dict[str, Any]:
        return _read_json(self.registry_path, {"updated_at": None, "documents": {}})

    def load_processed(self) -> Dict[str, Any]:
        return _read_json(self.processed_path, {"updated_at": None, "hashes": {}, "items": []})

    def load_run_history(self) -> List[Dict[str, Any]]:
        return _read_json(self.run_history_path, [])

    def _resolve_nrb_article_pdf(self, fetcher: SafeRegulatoryFetcher, page_url: str, html_bytes: bytes) -> List[str]:
        parser = _RowAndLinkHTMLParser()
        parser.feed(html_bytes.decode("utf-8", errors="replace"))
        parser.close()
        pdfs: List[str] = []
        for href, _ in parser.all_links:
            abs_u = _normalize_url(page_url, href)
            if abs_u and DOC_EXT_RE.search(abs_u):
                pdfs.append(abs_u)
        return list(dict.fromkeys(pdfs))

    def ingest_discovery(
        self,
        item: RawRegulatoryDiscovery,
        fetcher: SafeRegulatoryFetcher,
        registry: Dict[str, Any],
        processed: Dict[str, Any],
        skip_pdf: bool = False,
        dry_run: bool = False,
    ) -> Tuple[str, Optional[Dict[str, Any]]]:
        """
        Process one discovered regulatory item.
        Returns (status, archived_record) where status in {'new', 'updated', 'unchanged', 'failed'}.
        """
        doc_id = compute_doc_id(item.source_id, item.detail_url, item.title)
        existing = registry.get("documents", {}).get(doc_id)

        raw_bytes = b""
        content_type = "text/plain"
        downloaded_url = item.detail_url
        extracted_text = item.raw_snippet or item.title
        page_count: Optional[int] = None
        extraction_method = "metadata_snippet"
        ocr_applied = False
        ocr_available = False
        sanitized_flag = False
        tls_mode = item.tls_verify_mode
        content_hash = hashlib.sha256((item.title + "|" + item.detail_url + "|" + (item.raw_snippet or "")).encode("utf-8")).hexdigest()

        discovered_doc_urls = list(item.document_urls)

        if not skip_pdf:
            # Fetch detail URL or attached PDF
            target_url = discovered_doc_urls[0] if discovered_doc_urls else item.detail_url
            resp = fetcher.fetch(target_url)
            tls_mode = resp.tls_verify_mode
            raw_bytes = resp.data
            content_type = resp.content_type
            downloaded_url = resp.final_url

            is_pdf = content_type == "application/pdf" or raw_bytes[:5] == b"%PDF-" or downloaded_url.lower().endswith(".pdf")

            # If NRB/SEBON/CDSC detail link is an HTML article page that embeds PDF links, fetch the first PDF too
            if not is_pdf and ("html" in content_type or b"<html" in raw_bytes[:512].lower()):
                embedded_pdfs = self._resolve_nrb_article_pdf(fetcher, downloaded_url, raw_bytes)
                if embedded_pdfs:
                    discovered_doc_urls = list(dict.fromkeys(discovered_doc_urls + embedded_pdfs))
                    pdf_resp = fetcher.fetch(embedded_pdfs[0])
                    if pdf_resp.data[:5] == b"%PDF-" or pdf_resp.content_type == "application/pdf":
                        raw_bytes = pdf_resp.data
                        content_type = pdf_resp.content_type
                        downloaded_url = pdf_resp.final_url
                        tls_mode = pdf_resp.tls_verify_mode
                        is_pdf = True

            content_hash = hashlib.sha256(raw_bytes).hexdigest() if raw_bytes else content_hash

            if is_pdf:
                pdf_res = extract_text_from_pdf(raw_bytes)
                extracted_text = pdf_res.text or item.raw_snippet or item.title
                page_count = pdf_res.page_count
                extraction_method = pdf_res.extraction_method
                ocr_applied = pdf_res.ocr_applied
                ocr_available = pdf_res.ocr_available
                sanitized_flag = pdf_res.sanitized_flag
            else:
                html_text, s_flag = html_to_clean_text(raw_bytes)
                extracted_text = html_text or item.raw_snippet or item.title
                extraction_method = "html_body"
                sanitized_flag = s_flag

        # Re-check publication date inside extracted document header if page listing omitted it
        pub_ad = item.published_date_ad
        pub_bs = item.published_date_bs
        date_source = item.date_source
        if not pub_ad and extracted_text:
            header_date = parse_publication_date(extracted_text[:1200])
            if header_date.get("published_date_ad"):
                pub_ad = header_date["published_date_ad"]
                pub_bs = header_date["published_date_bs"]
                date_source = f"doc_header_{header_date['date_source']}"

        # Deduplication & immutable revision tracking
        if existing and existing.get("latest_sha256") == content_hash:
            return "unchanged", existing

        if existing and content_hash in processed.get("hashes", {}):
            # Identical binary/text payload already archived under another entry
            return "unchanged", existing

        nepal_now = get_nepal_now().isoformat()
        date_folder = pub_ad or get_nepal_today_str()
        year_part, month_part = date_folder[:4], date_folder[5:7]
        source_sub = SUBDIR_BY_SOURCE.get(item.source_id, item.source_id)

        if existing and existing.get("archive_rel_dir"):
            doc_rel_dir = existing["archive_rel_dir"]
            prev_versions = list(existing.get("versions", []))
            next_version_num = len(prev_versions) + 1
            status = "updated"
        else:
            doc_rel_dir = f"{source_sub}/{year_part}/{month_part}/{doc_id}-{slugify(item.title, 42)}"
            prev_versions = []
            next_version_num = 1
            status = "new"

        version_label = f"v{next_version_num}"
        doc_dir = _safe_child_path(self.root, doc_rel_dir)
        ver_dir = _safe_child_path(doc_dir, version_label)

        ext = ".pdf" if (content_type == "application/pdf" or raw_bytes[:5] == b"%PDF-" or downloaded_url.lower().endswith(".pdf")) else ".html"
        raw_filename = f"source{ext}" if raw_bytes else "metadata.txt"

        diff_summary: Optional[str] = None
        if status == "updated" and existing:
            prev_ver = existing.get("latest_version", "v1")
            prev_txt_path = _safe_child_path(doc_dir, f"{prev_ver}/extracted.txt")
            prev_txt = prev_txt_path.read_text(encoding="utf-8", errors="replace") if prev_txt_path.exists() else ""
            diff_summary = compute_text_diff_summary(prev_txt, extracted_text)

        language = detect_language(f"{item.title}\n{extracted_text[:4000]}")
        nepali_excerpt = "\n".join(
            line for line in extracted_text.splitlines() if re.search(r"[\u0900-\u097F]", line)
        )[:12000]

        version_entry = {
            "version": version_label,
            "collected_at": nepal_now,
            "content_sha256": content_hash,
            "downloaded_url": downloaded_url,
            "content_type": content_type,
            "raw_file": f"{version_label}/{raw_filename}",
            "extracted_text_file": f"{version_label}/extracted.txt",
            "extracted_chars": len(extracted_text),
            "page_count": page_count,
            "extraction_method": extraction_method,
            "ocr_applied": ocr_applied,
            "ocr_available": ocr_available,
            "sanitized_flag": sanitized_flag,
            "tls_verify_mode": tls_mode,
            "diff_summary": diff_summary,
        }

        record: Dict[str, Any] = {
            "doc_id": doc_id,
            "source_id": item.source_id,
            "agency_name": item.agency_name,
            "sub_category": item.sub_category,
            "title": item.title,
            "detail_url": item.detail_url,
            "document_urls": discovered_doc_urls or [item.detail_url],
            "discovery_page_url": item.discovery_page_url,
            "published_date_ad": pub_ad,
            "published_date_bs": pub_bs,
            "date_source": date_source,
            "language": language,
            "archive_rel_dir": doc_rel_dir,
            "latest_version": version_label,
            "latest_sha256": content_hash,
            "first_discovered_at": existing.get("first_discovered_at", nepal_now) if existing else nepal_now,
            "last_updated_at": nepal_now,
            "raw_snippet": item.raw_snippet,
            "extracted_text_excerpt": extracted_text[:4500],
            "nepali_text_excerpt": nepali_excerpt,
            "versions": prev_versions + [version_entry],
        }

        if not dry_run:
            ver_dir.mkdir(parents=True, exist_ok=True)
            if raw_bytes:
                (ver_dir / raw_filename).write_bytes(raw_bytes)
            else:
                (ver_dir / raw_filename).write_text(extracted_text, encoding="utf-8")
            (ver_dir / "extracted.txt").write_text(extracted_text, encoding="utf-8")
            _write_json(doc_dir / "record.json", record)

            registry.setdefault("documents", {})[doc_id] = record
            processed.setdefault("hashes", {})[content_hash] = {
                "doc_id": doc_id,
                "version": version_label,
                "collected_at": nepal_now,
            }

        return status, record

    def write_daily_report(
        self,
        report_date: str,
        new_records: List[Dict[str, Any]],
        updated_records: List[Dict[str, Any]],
        source_stats: Dict[str, Dict[str, Any]],
        tls_notes: List[str],
        dry_run: bool = False,
    ) -> Tuple[Path, Path]:
        year_part, month_part = report_date[:4], report_date[5:7]
        out_dir = _safe_child_path(self.daily_reports_dir, f"{year_part}/{month_part}")
        md_path = out_dir / f"{report_date}.md"
        json_path = out_dir / f"{report_date}.json"

        changes_count = len(new_records) + len(updated_records)
        headline = (
            "NEPAL FINANCIAL REGULATORY DAILY INTELLIGENCE"
            if changes_count > 0
            else "NEPAL FINANCIAL REGULATORY DAILY INTELLIGENCE — NO MATERIAL REGULATORY CHANGE DETECTED"
        )

        lines: List[str] = [
            f"# {headline}",
            "",
            f"- **Report Date (Nepal Time)**: {report_date}",
            f"- **Generated At**: {get_nepal_now().isoformat()}",
            f"- **New Documents Archived**: {len(new_records)}",
            f"- **Amended / Updated Documents**: {len(updated_records)}",
            "",
        ]

        if changes_count == 0:
            lines.append("NO MATERIAL REGULATORY CHANGE DETECTED across CDSC, NRB, NIA, and SEBON during this scheduled daily scan.")
            lines.append("")
        else:
            lines.append("## New & Updated Regulatory Documents")
            lines.append("")
            for tag, group in (("NEW", new_records), ("UPDATED", updated_records)):
                for rec in group:
                    pub = rec.get("published_date_ad") or "Publication date not stated by source"
                    bs = rec.get("published_date_bs")
                    date_disp = f"{pub} (BS {bs})" if bs else pub
                    lines.append(f"### [{tag}] {rec['agency_name']} — {rec['title']}")
                    lines.append(f"- **Category / Section**: {rec['sub_category']}")
                    lines.append(f"- **Published Date**: {date_disp} (`{rec.get('date_source')}`)")
                    lines.append(f"- **Version**: {rec.get('latest_version')} | **SHA-256**: `{rec.get('latest_sha256', '')[:16]}...`")
                    lines.append(f"- **Official Source**: {rec.get('detail_url')}")
                    excerpt = (rec.get("extracted_text_excerpt") or rec.get("raw_snippet") or "").replace("\n", " ")[:360]
                    if excerpt:
                        lines.append(f"- **Excerpt**: {excerpt}")
                    lines.append("")

        lines.append("## Per-Regulator Scan Health")
        lines.append("")
        for sid, st in source_stats.items():
            err_count = len(st.get("errors", []))
            lines.append(
                f"- **{sid.upper()}**: discovered={st.get('discovered', 0)}, new={st.get('new', 0)}, "
                f"updated={st.get('updated', 0)}, unchanged={st.get('unchanged', 0)}, errors={err_count}"
            )
        if tls_notes:
            lines.append("")
            lines.append("## TLS / Verification Notes")
            for note in tls_notes:
                lines.append(f"- {note}")

        report_json = {
            "report_date": report_date,
            "generated_at": get_nepal_now().isoformat(),
            "headline": headline,
            "no_material_change": changes_count == 0,
            "new_count": len(new_records),
            "updated_count": len(updated_records),
            "new_doc_ids": [r["doc_id"] for r in new_records],
            "updated_doc_ids": [r["doc_id"] for r in updated_records],
            "source_stats": source_stats,
            "tls_notes": tls_notes,
            "markdown_summary": "\n".join(lines),
        }

        if not dry_run:
            out_dir.mkdir(parents=True, exist_ok=True)
            md_path.write_text("\n".join(lines), encoding="utf-8")
            _write_json(json_path, report_json)

        return md_path, json_path

    def save_run_metadata(
        self,
        registry: Dict[str, Any],
        processed: Dict[str, Any],
        run_summary: Dict[str, Any],
        dry_run: bool = False,
    ) -> None:
        if dry_run:
            return
        now_iso = get_nepal_now().isoformat()
        registry["updated_at"] = now_iso
        processed["updated_at"] = now_iso
        processed["items"] = sorted(
            [
                {
                    "doc_id": r["doc_id"],
                    "source_id": r["source_id"],
                    "title": r["title"],
                    "published_date_ad": r.get("published_date_ad"),
                    "published_date_bs": r.get("published_date_bs"),
                    "latest_version": r.get("latest_version"),
                    "latest_sha256": r.get("latest_sha256"),
                    "archive_rel_dir": r.get("archive_rel_dir"),
                    "last_updated_at": r.get("last_updated_at"),
                }
                for r in registry.get("documents", {}).values()
            ],
            key=lambda x: (x.get("published_date_ad") or "0000-00-00", x.get("last_updated_at") or ""),
            reverse=True,
        )
        history = self.load_run_history()
        history.insert(0, run_summary)
        history = history[:120]

        _write_json(self.registry_path, registry)
        _write_json(self.processed_path, processed)
        _write_json(self.run_history_path, history)
