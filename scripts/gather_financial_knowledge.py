#!/usr/bin/env python3
"""
Workflow A — Weekly Financial Knowledge Gathering
Runs every Sunday at 2:00 AM Nepal time (Asia/Kathmandu; cron: 0 20 * * 6 UTC).

Responsibilities:
1. Discover annual reports, quarterly financial reports, AGM announcements,
   management presentations/investor updates, and exchange disclosures.
2. Monitor official company websites, IR portals, ShareSansar snapshots, and stock exchange announcements.
3. Detect hash changes vs previously staged documents.
4. Archive references & extracted text snippets into `financial/staging/` ONLY.
5. NEVER overwrite existing distilled `financial/<SYMBOL>/FY_*` knowledge.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

os.environ.setdefault("TZ", "Asia/Kathmandu")

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from valuation_kb_helpers import (  # noqa: E402
    call_gemini_json,
    fetch_public_url_bytes,
    fy_slug,
    get_project_paths,
    load_execution_status,
    now_npt,
    now_npt_iso,
    parse_nepal_fy_from_period,
    read_json_safe,
    safe_subpath,
    sanitize_symbol,
    save_execution_status,
    sha256_bytes,
    sha256_text,
    today_npt_date,
    validate_public_http_url,
    write_json_atomic,
    write_text_atomic,
)
from sqlite_backup_sync import (  # noqa: E402
    checkpoint_db,
    load_company_metadata_map,
    load_financial_snapshots_map,
    read_state_prefer_newer_file,
    resolve_db_path,
    upsert_state_json,
)


def load_candidate_companies(
    paths: Dict[str, Path],
    target_symbol: Optional[str],
    snapshots_map: Optional[Dict[str, Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    db_path = resolve_db_path(paths["data"])
    registry = read_state_prefer_newer_file(
        db_path, "company_registry", paths["index"] / "company_registry.json", default=[]
    )
    by_sym: Dict[str, Dict[str, Any]] = {}
    if isinstance(registry, list):
        for item in registry:
            if isinstance(item, dict) and item.get("symbol"):
                sym = sanitize_symbol(str(item["symbol"]))
                by_sym[sym] = {
                    "symbol": sym,
                    "companyName": item.get("companyName") or sym,
                    "sector": item.get("sector") or "Unknown",
                    "latestAvailableFy": item.get("latestAvailableFy"),
                    "officialWebsiteUrl": None,
                    "investorRelationsUrl": None,
                }

    # Primary: SQLite financial_snapshots
    for sym, snap in (snapshots_map or {}).items():
        if sym not in by_sym:
            by_sym[sym] = {
                "symbol": sym,
                "companyName": snap.get("companyName") or sym,
                "sector": snap.get("sector") or "Unknown",
                "latestAvailableFy": None,
                "officialWebsiteUrl": None,
                "investorRelationsUrl": None,
            }

    # Supplement from backup JSON files if any are not yet in SQLite
    for fin_dir in (paths["data"] / "financial", paths["data"] / "financials"):
        if not fin_dir.exists():
            continue
        for fp in sorted(fin_dir.glob("*.json")):
            if fp.name.startswith("nepse_") or fp.name == "vault_statements.json":
                continue
            try:
                sym = sanitize_symbol(fp.stem)
            except ValueError:
                continue
            if sym not in by_sym:
                snap = read_json_safe(fp, default={}) or {}
                by_sym[sym] = {
                    "symbol": sym,
                    "companyName": snap.get("companyName") or sym,
                    "sector": snap.get("sector") or "Unknown",
                    "latestAvailableFy": None,
                    "officialWebsiteUrl": None,
                    "investorRelationsUrl": None,
                }

    # Enrich website/IR links from SQLite metadata first, then disk metadata.json fallback
    db_meta_map = load_company_metadata_map(db_path)
    for sym, info in by_sym.items():
        meta = db_meta_map.get(sym)
        if not isinstance(meta, dict):
            meta = read_json_safe(paths["financial"] / sym / "metadata.json")
        if isinstance(meta, dict):
            info["officialWebsiteUrl"] = meta.get("officialWebsiteUrl")
            info["investorRelationsUrl"] = meta.get("investorRelationsUrl")
            if meta.get("latestAvailableFy"):
                info["latestAvailableFy"] = meta["latestAvailableFy"]

    if target_symbol:
        sym = sanitize_symbol(target_symbol)
        if sym in by_sym:
            return [by_sym[sym]]
        return [
            {
                "symbol": sym,
                "companyName": sym,
                "sector": "Unknown",
                "latestAvailableFy": None,
                "officialWebsiteUrl": None,
                "investorRelationsUrl": None,
            }
        ]

    return sorted(by_sym.values(), key=lambda x: x["symbol"])


def upsert_discovery_item(
    queue: List[Dict[str, Any]],
    index_by_key: Dict[str, int],
    staging_docs_dir: Path,
    candidate: Dict[str, Any],
    payload_obj: Optional[Dict[str, Any]] = None,
    payload_text: Optional[str] = None,
) -> str:
    """
    Inserts or updates a discovery entry in `queue`.
    Returns: 'new' | 'changed' | 'unchanged'
    """
    sym = sanitize_symbol(candidate["symbol"])
    doc_type = str(candidate["documentType"])
    fy = str(candidate.get("fiscalYear") or "Latest")
    quarter = candidate.get("quarter")
    doc_hash = str(candidate["documentHash"])
    dedup_key = f"{sym}|{doc_type}|{fy}|{quarter or ''}|{candidate.get('sourceUrl') or ''}"

    rel_doc_path: Optional[str] = None
    if payload_obj is not None:
        fname = f"{fy_slug(fy)}_{re.sub(r'[^A-Za-z0-9]+', '_', doc_type).strip('_')}_{doc_hash[:10]}.json"
        rel_doc_path = f"documents/{sym}/{fname}"
        target = safe_subpath(staging_docs_dir.parent, rel_doc_path)
        write_json_atomic(target, payload_obj)
    elif payload_text:
        fname = f"{fy_slug(fy)}_{re.sub(r'[^A-Za-z0-9]+', '_', doc_type).strip('_')}_{doc_hash[:10]}.txt"
        rel_doc_path = f"documents/{sym}/{fname}"
        target = safe_subpath(staging_docs_dir.parent, rel_doc_path)
        write_text_atomic(target, payload_text)

    now_iso = now_npt_iso()
    today_str = today_npt_date()

    if dedup_key in index_by_key:
        idx = index_by_key[dedup_key]
        existing = queue[idx]
        existing["lastCheckedDate"] = today_str
        if existing.get("documentHash") == doc_hash:
            return "unchanged"
        # Content changed -> update staged reference and re-queue for distillation
        existing["documentHash"] = doc_hash
        existing["publicationDate"] = candidate.get("publicationDate") or existing.get("publicationDate")
        existing["stagedFilePath"] = rel_doc_path or existing.get("stagedFilePath")
        existing["processingStatus"] = "pending"
        existing["changeDetected"] = True
        existing["lastError"] = None
        return "changed"

    # Also check exact symbol+hash match in case URL varied
    for item in queue:
        if item.get("symbol") == sym and item.get("documentHash") == doc_hash:
            item["lastCheckedDate"] = today_str
            return "unchanged"

    discovery_id = f"{sym}:{fy_slug(fy)}:{doc_hash[:12]}"
    entry = {
        "discoveryId": discovery_id,
        "symbol": sym,
        "companyName": candidate.get("companyName") or sym,
        "documentType": doc_type,
        "fiscalYear": fy,
        "quarter": quarter,
        "reportingPeriod": candidate.get("reportingPeriod") or f"{fy} {doc_type}",
        "publicationDate": candidate.get("publicationDate"),
        "sourceUrl": candidate.get("sourceUrl"),
        "sourceCategory": candidate.get("sourceCategory") or "Official Company Website",
        "documentHash": doc_hash,
        "contentFormat": candidate.get("contentFormat") or ("json" if payload_obj is not None else "text"),
        "stagedFilePath": rel_doc_path,
        "discoveryDate": today_str,
        "lastCheckedDate": today_str,
        "processingStatus": "pending",
        "retryCount": 0,
        "lastError": None,
        "processedAt": None,
        "distilledFyPath": None,
        "changeDetected": False,
        "queuedAt": now_iso,
    }
    queue.insert(0, entry)
    # Rebuild index mapping since insert(0) shifts indices
    index_by_key.clear()
    for i, item in enumerate(queue):
        k = f"{item.get('symbol')}|{item.get('documentType')}|{item.get('fiscalYear')}|{item.get('quarter') or ''}|{item.get('sourceUrl') or ''}"
        index_by_key[k] = i
    return "new"


def scan_local_sharesansar_snapshot(
    paths: Dict[str, Path],
    company: Dict[str, Any],
    queue: List[Dict[str, Any]],
    index_by_key: Dict[str, int],
    snapshots_map: Optional[Dict[str, Dict[str, Any]]] = None,
) -> Dict[str, int]:
    """Discovers latest quarterly/annual statement snapshots from SQLite `financial_snapshots` or backup JSON."""
    sym = company["symbol"]
    counts = {"new": 0, "changed": 0, "unchanged": 0}
    snap = None
    snap_path = paths["data"] / "financial" / f"{sym}.json"
    if not snap_path.exists():
        snap_path = paths["data"] / "financials" / f"{sym}.json"

    # Prefer disk JSON only when disk file exists and is newer/populated, otherwise use SQLite snapshot directly
    if snapshots_map and sym in snapshots_map:
        snap = snapshots_map[sym]
    if snap_path.exists():
        disk_snap = read_json_safe(snap_path)
        if isinstance(disk_snap, dict) and (snap is None or disk_snap.get("scrapedAt", "") >= str(snap.get("scrapedAt", ""))):
            snap = disk_snap
    if not isinstance(snap, dict):
        return counts

    periods = snap.get("periods") or []
    tabs = snap.get("tabs") or []
    if not periods or not tabs:
        return counts

    latest_period = str(periods[0])
    fy, quarter = parse_nepal_fy_from_period(latest_period)
    doc_type = "Annual Report" if quarter in ("Q4", "Annual") else "Quarterly Report"

    # Stable canonical JSON representation of the latest snapshot for deterministic hashing
    canonical = json.dumps(
        {
            "symbol": sym,
            "periods": periods[:4],
            "tabs": tabs,
        },
        sort_keys=True,
        ensure_ascii=False,
    )
    doc_hash = sha256_text(canonical)
    source_url = snap.get("sourceUrl") or f"https://www.sharesansar.com/company/{sym.lower()}"

    res = upsert_discovery_item(
        queue=queue,
        index_by_key=index_by_key,
        staging_docs_dir=paths["staging_docs"],
        candidate={
            "symbol": sym,
            "companyName": snap.get("companyName") or company["companyName"],
            "documentType": doc_type,
            "fiscalYear": fy,
            "quarter": quarter,
            "reportingPeriod": f"{latest_period} ({doc_type})",
            "publicationDate": (snap.get("scrapedAt") or "")[:10] or None,
            "sourceUrl": source_url,
            "sourceCategory": "Stock Exchange",
            "documentHash": doc_hash,
            "contentFormat": "json",
        },
        payload_obj={
            "symbol": sym,
            "companyName": snap.get("companyName") or company["companyName"],
            "sector": snap.get("sector") or company["sector"],
            "sourceUrl": source_url,
            "scrapedAt": snap.get("scrapedAt"),
            "periods": periods,
            "tabs": tabs,
        },
    )
    counts[res] += 1
    return counts


def discover_from_official_urls(
    paths: Dict[str, Path],
    company: Dict[str, Any],
    queue: List[Dict[str, Any]],
    index_by_key: Dict[str, int],
    log_lines: List[str],
) -> Dict[str, int]:
    """Monitors recorded official website / investor relations URLs safely via SSRF-checked fetch."""
    counts = {"new": 0, "changed": 0, "unchanged": 0, "failed": 0}
    sym = company["symbol"]
    urls = [
        ("Official Company Website", company.get("officialWebsiteUrl")),
        ("Investor Relations", company.get("investorRelationsUrl")),
    ]
    for category, raw_url in urls:
        if not raw_url:
            continue
        try:
            raw_bytes, ctype, final_url = fetch_public_url_bytes(str(raw_url), timeout=15)
            doc_hash = sha256_bytes(raw_bytes)
            text_excerpt = raw_bytes[:120_000].decode("utf-8", errors="ignore")
            is_agm = "agm" in text_excerpt.lower() or "annual general meeting" in text_excerpt.lower()
            doc_type = "AGM Announcement" if is_agm else "Investor Presentation"
            fy = company.get("latestAvailableFy") or "Latest"
            res = upsert_discovery_item(
                queue=queue,
                index_by_key=index_by_key,
                staging_docs_dir=paths["staging_docs"],
                candidate={
                    "symbol": sym,
                    "companyName": company["companyName"],
                    "documentType": doc_type,
                    "fiscalYear": fy,
                    "quarter": None,
                    "reportingPeriod": f"{fy} {doc_type}",
                    "publicationDate": today_npt_date(),
                    "sourceUrl": final_url,
                    "sourceCategory": category,
                    "documentHash": doc_hash,
                    "contentFormat": "pdf" if "pdf" in ctype.lower() else "html",
                },
                payload_text=text_excerpt if "pdf" not in ctype.lower() else None,
            )
            counts[res] += 1
        except Exception as exc:
            counts["failed"] += 1
            log_lines.append(f"[WARN] {sym} ({category} URL check skipped): {exc}")
    return counts


def discover_via_gemini_web(
    paths: Dict[str, Path],
    company: Dict[str, Any],
    queue: List[Dict[str, Any]],
    index_by_key: Dict[str, int],
    log_lines: List[str],
) -> Dict[str, int]:
    """Uses Gemini Search Grounding (gemini-4-hydrogen) to discover official filings, AGM, and IR updates."""
    counts = {"new": 0, "changed": 0, "agm": 0, "announcements": 0, "failed": 0}
    sym = company["symbol"]
    prompt = f"""Research publicly available investor disclosures for NEPSE-listed company {sym} ({company['companyName']}, Sector: {company['sector']}).
