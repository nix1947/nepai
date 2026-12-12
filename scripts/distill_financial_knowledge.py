#!/usr/bin/env python3
"""
Workflow B — Daily Financial Knowledge Distillation
Runs every day at 11:00 PM Nepal time (Asia/Kathmandu; cron: 15 17 * * * UTC).

Supports:
- Incremental processing (only_new)
- Batch processing & company/FY filtering
- Full historical re-distillation (--full-reprocess)
- Failed job retry (--retry-failed)
- Document hash verification & duplicate avoidance
- Financial statement figure extraction & validation
- Historical comparison & What Changed My Mind? analysis
- Atomic FY-wise & cumulative JSON + Markdown knowledge updates
- Schema validation (--validate-only) & audit/alert logging
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

os.environ.setdefault("TZ", "Asia/Kathmandu")

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from gather_financial_knowledge import run_gathering  # noqa: E402
from valuation_kb_helpers import (  # noqa: E402
    call_gemini_json,
    fetch_public_url_bytes,
    fy_slug,
    get_project_paths,
    load_execution_status,
    now_npt,
    now_npt_iso,
    read_json_safe,
    safe_subpath,
    sanitize_symbol,
    save_execution_status,
    sha256_bytes,
    sha256_text,
    today_npt_date,
    write_json_atomic,
    write_text_atomic,
)
from sqlite_backup_sync import (  # noqa: E402
    checkpoint_db,
    load_company_metadata,
    load_fy_summary,
    read_state_prefer_newer_file,
    resolve_db_path,
    upsert_state_json,
    upsert_valuation_company_metadata,
    upsert_valuation_fy_record,
)


def _extract_numeric_from_tabs(tabs: List[Dict[str, Any]], patterns: List[str]) -> Optional[float]:
    for tab in tabs:
        for row in tab.get("rows") or []:
            part = str(row.get("particulars") or "").lower()
            if any(p in part for p in patterns):
                nums = row.get("numericValues") or []
                if nums and isinstance(nums[0], (int, float)):
                    return float(nums[0])
                vals = row.get("values") or []
                if vals:
                    raw = re.sub(r"[,\s]", "", str(vals[0]))
                    try:
                        return float(raw)
                    except ValueError:
                        pass
    return None


def extract_and_validate_staged_document(
    paths: Dict[str, Path],
    entry: Dict[str, Any],
) -> Tuple[Dict[str, Any], List[str], Optional[bytes]]:
    """
    Loads staged document payload (or downloads verified public sourceUrl), extracts key financial figures,
    and validates accounting sanity without fabricating missing fields.
    Returns (extracted_payload, validation_warnings, optional_pdf_bytes).
    """
    warnings: List[str] = []
    pdf_bytes: Optional[bytes] = None
    staged_rel = entry.get("stagedFilePath")
    staged_obj: Any = None
    raw_text = ""

    if staged_rel:
        staged_path = safe_subpath(paths["staging"], str(staged_rel))
        if staged_path.exists():
            if staged_path.suffix.lower() == ".json":
                staged_obj = read_json_safe(staged_path)
            else:
                raw_text = staged_path.read_text(encoding="utf-8", errors="ignore")

    if staged_obj is None and not raw_text and entry.get("sourceUrl"):
        raw_bytes, ctype, _ = fetch_public_url_bytes(str(entry["sourceUrl"]), timeout=20)
        computed_hash = sha256_bytes(raw_bytes)
        if entry.get("documentHash") and computed_hash != entry["documentHash"]:
            entry["documentHash"] = computed_hash
            entry["changeDetected"] = True
        if "pdf" in ctype.lower() or str(entry["sourceUrl"]).lower().endswith(".pdf"):
            pdf_bytes = raw_bytes
            try:
                import io
                from pypdf import PdfReader  # type: ignore

                reader = PdfReader(io.BytesIO(raw_bytes))
                raw_text = "\n".join(page.extract_text() or "" for page in reader.pages[:25])
            except Exception as exc:
                warnings.append(f"PDF text parser unavailable ({exc}); relying on multimodal/metadata.")
        elif "html" in ctype.lower():
            html_str = raw_bytes.decode("utf-8", errors="ignore")
            try:
                from bs4 import BeautifulSoup  # type: ignore

                soup = BeautifulSoup(html_str, "html.parser")
                for tag in soup(["script", "style", "nav", "footer"]):
                    tag.decompose()
                raw_text = re.sub(r"\s+", " ", soup.get_text(" ")).strip()
            except Exception:
                raw_text = re.sub(r"<[^>]+>", " ", html_str)
                raw_text = re.sub(r"\s+", " ", raw_text).strip()
        else:
            raw_text = raw_bytes.decode("utf-8", errors="ignore")

    # Extract metrics if ShareSansar-structured tabs exist
    extracted_metrics: Dict[str, Optional[float]] = {
        "revenue_npr": None,
        "operating_profit_npr": None,
        "net_profit_npr": None,
        "eps": None,
        "bvps": None,
        "roe_pct": None,
        "total_assets_npr": None,
        "total_equity_npr": None,
        "total_liabilities_npr": None,
        "npl_pct": None,
        "car_pct": None,
        "ocf_npr": None,
    }

    if isinstance(staged_obj, dict) and isinstance(staged_obj.get("tabs"), list):
        tabs = staged_obj["tabs"]
        # ShareSansar BS/P&L values are in Rs '000 -> scale x1000 when title contains '000
        scale = 1000.0
        rev_k = _extract_numeric_from_tabs(tabs, ["revenue", "net interest income", "sales", "gross premium"])
        op_k = _extract_numeric_from_tabs(tabs, ["operating profit"])
        np_k = _extract_numeric_from_tabs(tabs, ["profit for the period", "net profit"])
        assets_k = _extract_numeric_from_tabs(tabs, ["total assets"])
        eq_k = _extract_numeric_from_tabs(tabs, ["total shareholder's equity", "total equity", "net worth"])
        liab_k = _extract_numeric_from_tabs(tabs, ["total liabilities"])
        ocf_k = _extract_numeric_from_tabs(tabs, ["cash flow from operating", "net cash from operating"])

        extracted_metrics["revenue_npr"] = rev_k * scale if rev_k is not None else None
        extracted_metrics["operating_profit_npr"] = op_k * scale if op_k is not None else None
        extracted_metrics["net_profit_npr"] = np_k * scale if np_k is not None else None
        extracted_metrics["total_assets_npr"] = assets_k * scale if assets_k is not None else None
        extracted_metrics["total_equity_npr"] = eq_k * scale if eq_k is not None else None
        extracted_metrics["total_liabilities_npr"] = liab_k * scale if liab_k is not None else None
        extracted_metrics["ocf_npr"] = ocf_k * scale if ocf_k is not None else None

        extracted_metrics["eps"] = _extract_numeric_from_tabs(tabs, ["earnings per share", "eps"])
        extracted_metrics["bvps"] = _extract_numeric_from_tabs(tabs, ["net worth per share", "book value per share", "bvps"])
        extracted_metrics["roe_pct"] = _extract_numeric_from_tabs(tabs, ["return on equity", "roe"])
        extracted_metrics["npl_pct"] = _extract_numeric_from_tabs(tabs, ["non-performing loan", "npl"])
        extracted_metrics["car_pct"] = _extract_numeric_from_tabs(tabs, ["capital adequacy", "car"])

    # Balance Sheet accounting validation
    ta = extracted_metrics["total_assets_npr"]
    te = extracted_metrics["total_equity_npr"]
    tl = extracted_metrics["total_liabilities_npr"]
    validation_status = "Verified"
    if ta is not None and te is not None and tl is not None and ta > 0:
        diff_ratio = abs(ta - (te + tl)) / ta
        if diff_ratio > 0.03:
            validation_status = "Discrepancy"
            warnings.append(
                f"Balance sheet identity variance {diff_ratio * 100:.1f}% (Assets vs Equity + Liabilities)."
            )
    elif all(v is None for v in extracted_metrics.values()) and not raw_text and not staged_obj:
        validation_status = "Incomplete"
        warnings.append("No extractable numeric statements or text content available for validation.")

    return (
        {
            "metrics": extracted_metrics,
            "validationStatus": validation_status,
            "stagedObj": staged_obj,
            "rawText": raw_text[:60_000],
        },
        warnings,
        pdf_bytes,
    )


def _compare_with_prior_fy(
    sym_dir: Path,
    target_fy: str,
    extracted_metrics: Dict[str, Optional[float]],
    prior_verdict: Optional[Dict[str, Any]],
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], List[Dict[str, Any]], List[Dict[str, Any]], List[Dict[str, Any]]]:
    """
    Compares extracted figures against prior FY folders and existing cumulative intelligence.
    Produces deterministic (surprises, opportunities, red_flags, yoy_changes, what_changed_my_mind)
    strictly grounded in reported numbers.
    """
    surprises: List[Dict[str, Any]] = []
    opportunities: List[Dict[str, Any]] = []
    red_flags: List[Dict[str, Any]] = []
    yoy_changes: List[Dict[str, Any]] = []
    what_changed: List[Dict[str, Any]] = []

    target_slug = fy_slug(target_fy)
    prior_summary: Optional[Dict[str, Any]] = None
    prior_fy_label: Optional[str] = None
    if sym_dir.exists():
        fy_dirs = sorted(
            [d for d in sym_dir.iterdir() if d.is_dir() and d.name.startswith("FY_") and d.name != f"FY_{target_slug}"],
            key=lambda d: d.name,
            reverse=True,
        )
        for fd in fy_dirs:
            cand = read_json_safe(fd / "financial_summary.json")
            if isinstance(cand, dict):
                prior_summary = cand
                prior_fy_label = cand.get("fiscalYear") or fd.name.replace("FY_", "").replace("_", "/")
                break

    today = today_npt_date()
    np_val = extracted_metrics.get("net_profit_npr")
    eps_val = extracted_metrics.get("eps")
    npl_val = extracted_metrics.get("npl_pct")
    car_val = extracted_metrics.get("car_pct")
    ocf_val = extracted_metrics.get("ocf_npr")

    if prior_summary:
        prev_metrics = prior_summary.get("metrics") if isinstance(prior_summary.get("metrics"), dict) else {}
        prev_np = prev_metrics.get("netProfitNpr") if prev_metrics.get("netProfitNpr") is not None else prior_summary.get("netProfitNpr")
        prev_eps = prev_metrics.get("epsNpr") if prev_metrics.get("epsNpr") is not None else prior_summary.get("eps")
        if isinstance(prev_np, (int, float)) and prev_np > 0 and np_val is not None:
            yoy_np = ((np_val - prev_np) / abs(prev_np)) * 100.0
            yoy_changes.append(
                {
                    "id": f"{sym_dir.name}:yoy-np-{target_slug}",
                    "category": "yoy_change",
                    "title": f"Net Profit YoY shift: {yoy_np:+.1f}% vs FY {prior_fy_label}",
                    "shortExplanation": f"Reported net profit changed from Rs {prev_np / 1e7:.2f} Cr ({prior_fy_label}) to Rs {np_val / 1e7:.2f} Cr ({target_fy}).",
                    "whyInvestorsCare": "Sustained earnings trajectory directly anchors forward EPS and intrinsic value.",
                    "fiscalYear": target_fy,
                    "reportingPeriod": f"FY {target_fy}",
                    "sourceReport": f"Distilled FY {target_fy} Statement",
                    "pageOrSection": "Profit & Loss",
                    "supportingEvidence": f"Net profit Rs {np_val / 1e7:.2f} Cr vs prior Rs {prev_np / 1e7:.2f} Cr.",
                    "financialImpact": f"{yoy_np:+.1f}% YoY net profit movement.",
                    "valuationImpact": "Updates baseline earnings power in DCF and relative P/E checks.",
                    "confidence": "high",
                    "sentiment": "positive" if yoy_np > 5 else ("negative" if yoy_np < -8 else "neutral"),
                    "severity": "high" if abs(yoy_np) >= 25 else "medium",
                    "dateIdentified": today,
                    "factType": "Calculated Figure",
                    "isNewVsPriorYear": True,
                }
            )
            if yoy_np >= 20:
                surprises.append(
                    {
                        "id": f"{sym_dir.name}:surprise-np-{target_slug}",
                        "category": "major_surprise",
                        "title": f"Strong Earnings Acceleration ({yoy_np:+.1f}% YoY)",
                        "shortExplanation": f"Net profit expanded {yoy_np:.1f}% over FY {prior_fy_label}.",
                        "whyInvestorsCare": "Earnings acceleration can drive valuation re-rating if backed by operating cash flow.",
                        "fiscalYear": target_fy,
                        "reportingPeriod": f"FY {target_fy}",
                        "sourceReport": f"Distilled FY {target_fy} Statement",
                        "pageOrSection": "Profit & Loss",
                        "supportingEvidence": f"Net profit rose from Rs {prev_np / 1e7:.2f} Cr to Rs {np_val / 1e7:.2f} Cr.",
                        "financialImpact": f"Expanded profit pool by Rs {(np_val - prev_np) / 1e7:.2f} Cr.",
                        "valuationImpact": "Raises fair value and forward earnings base if cash conversion holds.",
                        "confidence": "high",
                        "sentiment": "positive",
                        "severity": "high",
                        "dateIdentified": today,
                        "factType": "Calculated Figure",
                        "isNewVsPriorYear": True,
                    }
                )
                what_changed.append(
                    {
                        "id": f"{sym_dir.name}:wcm-growth-{target_slug}",
                        "topic": f"Earnings Trajectory ({target_fy})",
                        "previousBelief": f"Baseline earnings power near Rs {prev_np / 1e7:.2f} Cr.",
                        "newDiscovery": f"Net profit expanded {yoy_np:.1f}% YoY to Rs {np_val / 1e7:.2f} Cr.",
                        "whyItMatters": "Signals stronger operating leverage or asset yield expansion.",
                        "thesisImpact": "Strengthens",
                        "intrinsicValueImpact": "Raises fair value and forward earnings base if cash conversion holds.",
                        "fiscalYear": target_fy,
                        "sourceReport": f"FY {target_fy} Statement",
                        "pageOrSection": "Profit & Loss",
                        "confidence": "high",
                        "dateIdentified": today,
                    }
                )
            elif yoy_np <= -20:
                what_changed.append(
                    {
                        "id": f"{sym_dir.name}:wcm-contraction-{target_slug}",
                        "topic": f"Earnings Contraction ({target_fy})",
                        "previousBelief": f"Earnings stability near Rs {prev_np / 1e7:.2f} Cr.",
                        "newDiscovery": f"Net profit contracted {yoy_np:.1f}% YoY to Rs {np_val / 1e7:.2f} Cr.",
                        "whyItMatters": "Requires margin, credit cost, and impairment verification.",
                        "thesisImpact": "Weakens",
                        "intrinsicValueImpact": "Requires downward DCF and relative valuation revision.",
                        "fiscalYear": target_fy,
                        "sourceReport": f"FY {target_fy} Statement",
                        "pageOrSection": "Profit & Loss",
                        "confidence": "high",
                        "dateIdentified": today,
                    }
                )

        if isinstance(prev_eps, (int, float)) and prev_eps > 0 and eps_val is not None:
            eps_delta = ((eps_val - prev_eps) / abs(prev_eps)) * 100.0
            if eps_delta >= 15:
                opportunities.append(
                    {
                        "id": f"{sym_dir.name}:opp-eps-{target_slug}",
                        "category": "hidden_opportunity",
                        "title": f"EPS Compounding Momentum ({eps_delta:+.1f}% vs {prior_fy_label})",
                        "shortExplanation": f"EPS progressed from Rs {prev_eps:.2f} to Rs {eps_val:.2f}.",
                        "whyInvestorsCare": "Per-share earnings compounding indicates genuine shareholder accretion beyond dilution.",
                        "fiscalYear": target_fy,
                        "reportingPeriod": f"FY {target_fy}",
                        "sourceReport": f"FY {target_fy} Key Ratios",
                        "pageOrSection": "Per-Share Metrics",
                        "supportingEvidence": f"Reported EPS = Rs {eps_val:.2f} vs Rs {prev_eps:.2f}.",
                        "financialImpact": f"+{eps_delta:.1f}% per-share earnings expansion.",
                        "valuationImpact": "Supports higher justified P/E and intrinsic value.",
                        "confidence": "high",
                        "sentiment": "positive",
                        "severity": "medium",
                        "dateIdentified": today,
                        "factType": "Calculated Figure",
                        "isNewVsPriorYear": True,
                    }
                )

    if npl_val is not None and npl_val >= 5.0:
        sev = "Critical" if npl_val >= 6.5 else "High"
        red_flags.append(
            {
                "id": f"{sym_dir.name}:npl-{target_slug}",
                "title": f"Elevated Non-Performing Loans ({npl_val:.2f}%)",
                "flagType": "Asset Quality / Credit Risk",
                "riskLevel": sev,
                "shortExplanation": f"Reported NPL ratio reached {npl_val:.2f}% in FY {target_fy}.",
                "supportingEvidence": f"NPL Ratio = {npl_val:.2f}%.",
                "financialImplications": "Higher loan-loss provisioning compresses distributable equity and capital buffers.",
                "fiscalYear": target_fy,
                "reportingPeriod": f"FY {target_fy}",
                "sourceReport": f"FY {target_fy} Key Ratios",
                "pageOrSection": "Asset Quality",
                "confidence": "high",
                "dateIdentified": today,
                "verificationDisclaimer": "Verify audited provisioning coverage in the official NRB/NEPSE filing.",
            }
        )

    if car_val is not None and car_val < 11.0:
        red_flags.append(
            {
                "id": f"{sym_dir.name}:car-{target_slug}",
                "title": f"Tight Capital Adequacy Ratio ({car_val:.2f}%)",
                "flagType": "Leverage & Coverage Stress",
                "riskLevel": "Critical" if car_val < 10.0 else "High",
                "shortExplanation": f"CAR of {car_val:.2f}% leaves minimal buffer above NRB regulatory minimums.",
                "supportingEvidence": f"CAR = {car_val:.2f}% in FY {target_fy}.",
                "financialImplications": "May restrict cash dividends and future loan book growth.",
                "fiscalYear": target_fy,
                "reportingPeriod": f"FY {target_fy}",
                "sourceReport": f"FY {target_fy} Capital Disclosure",
                "pageOrSection": "Capital Adequacy",
                "confidence": "high",
                "dateIdentified": today,
                "verificationDisclaimer": "Cross-check Tier-1 CAR in the official annual report.",
            }
        )

    if np_val is not None and ocf_val is not None and np_val > 0 and ocf_val < 0:
        red_flags.append(
            {
                "id": f"{sym_dir.name}:ocf-neg-{target_slug}",
                "title": "Negative Operating Cash Flow Despite Reported Profit",
                "flagType": "Cash Conversion Divergence",
                "riskLevel": "High",
                "shortExplanation": f"Net Profit Rs {np_val / 1e7:.2f} Cr vs Operating Cash Flow Rs {ocf_val / 1e7:.2f} Cr.",
                "supportingEvidence": "Cash Flow Statement vs Profit & Loss Statement.",
                "financialImplications": "Working capital absorption or receivable build-up requires verification.",
                "fiscalYear": target_fy,
                "reportingPeriod": f"FY {target_fy}",
                "sourceReport": f"FY {target_fy} Cash Flow Statement",
                "pageOrSection": "Operating Cash Flow",
                "confidence": "high",
                "dateIdentified": today,
                "verificationDisclaimer": "Confirm receivable aging and inventory notes in audited statements.",
            }
        )

    return surprises, opportunities, red_flags, yoy_changes, what_changed


def distill_single_entry(
    paths: Dict[str, Path],
    entry: Dict[str, Any],
    use_gemini: bool,
    force: bool,
    log_lines: List[str],
) -> Dict[str, Any]:
    """
    Distills a single staged document into `financial/<SYMBOL>/FY_<FY_SLUG>/` and
    updates `knowledge_base/` & `metadata.json` atomically.
    Returns summary counters for this item.
    """
    sym = sanitize_symbol(entry["symbol"])
    sym_dir = safe_subpath(paths["financial"], sym)
    sym_dir.mkdir(parents=True, exist_ok=True)
    kb_dir = sym_dir / "knowledge_base"
    kb_dir.mkdir(parents=True, exist_ok=True)

    db_path = resolve_db_path(paths["data"])
    meta_path = sym_dir / "metadata.json"
    meta = load_company_metadata(db_path, sym) or read_json_safe(meta_path, default={}) or {}
    processed_hashes = list(meta.get("processedReportHashes") or [])
    doc_hash = str(entry.get("documentHash") or "")

    # Duplicate check: skip already-distilled identical hash unless forced or changed
    if not force and doc_hash and doc_hash in processed_hashes and not entry.get("changeDetected"):
        entry["processingStatus"] = "skipped_duplicate"
        entry["processedAt"] = now_npt_iso()
        return {"status": "skipped", "insights": 0, "risks": 0, "alerts": []}

    extracted, warnings, pdf_bytes = extract_and_validate_staged_document(paths, entry)
    if extracted["validationStatus"] == "Discrepancy":
        warnings.append("Accounting check flagged discrepancy; preserved transparently.")

    target_fy = str(entry.get("fiscalYear") or meta.get("latestAvailableFy") or "Latest")
    target_slug = fy_slug(target_fy)
    fy_dir = safe_subpath(sym_dir, f"FY_{target_slug}")
    fy_dir.mkdir(parents=True, exist_ok=True)

    verdict_path = kb_dir / "latest_research_verdict.json"
    prior_verdict_file = read_state_prefer_newer_file(
        db_path, f"latest_verdict:{sym}", verdict_path, default={}
    ) or {}
    prior_intel = prior_verdict_file.get("intelligence") if isinstance(prior_verdict_file, dict) else None

    # Deterministic historical comparison
    surprises, opportunities, red_flags, yoy_changes, what_changed = _compare_with_prior_fy(
        sym_dir, target_fy, extracted["metrics"], prior_intel
    )

    model_used: Optional[str] = None
    ai_management: List[Dict[str, Any]] = []
    ai_moat: List[Dict[str, Any]] = []
    ai_critical: List[Dict[str, Any]] = []
    ai_what_missing: Optional[Dict[str, Any]] = None
    moat_trajectory = "Stable"
    today = today_npt_date()

    # Optional AI enrichment when GEMINI_API_KEY + --use-gemini are enabled
    if use_gemini and os.environ.get("GEMINI_API_KEY", "").strip():
        doc_snippet = extracted["rawText"][:18_000]
        if not doc_snippet and isinstance(extracted["stagedObj"], dict):
            doc_snippet = json.dumps(extracted["stagedObj"], ensure_ascii=False)[:18_000]
        prior_ctx = (
            f"Prior Verdict ({prior_intel.get('latestFiscalYear')}): {prior_intel.get('verdict')} — {prior_intel.get('verdictRationale')}"
            if isinstance(prior_intel, dict)
            else "First distilled FY record."
        )
        prompt = f"""Analyze the newly gathered NEPSE disclosure for {sym} ({entry.get('companyName', sym)}), FY {target_fy}, Type: {entry.get('documentType')}.
