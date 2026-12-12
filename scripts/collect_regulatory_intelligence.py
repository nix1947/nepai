#!/usr/bin/env python3
"""
Daily Nepal Financial Regulatory Intelligence Collector (CDSC, NRB, NIA, SEBON).
Discovers, downloads, extracts, deduplicates, versions, and archives regulatory circulars,
directives, notices, policies, enforcement actions, and sector statistics.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any, Dict, List

ROOT_DIR = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = Path(__file__).resolve().parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from scripts.regulatory_collector.adapters import ADAPTER_REGISTRY
from scripts.regulatory_collector.archive_manager import RegulatoryArchiveManager
from scripts.regulatory_collector.dates_and_sanitize import get_nepal_now, get_nepal_today_str
from scripts.regulatory_collector.pdf_and_http import SafeRegulatoryFetcher
from sqlite_backup_sync import (  # noqa: E402
    checkpoint_db,
    resolve_db_path,
    upsert_regulatory_daily_report,
    upsert_regulatory_run_history,
    upsert_state_json,
)


def run_collection(
    sources: List[str],
    max_per_section: int = 8,
    max_docs: int = 40,
    report_date: str = "",
    archive_root: Path = ROOT_DIR / "regulatory-archive",
    skip_pdf: bool = False,
    dry_run: bool = False,
) -> Dict[str, Any]:
    target_date = report_date or get_nepal_today_str()
    started_at = get_nepal_now().isoformat()

    fetcher = SafeRegulatoryFetcher()
    manager = RegulatoryArchiveManager(archive_root)
    registry = manager.load_registry()
    processed = manager.load_processed()

    source_stats: Dict[str, Dict[str, Any]] = {}
    new_records: List[Dict[str, Any]] = []
    updated_records: List[Dict[str, Any]] = []
    total_ingested = 0

    for sid in sources:
        adapter = ADAPTER_REGISTRY.get(sid)
        if not adapter:
            source_stats[sid] = {"discovered": 0, "new": 0, "updated": 0, "unchanged": 0, "failed": 0, "errors": [f"Unknown source: {sid}"]}
            continue

        stats: Dict[str, Any] = {
            "discovered": 0,
            "new": 0,
            "updated": 0,
            "unchanged": 0,
            "failed": 0,
            "errors": [],
        }
        try:
            discoveries, disc_errors = adapter.discover(fetcher, max_items_per_section=max_per_section)
            stats["discovered"] = len(discoveries)
            stats["errors"].extend(disc_errors)
        except Exception as exc:
            stats["errors"].append(f"Adapter fatal error: {exc}")
            source_stats[sid] = stats
            continue

        # Sort discoveries so dated newest documents get prioritized up to max_docs budget
        discoveries.sort(key=lambda d: d.published_date_ad or "0000-00-00", reverse=True)
        per_source_cap = max(2, max_docs // max(1, len(sources)))

        for disc in discoveries[:per_source_cap]:
            if total_ingested >= max_docs:
                break
            try:
                status, rec = manager.ingest_discovery(
                    item=disc,
                    fetcher=fetcher,
                    registry=registry,
                    processed=processed,
                    skip_pdf=skip_pdf,
                    dry_run=dry_run,
                )
                stats[status] = stats.get(status, 0) + 1
                total_ingested += 1
                if status == "new" and rec:
                    new_records.append(rec)
                elif status == "updated" and rec:
                    updated_records.append(rec)
            except Exception as exc:
                stats["failed"] += 1
                stats["errors"].append(f"{disc.title[:80]}: {exc}")

        source_stats[sid] = stats

    md_path, json_path = manager.write_daily_report(
        report_date=target_date,
        new_records=new_records,
        updated_records=updated_records,
        source_stats=source_stats,
        tls_notes=fetcher.tls_notes,
        dry_run=dry_run,
    )

    finished_at = get_nepal_now().isoformat()
    run_summary = {
        "report_date": target_date,
        "started_at": started_at,
        "finished_at": finished_at,
        "sources": sources,
        "new_count": len(new_records),
        "updated_count": len(updated_records),
        "unchanged_count": sum(s.get("unchanged", 0) for s in source_stats.values()),
        "failed_count": sum(s.get("failed", 0) for s in source_stats.values()),
        "total_archived_documents": len(registry.get("documents", {})),
        "source_stats": source_stats,
        "tls_notes": fetcher.tls_notes,
        "daily_report_md": str(md_path.relative_to(ROOT_DIR)) if ROOT_DIR in md_path.parents else str(md_path),
        "daily_report_json": str(json_path.relative_to(ROOT_DIR)) if ROOT_DIR in json_path.parents else str(json_path),
        "dry_run": dry_run,
    }
    manager.save_run_metadata(registry, processed, run_summary, dry_run=dry_run)
    if not dry_run:
        env_data = os.environ.get("NEPSE_DATA", "").strip()
        data_dir = Path(env_data).resolve() if env_data else (archive_root.resolve().parent / "data")
        db_path = resolve_db_path(data_dir)
        if json_path.exists():
            try:
                report_obj = json.loads(json_path.read_text(encoding="utf-8"))
                upsert_regulatory_daily_report(db_path, report_obj)
            except Exception:
                pass
        upsert_regulatory_run_history(db_path, run_summary)
        upsert_state_json(db_path, "reg_raw_source_registry", registry)
        checkpoint_db(db_path)
    return run_summary


def main() -> int:
    parser = argparse.ArgumentParser(description="Collect daily regulatory intelligence from CDSC, NRB, NIA, and SEBON.")
    parser.add_argument("--sources", default="cdsc,nrb,nia,sebon", help="Comma-separated sources (cdsc,nrb,nia,sebon)")
    parser.add_argument("--max-per-section", type=int, default=6, help="Max items discovered per agency section")
    parser.add_argument("--max-docs", type=int, default=24, help="Max documents processed in this run")
    parser.add_argument("--date", default="", help="Override Nepal report date (YYYY-MM-DD)")
    parser.add_argument("--archive-root", default=str(ROOT_DIR / "regulatory-archive"), help="Archive root directory")
    parser.add_argument("--skip-pdf", action="store_true", help="Skip downloading linked PDFs (metadata-only discovery)")
    parser.add_argument("--dry-run", action="store_true", help="Run collection without writing files")
    args = parser.parse_args()

    sources = [s.strip().lower() for s in args.sources.split(",") if s.strip()]
    summary = run_collection(
        sources=sources,
        max_per_section=args.max_per_section,
        max_docs=args.max_docs,
        report_date=args.date,
        archive_root=Path(args.archive_root),
        skip_pdf=args.skip_pdf,
        dry_run=args.dry_run,
    )
    print(json.dumps(summary, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