Return strictly valid JSON:
{{
  "officialWebsiteUrl": "string or null",
  "investorRelationsUrl": "string or null",
  "documents": [
    {{
      "documentType": "Annual Report | Quarterly Report | AGM Announcement | Investor Presentation | Exchange Disclosure | Corporate Announcement",
      "fiscalYear": "e.g. 2081/82",
      "quarter": "Q1 | Q2 | Q3 | Q4 | Annual | null",
      "publicationDate": "YYYY-MM-DD or null",
      "sourceUrl": "https://... or null",
      "sourceCategory": "Official Company Website | Stock Exchange | Regulatory Portal | Investor Relations",
      "summary": "Brief factual note of the filing, AGM date, dividend/bonus proposal, or corporate action"
    }}
  ]
}}
Only cite verifiable public filings or exchange disclosures."""

    parsed, model_used, err = call_gemini_json(prompt, use_search=True)
    if err or not parsed:
        counts["failed"] += 1
        log_lines.append(f"[WARN] {sym} Gemini discovery: {err or 'No structured output'}")
        return counts

    docs = parsed.get("documents") or []
    if not isinstance(docs, list):
        return counts

    for doc in docs[:8]:
        if not isinstance(doc, dict):
            continue
        doc_type = str(doc.get("documentType") or "Corporate Announcement")
        fy = str(doc.get("fiscalYear") or company.get("latestAvailableFy") or "Latest")
        src_url = doc.get("sourceUrl")
        if src_url:
            try:
                validate_public_http_url(str(src_url))
            except ValueError:
                src_url = None
        summary = str(doc.get("summary") or "").strip()
        if not summary and not src_url:
            continue

        payload_obj = {
            "symbol": sym,
            "companyName": company["companyName"],
            "discoveredByModel": model_used,
            "officialWebsiteUrl": parsed.get("officialWebsiteUrl"),
            "investorRelationsUrl": parsed.get("investorRelationsUrl"),
            "document": doc,
        }
        doc_hash = sha256_text(json.dumps(payload_obj, sort_keys=True, ensure_ascii=False))
        res = upsert_discovery_item(
            queue=queue,
            index_by_key=index_by_key,
            staging_docs_dir=paths["staging_docs"],
            candidate={
                "symbol": sym,
                "companyName": company["companyName"],
                "documentType": doc_type,
                "fiscalYear": fy,
                "quarter": doc.get("quarter"),
                "reportingPeriod": f"{fy} {doc_type}",
                "publicationDate": doc.get("publicationDate"),
                "sourceUrl": src_url,
                "sourceCategory": doc.get("sourceCategory") or "Stock Exchange",
                "documentHash": doc_hash,
                "contentFormat": "json",
            },
            payload_obj=payload_obj,
        )
        if res == "new":
            counts["new"] += 1
        elif res == "changed":
            counts["changed"] += 1
        if "agm" in doc_type.lower():
            counts["agm"] += 1
        if "announcement" in doc_type.lower() or "disclosure" in doc_type.lower():
            counts["announcements"] += 1

    return counts


def run_gathering(args: argparse.Namespace) -> Dict[str, Any]:
    paths = get_project_paths()
    db_path = resolve_db_path(paths["data"])
    run_id = f"gather-{now_npt().strftime('%Y%m%d-%H%M%S')}"
    log_lines: List[str] = [f"[{now_npt_iso()}] Starting Weekly Knowledge Gathering ({run_id}) TZ=Asia/Kathmandu"]

    queue_path = paths["staging"] / "discovery_registry.json"
    queue = read_state_prefer_newer_file(db_path, "discovery_registry", queue_path, default=[])
    if not isinstance(queue, list):
        queue = []
    index_by_key: Dict[str, int] = {}
    for i, item in enumerate(queue):
        k = f"{item.get('symbol')}|{item.get('documentType')}|{item.get('fiscalYear')}|{item.get('quarter') or ''}|{item.get('sourceUrl') or ''}"
        index_by_key[k] = i

    snapshots_map = load_financial_snapshots_map(db_path)
    target_symbol = args.symbol.strip() if args.symbol else None
    companies = load_candidate_companies(paths, target_symbol, snapshots_map=snapshots_map)
    if args.limit > 0:
        companies = companies[: args.limit]

    new_discovered = 0
    changed_detected = 0
    agm_found = 0
    announcements_found = 0
    failed_checks = 0
    gemini_budget = args.gemini_limit if args.use_gemini else 0

    for comp in companies:
        local_res = scan_local_sharesansar_snapshot(
            paths, comp, queue, index_by_key, snapshots_map=snapshots_map
        )
        new_discovered += local_res["new"]
        changed_detected += local_res["changed"]

        if args.fetch_web:
            web_res = discover_from_official_urls(paths, comp, queue, index_by_key, log_lines)
            new_discovered += web_res["new"]
            changed_detected += web_res["changed"]
            failed_checks += web_res["failed"]

        if gemini_budget > 0 and os.environ.get("GEMINI_API_KEY", "").strip():
            gem_res = discover_via_gemini_web(paths, comp, queue, index_by_key, log_lines)
            new_discovered += gem_res["new"]
            changed_detected += gem_res["changed"]
            agm_found += gem_res["agm"]
            announcements_found += gem_res["announcements"]
            failed_checks += gem_res["failed"]
            gemini_budget -= 1

    write_json_atomic(queue_path, queue)
    upsert_state_json(db_path, "discovery_registry", queue)

    status = load_execution_status(paths)
    failed_jobs = read_state_prefer_newer_file(
        db_path, "failed_jobs", paths["staging"] / "failed_jobs.json", default=[]
    ) or []
    run_status = "partial_failure" if failed_checks > 0 else "success"
    summary_notes = (
        f"Scanned {len(companies)} companies; queued {new_discovered} new and {changed_detected} changed source(s) "
        f"into financial/staging/discovery_registry.json (existing distilled FY KBs untouched)."
    )

    status["weeklyGathering"] = {
        "runId": run_id,
        "lastRunAt": now_npt_iso(),
        "timezone": "Asia/Kathmandu",
        "scheduleCronUtc": "0 20 * * 6",
        "scheduleDescriptionNpt": "Every Sunday at 2:00 AM NPT",
        "status": run_status,
        "companiesScanned": len(companies),
        "newReportsDiscovered": new_discovered + changed_detected,
        "documentsProcessed": 0,
        "fyKnowledgeBasesUpdated": 0,
        "newInsightsDiscovered": 0,
        "newRisksIdentified": 0,
        "valuationRecordsUpdated": 0,
        "failedProcessingJobs": failed_checks,
        "agmDisclosuresFound": agm_found,
        "announcementsCollected": announcements_found,
        "changedSourcesDetected": changed_detected,
        "summaryNotes": summary_notes,
    }
    status.setdefault("history", []).insert(
        0,
        {
            "runId": run_id,
            "workflow": "weekly_gathering",
            "timestamp": now_npt_iso(),
            "status": run_status,
            "companiesScanned": len(companies),
            "newReportsDiscovered": new_discovered + changed_detected,
            "documentsProcessed": 0,
            "fyKnowledgeBasesUpdated": 0,
            "newInsightsDiscovered": 0,
            "newRisksIdentified": 0,
            "valuationRecordsUpdated": 0,
            "failedProcessingJobs": failed_checks,
            "note": summary_notes,
        },
    )
    save_execution_status(paths, status, queue=queue, failed_jobs=failed_jobs)
    checkpoint_db(db_path)

    log_lines.append(f"[{now_npt_iso()}] {summary_notes}")
    write_text_atomic(paths["logs"] / f"{run_id}.log", "\n".join(log_lines) + "\n")

    print(json.dumps(status["weeklyGathering"], indent=2))
    return status["weeklyGathering"]


def main() -> int:
    parser = argparse.ArgumentParser(description="NEPSE Weekly Financial Knowledge Gathering")
    parser.add_argument("--scope", choices=["all", "company", "new_only"], default="all")
    parser.add_argument("--symbol", default="", help="Optional NEPSE ticker symbol")
    parser.add_argument("--limit", type=int, default=0, help="Max companies to scan (0 = all)")
    parser.add_argument("--gemini-limit", type=int, default=10, help="Max companies for Gemini web discovery")
    parser.add_argument("--use-gemini", action="store_true", help="Enable Gemini Google Search discovery")
    parser.add_argument("--fetch-web", action="store_true", help="Fetch recorded company IR/website URLs")
    args = parser.parse_args()
    run_gathering(args)
    return 0


if __name__ == "__main__":
    sys.exit(main())