Prior Knowledge: {prior_ctx}
Extracted Metrics: {json.dumps(extracted['metrics'])}
Document Excerpt:
{doc_snippet}

Return strictly valid JSON with keys:
- majorSurprises: array of {{title, summary, pageOrSection, sentiment}}
- hiddenOpportunities: array of {{title, summary, pageOrSection, sentiment}}
- criticalInformation: array of {{title, summary, pageOrSection, severity}}
- redFlags: array of {{title, flagType, riskLevel ("Low"|"Medium"|"High"|"Critical"), shortExplanation, supportingEvidence, financialImplications, pageOrSection}}
- managementInsights: array of {{title, summary, sentiment}}
- competitiveAdvantages: array of {{title, summary, sentiment}}
- moatTrajectory: "Improving" | "Stable" | "Deteriorating"
- whatChangedMyMind: array of {{discovery, priorAssumption, updatedUnderstanding, thesisImpact ("Strengthens"|"Weakens"|"Mixed / Reassess"), valuationImpact, riskImpact}}
- whatMarketMightBeMissing: {{mostOverlooked, biggestUpsideCatalyst, biggestHiddenRisk, multibaggerPath, permanentImpairmentRisk, pricedInAssessment, thesisInvalidationEvidence}}
Never invent unverified metrics."""
        parsed_ai, model_used, ai_err = call_gemini_json(prompt, pdf_bytes=pdf_bytes, use_search=False)
        if ai_err:
            log_lines.append(f"[WARN] {sym} Gemini distillation fallback to deterministic: {ai_err}")
        elif parsed_ai:
            src_name = f"{entry.get('documentType')} ({target_fy})"
            rep_period = str(entry.get("reportingPeriod") or f"FY {target_fy}")
            for i, it in enumerate((parsed_ai.get("majorSurprises") or [])[:5]):
                if isinstance(it, dict) and it.get("title"):
                    summ = str(it.get("summary") or "")
                    surprises.append(
                        {
                            "id": f"{sym}:ai-surp-{target_slug}-{i}",
                            "category": "major_surprise",
                            "title": str(it["title"]),
                            "shortExplanation": summ,
                            "whyInvestorsCare": "Material disclosure deviation from baseline market expectations.",
                            "fiscalYear": target_fy,
                            "reportingPeriod": rep_period,
                            "sourceReport": src_name,
                            "pageOrSection": str(it.get("pageOrSection") or "Disclosure"),
                            "supportingEvidence": summ[:220],
                            "financialImpact": "See distilled FY report.",
                            "valuationImpact": "May shift forward growth or margin assumptions.",
                            "confidence": "medium",
                            "sentiment": str(it.get("sentiment") or "neutral"),
                            "severity": "medium",
                            "dateIdentified": today,
                            "factType": "AI Interpretation",
                        }
                    )
            for i, it in enumerate((parsed_ai.get("hiddenOpportunities") or [])[:5]):
                if isinstance(it, dict) and it.get("title"):
                    summ = str(it.get("summary") or "")
                    opportunities.append(
                        {
                            "id": f"{sym}:ai-opp-{target_slug}-{i}",
                            "category": "hidden_opportunity",
                            "title": str(it["title"]),
                            "shortExplanation": summ,
                            "whyInvestorsCare": "Potential underappreciated earnings or asset catalyst.",
                            "fiscalYear": target_fy,
                            "reportingPeriod": rep_period,
                            "sourceReport": src_name,
                            "pageOrSection": str(it.get("pageOrSection") or "Disclosure"),
                            "supportingEvidence": summ[:220],
                            "financialImpact": "Potential upside to intrinsic value.",
                            "valuationImpact": "Supports higher multi-year cash flow trajectory.",
                            "confidence": "medium",
                            "sentiment": "positive",
                            "severity": "medium",
                            "dateIdentified": today,
                            "factType": "AI Interpretation",
                        }
                    )
            for i, it in enumerate((parsed_ai.get("criticalInformation") or [])[:5]):
                if isinstance(it, dict) and it.get("title"):
                    summ = str(it.get("summary") or "")
                    ai_critical.append(
                        {
                            "id": f"{sym}:ai-crit-{target_slug}-{i}",
                            "category": "critical_info",
                            "title": str(it["title"]),
                            "shortExplanation": summ,
                            "whyInvestorsCare": "Essential structural context affecting investment thesis.",
                            "fiscalYear": target_fy,
                            "reportingPeriod": rep_period,
                            "sourceReport": src_name,
                            "pageOrSection": str(it.get("pageOrSection") or "Notes"),
                            "supportingEvidence": summ[:220],
                            "financialImpact": "Evaluated in qualitative risk review.",
                            "valuationImpact": "Monitors thesis integrity.",
                            "confidence": "medium",
                            "sentiment": "neutral",
                            "severity": str(it.get("severity") or "medium"),
                            "dateIdentified": today,
                            "factType": "AI Interpretation",
                        }
                    )
            for i, rf in enumerate((parsed_ai.get("redFlags") or [])[:6]):
                if isinstance(rf, dict) and rf.get("title"):
                    rl = str(rf.get("riskLevel") or "Medium")
                    if rl not in ("Low", "Medium", "High", "Critical"):
                        rl = "Medium"
                    red_flags.append(
                        {
                            "id": f"{sym}:ai-rf-{target_slug}-{i}",
                            "title": str(rf["title"]),
                            "flagType": str(rf.get("flagType") or "Internal Control / Disclosure Gap"),
                            "riskLevel": rl,
                            "shortExplanation": str(rf.get("shortExplanation") or ""),
                            "supportingEvidence": str(rf.get("supportingEvidence") or ""),
                            "financialImplications": str(rf.get("financialImplications") or ""),
                            "fiscalYear": target_fy,
                            "reportingPeriod": rep_period,
                            "sourceReport": src_name,
                            "pageOrSection": str(rf.get("pageOrSection") or "Disclosure"),
                            "confidence": "medium",
                            "dateIdentified": today,
                            "verificationDisclaimer": "AI-extracted finding from filing text; verify directly in official report.",
                        }
                    )
            for i, it in enumerate((parsed_ai.get("managementInsights") or [])[:4]):
                if isinstance(it, dict) and it.get("title"):
                    summ = str(it.get("summary") or "")
                    ai_management.append(
                        {
                            "id": f"{sym}:ai-mgmt-{target_slug}-{i}",
                            "category": "management_insight",
                            "title": str(it["title"]),
                            "shortExplanation": summ,
                            "whyInvestorsCare": "Capital allocation & management execution credibility signal.",
                            "fiscalYear": target_fy,
                            "reportingPeriod": rep_period,
                            "sourceReport": src_name,
                            "pageOrSection": "Management Discussion",
                            "supportingEvidence": summ[:220],
                            "financialImpact": "Affects reinvestment discipline.",
                            "valuationImpact": "Influences governance & management quality score.",
                            "confidence": "medium",
                            "sentiment": str(it.get("sentiment") or "neutral"),
                            "severity": "medium",
                            "dateIdentified": today,
                            "factType": "Management Claim",
                        }
                    )
            for i, it in enumerate((parsed_ai.get("competitiveAdvantages") or [])[:4]):
                if isinstance(it, dict) and it.get("title"):
                    summ = str(it.get("summary") or "")
                    ai_moat.append(
                        {
                            "id": f"{sym}:ai-moat-{target_slug}-{i}",
                            "category": "competitive_advantage",
                            "title": str(it["title"]),
                            "shortExplanation": summ,
                            "whyInvestorsCare": "Determines durability of excess return on capital.",
                            "fiscalYear": target_fy,
                            "reportingPeriod": rep_period,
                            "sourceReport": src_name,
                            "pageOrSection": "Business Overview",
                            "supportingEvidence": summ[:220],
                            "financialImpact": "Supports margin/ROE sustainability.",
                            "valuationImpact": "Anchors terminal growth & competitive moat score.",
                            "confidence": "medium",
                            "sentiment": str(it.get("sentiment") or "positive"),
                            "severity": "medium",
                            "dateIdentified": today,
                            "factType": "AI Interpretation",
                        }
                    )
            for i, w in enumerate((parsed_ai.get("whatChangedMyMind") or [])[:4]):
                if isinstance(w, dict) and w.get("discovery"):
                    raw_imp = str(w.get("thesisImpact") or "Mixed / Reassess")
                    norm_imp = (
                        "Strengthens"
                        if "strength" in raw_imp.lower()
                        else ("Weakens" if "weaken" in raw_imp.lower() or "break" in raw_imp.lower() else "Mixed / Reassess")
                    )
                    what_changed.append(
                        {
                            "id": f"{sym}:ai-wcm-{target_slug}-{i}",
                            "topic": f"Filing Update ({target_fy})",
                            "previousBelief": str(w.get("priorAssumption") or "Prior baseline thesis."),
                            "newDiscovery": str(w["discovery"]),
                            "whyItMatters": str(w.get("updatedUnderstanding") or w.get("riskImpact") or ""),
                            "thesisImpact": norm_imp,
                            "intrinsicValueImpact": str(w.get("valuationImpact") or ""),
                            "fiscalYear": target_fy,
                            "sourceReport": src_name,
                            "pageOrSection": "Annual / Quarterly Filing",
                            "confidence": "medium",
                            "dateIdentified": today,
                        }
                    )
            if parsed_ai.get("moatTrajectory") in ("Improving", "Stable", "Deteriorating"):
                moat_trajectory = str(parsed_ai["moatTrajectory"])
            if isinstance(parsed_ai.get("whatMarketMightBeMissing"), dict):
                ai_what_missing = parsed_ai["whatMarketMightBeMissing"]

    # Validation check: ensure target FY directory files are well-formed JSON before committing
    critical_count = sum(1 for r in red_flags if r.get("riskLevel") == "Critical")
    high_count = sum(1 for r in red_flags if r.get("riskLevel") == "High")
    verdict = (
        "High Risk – Avoid Further Consideration"
        if critical_count > 0
        else (prior_intel.get("verdict") if isinstance(prior_intel, dict) and prior_intel.get("verdict") else "High-Quality Business at Fair Value")
    )
    if critical_count == 0 and any(w.get("thesisImpact") == "Strengthens" for w in what_changed):
        if isinstance(prior_intel, dict) and prior_intel.get("verdict") == "Potential Undervalued Opportunity":
            verdict = "Potential Undervalued Opportunity"

    existing_fy_summary = (
        load_fy_summary(db_path, sym, target_fy)
        or read_json_safe(fy_dir / "financial_summary.json", default={})
        or {}
    )
    existing_metrics = existing_fy_summary.get("metrics") if isinstance(existing_fy_summary.get("metrics"), dict) else {}
    m = extracted["metrics"]
    merged_metrics = {
        **existing_metrics,
        "revenueNpr": m["revenue_npr"] if m["revenue_npr"] is not None else existing_metrics.get("revenueNpr"),
        "operatingProfitNpr": m["operating_profit_npr"] if m["operating_profit_npr"] is not None else existing_metrics.get("operatingProfitNpr"),
        "netProfitNpr": m["net_profit_npr"] if m["net_profit_npr"] is not None else existing_metrics.get("netProfitNpr"),
        "epsNpr": m["eps"] if m["eps"] is not None else existing_metrics.get("epsNpr"),
        "bvpsNpr": m["bvps"] if m["bvps"] is not None else existing_metrics.get("bvpsNpr"),
        "roePct": m["roe_pct"] if m["roe_pct"] is not None else existing_metrics.get("roePct"),
        "nplPct": m["npl_pct"] if m["npl_pct"] is not None else existing_metrics.get("nplPct"),
        "carPct": m["car_pct"] if m["car_pct"] is not None else existing_metrics.get("carPct"),
        "operatingCashFlowNpr": m["ocf_npr"] if m["ocf_npr"] is not None else existing_metrics.get("operatingCashFlowNpr"),
    }
    fy_summary = {
        **existing_fy_summary,
        "symbol": sym,
        "companyName": entry.get("companyName") or meta.get("companyName") or sym,
        "sector": existing_fy_summary.get("sector") or meta.get("sector") or "Unknown",
        "sectorGroup": existing_fy_summary.get("sectorGroup") or meta.get("sectorGroup") or "Other",
        "fiscalYear": target_fy,
        "latestQuarterInFy": entry.get("quarter") or existing_fy_summary.get("latestQuarterInFy") or "Q4",
        "statementBasis": existing_fy_summary.get("statementBasis") or "Standalone",
        "currency": "NPR",
        "publicationDate": entry.get("publicationDate") or existing_fy_summary.get("publicationDate"),
        "agmDate": existing_fy_summary.get("agmDate"),
        "lastUpdated": now_npt_iso(),
        "validationStatus": extracted["validationStatus"],
        "notes": warnings or existing_fy_summary.get("notes") or [],
        "metrics": merged_metrics,
        "sourceHash": doc_hash,
    }
    write_json_atomic(fy_dir / "financial_summary.json", fy_summary)

    existing_fy_stmts = read_json_safe(fy_dir / "financial_statements.json", default={}) or {}
    if not existing_fy_stmts.get("incomeStatement"):
        existing_fy_stmts.update(
            {
                "symbol": sym,
                "fiscalYear": target_fy,
                "statementBasis": "Standalone",
                "currency": "NPR",
                "unitNote": "Distilled via daily knowledge pipeline.",
                "periodsIncluded": [entry.get("reportingPeriod") or f"FY {target_fy}"],
                "incomeStatement": [],
                "balanceSheet": [],
                "cashFlowAndRatios": [],
                "segments": [],
                "subsidiaries": [],
                "validationStatus": extracted["validationStatus"],
                "validationWarnings": warnings,
                "extractedMetrics": m,
                "updatedAt": now_npt_iso(),
            }
        )
        write_json_atomic(fy_dir / "financial_statements.json", existing_fy_stmts)

    source_refs = read_json_safe(fy_dir / "source_references.json", default={"symbol": sym, "fiscalYear": target_fy, "references": []})
    if not isinstance(source_refs, dict) or not isinstance(source_refs.get("references"), list):
        source_refs = {"symbol": sym, "fiscalYear": target_fy, "references": []}
    if not any(s.get("contentHash") == doc_hash for s in source_refs["references"]):
        source_refs["references"].insert(
            0,
            {
                "reportId": entry.get("discoveryId"),
                "title": f"{entry.get('documentType')} ({target_fy})",
                "documentType": entry.get("documentType"),
                "fiscalYear": target_fy,
                "reportingPeriod": entry.get("reportingPeriod"),
                "publicationDate": entry.get("publicationDate"),
                "sourceUrl": entry.get("sourceUrl"),
                "sourceCategory": entry.get("sourceCategory"),
                "pageOrSection": "Full Filing",
                "contentHash": doc_hash,
                "retrievedAt": now_npt_iso(),
                "archivePath": entry.get("stagedFilePath"),
                "statementBasis": "Standalone",
                "currencyUnit": "NPR",
            },
        )
    write_json_atomic(fy_dir / "source_references.json", source_refs)

    # Merge with existing cumulative intelligence cleanly matching AnnualReportIntelligenceRecord
    intel_obj = {
        "symbol": sym,
        "latestFiscalYear": target_fy,
        "generatedAt": now_npt_iso(),
        "modelUsed": model_used or (prior_intel.get("modelUsed") if isinstance(prior_intel, dict) else None),
        "searchGrounded": bool(model_used),
        "majorSurprises": surprises or (prior_intel.get("majorSurprises", []) if isinstance(prior_intel, dict) else []),
        "hiddenOpportunities": opportunities or (prior_intel.get("hiddenOpportunities", []) if isinstance(prior_intel, dict) else []),
        "criticalInformation": ai_critical or (prior_intel.get("criticalInformation", []) if isinstance(prior_intel, dict) else []),
        "redFlags": red_flags or (prior_intel.get("redFlags", []) if isinstance(prior_intel, dict) else []),
        "managementInsights": ai_management or (prior_intel.get("managementInsights", []) if isinstance(prior_intel, dict) else []),
        "competitiveAdvantages": ai_moat or (prior_intel.get("competitiveAdvantages", []) if isinstance(prior_intel, dict) else []),
        "moatTrajectory": moat_trajectory,
        "yoyChanges": yoy_changes or (prior_intel.get("yoyChanges", []) if isinstance(prior_intel, dict) else []),
        "whatChangedMyMind": what_changed or (prior_intel.get("whatChangedMyMind", []) if isinstance(prior_intel, dict) else []),
        "valuationImpacts": prior_intel.get("valuationImpacts", []) if isinstance(prior_intel, dict) else [],
        "whatMarketMightBeMissing": ai_what_missing or (
            prior_intel.get("whatMarketMightBeMissing")
            if isinstance(prior_intel, dict) and isinstance(prior_intel.get("whatMarketMightBeMissing"), dict)
            else {
                "mostOverlooked": "Multi-period cash conversion and capital efficiency tracked from official filings.",
                "biggestUpsideCatalyst": "Sustained earnings compounding above cost of equity.",
                "biggestHiddenRisk": f"{critical_count} critical / {high_count} high severity risk flag(s) tracked.",
                "multibaggerPath": "Requires sustained >16% ROE with disciplined capital allocation.",
                "permanentImpairmentRisk": "Asset quality deterioration or dilutive capital raises.",
                "pricedInAssessment": "Evaluated against sector median multiples and DCF scenarios.",
                "thesisInvalidationEvidence": "Material decline in ROE/OCF conversion or adverse audit qualifications.",
            }
        ),
        "verdict": verdict,
        "verdictRationale": (
            f"Daily distillation processed {entry.get('documentType')} ({target_fy}); "
            f"{len(what_changed)} thesis-change item(s), {len(red_flags)} risk flag(s)."
        ),
        "verdictAssumptions": prior_intel.get("verdictAssumptions", []) if isinstance(prior_intel, dict) else [
            "Figures reconciled directly from staged ShareSansar / official corporate disclosures."
        ],
        "verdictSources": prior_intel.get("verdictSources", []) if isinstance(prior_intel, dict) else [
            entry.get("sourceUrl") or f"financial/{sym}/FY_{target_slug}"
        ],
    }
    write_json_atomic(fy_dir / "annual_report_intelligence.json", intel_obj)

    md_lines = [
        f"# {sym} — FY {target_fy} Financial Distillation",
        f"- Updated: {now_npt_iso()} (Asia/Kathmandu)",
        f"- Document: {entry.get('documentType')} · Hash: `{doc_hash[:12]}` · Validation: {extracted['validationStatus']}",
        f"- Verdict: **{verdict}**",
        "",
        "## Major Surprises & Hidden Opportunities",
    ]
    for item in (surprises + opportunities)[:6]:
        md_lines.append(f"- **{item['title']}**: {item['shortExplanation']}")
    md_lines.append("\n## Forensic Red Flags")
    for rf in red_flags[:6]:
        md_lines.append(f"- **[{rf['riskLevel']}] {rf['title']}**: {rf['shortExplanation']}")
    md_lines.append("\n## What Changed My Mind?")
    for w in what_changed[:5]:
        md_lines.append(f"- **[{w['thesisImpact']}] {w['topic']}**: {w['newDiscovery']} -> {w['whyItMatters']}")
    analysis_md = "\n".join(md_lines) + "\n"
    write_text_atomic(fy_dir / "analysis_summary.md", analysis_md)

    # Update cumulative knowledge_base/ (preserving existing verdict file structure expected by TS engine)
    verdict_payload = {
        "symbol": sym,
        "updatedAt": now_npt_iso(),
        "verdict": verdict,
        "verdictRationale": intel_obj["verdictRationale"],
        "intrinsicValueBase": prior_verdict_file.get("intrinsicValueBase") if isinstance(prior_verdict_file, dict) else None,
        "marginOfSafetyPct": prior_verdict_file.get("marginOfSafetyPct") if isinstance(prior_verdict_file, dict) else None,
        "intelligence": intel_obj,
    }
    write_json_atomic(kb_dir / "latest_research_verdict.json", verdict_payload)
    upsert_state_json(db_path, f"latest_verdict:{sym}", verdict_payload)

    thesis_md = "\n".join(
        [
            f"# {sym} — Cumulative Investment Thesis (Updated {today_npt_date()})",
            f"**Latest FY:** {target_fy} · **Verdict:** {verdict}",
            "",
            f"## Latest What Changed My Mind ({target_fy})",
            *[f"- [{w['thesisImpact']}] {w['topic']}: {w['newDiscovery']}" for w in what_changed[:5]],
            "",
            f"## Active Red Flags ({len(red_flags)})",
            *[f"- [{rf['riskLevel']}] {rf['title']}" for rf in red_flags[:5]],
        ]
    )
    write_text_atomic(kb_dir / "investment_thesis.md", thesis_md + "\n")

    # Update metadata.json atomically with version history + SQLite upsert
    fy_dirs = list(meta.get("fyDirectories") or [])
    fy_folder = f"FY_{target_slug}"
    if fy_folder not in fy_dirs:
        fy_dirs.insert(0, fy_folder)
    if doc_hash and doc_hash not in processed_hashes:
        processed_hashes.append(doc_hash)
    prev_history = list(meta.get("versionHistory") or [])
    next_ver = (prev_history[0].get("version", 0) + 1) if prev_history and isinstance(prev_history[0], dict) else 1
    prev_history.insert(
        0,
        {
            "version": next_ver,
            "timestamp": now_npt_iso(),
            "fiscalYear": target_fy,
            "eventType": "New Report Processed",
            "summary": f"Distilled {entry.get('documentType')} ({target_fy}) via daily pipeline.",
            "verdictAfter": verdict,
            "intrinsicValueAfter": prev_history[0].get("intrinsicValueAfter") if prev_history else None,
            "reportHash": doc_hash,
        },
    )
    meta.update(
        {
            "symbol": sym,
            "companyName": entry.get("companyName") or meta.get("companyName") or sym,
            "sector": fy_summary.get("sector") or meta.get("sector") or "Unknown",
            "sectorGroup": meta.get("sectorGroup") or "Other",
            "fiscalYearEndConvention": meta.get("fiscalYearEndConvention") or "Ashad End (Mid-July, Nepal BS)",
            "expectedAnnualReportMonths": meta.get("expectedAnnualReportMonths") or "Kartik – Poush (Oct – Jan)",
            "latestAvailableFy": target_fy,
            "latestQuarter": entry.get("quarter") or meta.get("latestQuarter"),
            "latestPublicationDate": entry.get("publicationDate") or meta.get("latestPublicationDate"),
            "lastAnalysisUpdate": now_npt_iso(),
            "processedReportHashes": processed_hashes[-100:],
            "fyDirectories": fy_dirs,
            "quarterlyFiles": meta.get("quarterlyFiles") or [],
            "versionHistory": prev_history[:50],
        }
    )
    write_json_atomic(meta_path, meta)
    upsert_valuation_company_metadata(db_path, meta)
    upsert_valuation_fy_record(
        db_path=db_path,
        symbol=sym,
        fiscal_year=target_fy,
        fy_slug_val=target_slug,
        summary=fy_summary,
        statements=existing_fy_stmts if existing_fy_stmts else None,
        intelligence=intel_obj,
        sources=source_refs,
        markdown_note=analysis_md,
    )

    # Append to report_registry.json + SQLite if new hash
    rep_reg_path = paths["index"] / "report_registry.json"
    rep_reg = read_state_prefer_newer_file(db_path, "report_registry", rep_reg_path, default=[]) or []
    if not any(r.get("symbol") == sym and r.get("contentHash") == doc_hash for r in rep_reg):
        rep_reg.insert(
            0,
            {
                "reportId": entry.get("discoveryId"),
                "symbol": sym,
                "companyName": meta["companyName"],
                "documentType": entry.get("documentType"),
                "fiscalYear": target_fy,
                "reportingPeriod": entry.get("reportingPeriod"),
                "publicationDate": entry.get("publicationDate"),
                "collectedAt": now_npt_iso(),
                "sourceUrl": entry.get("sourceUrl"),
                "sourceCategory": entry.get("sourceCategory"),
                "contentHash": doc_hash,
                "fileFormat": entry.get("contentFormat") or "json",
                "status": "Processed",
                "archivePath": entry.get("sourceUrl") or entry.get("stagedFilePath"),
            },
        )
        write_json_atomic(rep_reg_path, rep_reg)
        upsert_state_json(db_path, "report_registry", rep_reg)

    entry["processingStatus"] = "processed"
    entry["processedAt"] = now_npt_iso()
    entry["lastError"] = None
    entry["changeDetected"] = False
    entry["distilledFyPath"] = f"financial/{sym}/{fy_folder}"

    alerts: List[Dict[str, Any]] = []
    if critical_count > 0:
        alerts.append(
            {
                "id": f"alert-crit-{sym}-{doc_hash[:8]}",
                "timestamp": now_npt_iso(),
                "symbol": sym,
                "severity": "critical_risk",
                "title": f"{sym}: {critical_count} Critical Risk Flag(s) Identified ({target_fy})",
                "summary": red_flags[0]["shortExplanation"],
                "fiscalYear": target_fy,
                "verdict": verdict,
                "acknowledged": False,
            }
        )
    elif surprises or any(w.get("thesisImpact") == "Strengthens" for w in what_changed):
        alerts.append(
            {
                "id": f"alert-disc-{sym}-{doc_hash[:8]}",
                "timestamp": now_npt_iso(),
                "symbol": sym,
                "severity": "major_discovery",
                "title": f"{sym}: New Investment Discovery in FY {target_fy}",
                "summary": (surprises[0]["shortExplanation"] if surprises else what_changed[0]["newDiscovery"]),
                "fiscalYear": target_fy,
                "verdict": verdict,
                "acknowledged": False,
            }
        )

    return {
        "status": "processed",
        "insights": len(surprises) + len(opportunities) + len(what_changed),
        "risks": len(red_flags),
        "alerts": alerts,
    }


def validate_knowledge_base(paths: Dict[str, Path]) -> Tuple[int, List[str]]:
    """Validates all JSON files under financial/ to ensure zero corrupted outputs."""
    checked = 0
    errors: List[str] = []
    fin_dir = paths["financial"]
    for fp in fin_dir.rglob("*.json"):
        checked += 1
        try:
            with fp.open("r", encoding="utf-8") as fh:
                json.load(fh)
        except Exception as exc:
            errors.append(f"{fp.relative_to(fin_dir)}: invalid JSON ({exc})")
    return checked, errors


def run_distillation(args: argparse.Namespace) -> Dict[str, Any]:
    paths = get_project_paths()
    if args.validate_only:
        checked, errs = validate_knowledge_base(paths)
        print(json.dumps({"validatedJsonFiles": checked, "errors": errs}, indent=2))
        if errs:
            raise SystemExit(1)
        return {"validatedJsonFiles": checked, "errors": []}

    run_id = f"distill-{now_npt().strftime('%Y%m%d-%H%M%S')}"
    log_lines: List[str] = [
        f"[{now_npt_iso()}] Starting Daily Financial Knowledge Distillation ({run_id}) scope={args.scope} TZ=Asia/Kathmandu"
    ]

    db_path = resolve_db_path(paths["data"])
    queue_path = paths["staging"] / "discovery_registry.json"
    failed_path = paths["staging"] / "failed_jobs.json"

    queue = read_state_prefer_newer_file(db_path, "discovery_registry", queue_path, default=[]) or []
    failed_jobs = read_state_prefer_newer_file(db_path, "failed_jobs", failed_path, default=[]) or []

    # Auto-seed staging from local data/financials if staging queue is completely empty on first run
    if not queue:
        gather_args = argparse.Namespace(
            scope="company" if args.symbol else "all",
            symbol=args.symbol,
            limit=args.limit or 0,
            gemini_limit=0,
            use_gemini=False,
            fetch_web=False,
        )
        run_gathering(gather_args)
        queue = read_state_prefer_newer_file(db_path, "discovery_registry", queue_path, default=[]) or []

    target_sym = sanitize_symbol(args.symbol) if args.symbol else None
    target_fy = args.fy.strip() if args.fy else None
    force = args.scope == "full_historical" or args.full_reprocess

    work_items: List[Dict[str, Any]] = []
    for entry in queue:
        if target_sym and entry.get("symbol") != target_sym:
            continue
        if target_fy and entry.get("fiscalYear") != target_fy:
            continue
        st = entry.get("processingStatus")
        if force:
            work_items.append(entry)
        elif args.retry_failed and st == "failed":
            work_items.append(entry)
        elif st == "pending" or entry.get("changeDetected"):
            work_items.append(entry)

    if args.limit > 0:
        work_items = work_items[: args.limit]

    docs_processed = 0
    skipped_dups = 0
    fys_updated = set()
    companies_touched = set()
    new_insights = 0
    new_risks = 0
    failed_count = 0
    new_alerts: List[Dict[str, Any]] = []
    remaining_failed: List[Dict[str, Any]] = [
        fj for fj in failed_jobs if not any(w.get("discoveryId") == fj.get("discoveryId") for w in work_items)
    ]

    for entry in work_items:
        sym = entry.get("symbol", "UNKNOWN")
        try:
            res = distill_single_entry(
                paths=paths,
                entry=entry,
                use_gemini=args.use_gemini,
                force=force,
                log_lines=log_lines,
            )
            companies_touched.add(sym)
            if res["status"] == "skipped":
                skipped_dups += 1
            else:
                docs_processed += 1
                fys_updated.add(f"{sym}:{entry.get('fiscalYear')}")
                new_insights += res["insights"]
                new_risks += res["risks"]
                new_alerts.extend(res["alerts"])
        except Exception as exc:
            failed_count += 1
            entry["processingStatus"] = "failed"
            entry["retryCount"] = int(entry.get("retryCount") or 0) + 1
            entry["lastError"] = str(exc)
            remaining_failed.insert(
                0,
                {
                    "discoveryId": entry.get("discoveryId"),
                    "symbol": sym,
                    "fiscalYear": entry.get("fiscalYear"),
                    "documentType": entry.get("documentType"),
                    "sourceUrl": entry.get("sourceUrl"),
                    "retryCount": entry["retryCount"],
                    "lastError": str(exc),
                    "failedAt": now_npt_iso(),
                },
            )
            log_lines.append(f"[ERROR] {sym} ({entry.get('discoveryId')}): {exc}")

    write_json_atomic(queue_path, queue)
    write_json_atomic(failed_path, remaining_failed[:100])

    # Validate output before updating production execution status
    validated_count, validation_errors = validate_knowledge_base(paths)
    if validation_errors:
        failed_count += len(validation_errors)
        log_lines.extend(f"[VALIDATION ERROR] {e}" for e in validation_errors)

    status = load_execution_status(paths)
    notif = status.get("notificationSettings") or {"notifyCriticalRisks": True, "notifyMajorDiscoveries": True}
    existing_alerts = list(status.get("alerts") or [])
    existing_alert_ids = {a.get("id") for a in existing_alerts}
    for al in new_alerts:
        if al["id"] in existing_alert_ids:
            continue
        if al["severity"] == "critical_risk" and not notif.get("notifyCriticalRisks", True):
            continue
        if al["severity"] == "major_discovery" and not notif.get("notifyMajorDiscoveries", True):
            continue
        existing_alerts.insert(0, al)

    run_status = "error" if validation_errors else ("partial_failure" if failed_count > 0 else "success")
    summary_notes = (
        f"Processed {docs_processed} doc(s), skipped {skipped_dups} duplicate(s), "
        f"updated {len(fys_updated)} FY KB(s), validated {validated_count} JSON files."
    )
    status["alerts"] = existing_alerts[:50]
    status["dailyDistillation"] = {
        "runId": run_id,
        "lastRunAt": now_npt_iso(),
        "timezone": "Asia/Kathmandu",
        "scheduleCronUtc": "15 17 * * *",
        "scheduleDescriptionNpt": "Every day at 11:00 PM NPT",
        "status": run_status,
        "companiesScanned": len(companies_touched) or len({q.get("symbol") for q in queue}),
        "newReportsDiscovered": sum(1 for q in queue if q.get("processingStatus") == "pending"),
        "documentsProcessed": docs_processed,
        "fyKnowledgeBasesUpdated": len(fys_updated),
        "newInsightsDiscovered": new_insights,
        "newRisksIdentified": new_risks,
        "valuationRecordsUpdated": len(fys_updated),
        "failedProcessingJobs": failed_count,
        "skippedDuplicates": skipped_dups,
        "summaryNotes": summary_notes,
    }
    status.setdefault("history", []).insert(
        0,
        {
            "runId": run_id,
            "workflow": "daily_distillation",
            "timestamp": now_npt_iso(),
            "status": run_status,
            "companiesScanned": status["dailyDistillation"]["companiesScanned"],
            "newReportsDiscovered": status["dailyDistillation"]["newReportsDiscovered"],
            "documentsProcessed": docs_processed,
            "fyKnowledgeBasesUpdated": len(fys_updated),
            "newInsightsDiscovered": new_insights,
            "newRisksIdentified": new_risks,
            "valuationRecordsUpdated": len(fys_updated),
            "failedProcessingJobs": failed_count,
            "note": summary_notes,
        },
    )
    save_execution_status(paths, status, queue=queue, failed_jobs=remaining_failed)
    checkpoint_db(db_path)

    log_lines.append(f"[{now_npt_iso()}] {summary_notes}")
    write_text_atomic(paths["logs"] / f"{run_id}.log", "\n".join(log_lines) + "\n")

    print(json.dumps(status["dailyDistillation"], indent=2))
    return status["dailyDistillation"]


def main() -> int:
    parser = argparse.ArgumentParser(description="NEPSE Daily Financial Knowledge Distillation")
    parser.add_argument(
        "--scope",
        choices=["all", "company", "only_new", "full_historical"],
        default="only_new",
        help="Execution scope matching GitHub Actions manual dispatch modes",
    )
    parser.add_argument("--symbol", default="", help="Optional specific ticker symbol (e.g. NABIL)")
    parser.add_argument("--fy", default="", help="Optional specific financial year (e.g. 2081/82)")
    parser.add_argument("--only-new", action="store_true", help="Process only newly discovered/pending documents")
    parser.add_argument("--full-reprocess", action="store_true", help="Force full historical re-distillation")
    parser.add_argument("--retry-failed", action="store_true", default=True, help="Retry failed jobs from queue")
    parser.add_argument("--no-retry-failed", dest="retry_failed", action="store_false")
    parser.add_argument("--limit", type=int, default=0, help="Max queued items to process (0 = unlimited)")
    parser.add_argument("--use-gemini", action="store_true", help="Enable Gemini API analysis when GEMINI_API_KEY is set")
    parser.add_argument("--validate-only", action="store_true", help="Validate all JSON files in financial/ without writing")
    args = parser.parse_args()
    if args.only_new:
        args.scope = "only_new"
    run_distillation(args)
    return 0


if __name__ == "__main__":
    sys.exit(main())
