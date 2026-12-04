#!/usr/bin/env python3
"""
Unit & integration tests for NEPSE Weekly Knowledge Gathering and Daily Financial Distillation.
Uses isolated temporary directories via NEPSE_FINANCIAL_DIR and NEPSE_DATA.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from distill_financial_knowledge import run_distillation, validate_knowledge_base  # noqa: E402
from gather_financial_knowledge import run_gathering  # noqa: E402
from valuation_kb_helpers import (  # noqa: E402
    get_project_paths,
    safe_subpath,
    sanitize_symbol,
    validate_public_http_url,
    write_json_atomic,
)


def make_snapshot(
    symbol: str,
    period: str,
    net_profit_k: float,
    eps: float,
    npl_pct: float = 1.5,
    car_pct: float = 13.5,
    ocf_k: float = 200_000.0,
) -> dict:
    return {
        "symbol": symbol,
        "companyName": f"{symbol} Limited",
        "sector": "Commercial Banks",
        "scrapedAt": "2026-11-27T08:00:00+05:45",
        "sourceUrl": f"https://www.sharesansar.com/company/{symbol.lower()}",
        "periods": [period],
        "tabs": [
            {
                "key": "profit_loss",
                "title": "Profit & Loss",
                "rows": [
                    {
                        "particulars": "Net Interest Income",
                        "values": ["1200000"],
                        "numericValues": [1200000],
                    },
                    {
                        "particulars": "Operating Profit",
                        "values": ["700000"],
                        "numericValues": [700000],
                    },
                    {
                        "particulars": "Profit for the period",
                        "values": [str(net_profit_k)],
                        "numericValues": [net_profit_k],
                    },
                    {
                        "particulars": "Cash Flow from Operating Activities",
                        "values": [str(ocf_k)],
                        "numericValues": [ocf_k],
                    },
                ],
            },
            {
                "key": "balance_sheet",
                "title": "Balance Sheet",
                "rows": [
                    {"particulars": "Total Assets", "values": ["10000000"], "numericValues": [10000000]},
                    {"particulars": "Total Shareholder's Equity", "values": ["1500000"], "numericValues": [1500000]},
                    {"particulars": "Total Liabilities", "values": ["8500000"], "numericValues": [8500000]},
                ],
            },
            {
                "key": "key_metrics",
                "title": "Key Metrics",
                "rows": [
                    {"particulars": "Earnings Per Share", "values": [str(eps)], "numericValues": [eps]},
                    {"particulars": "Net Worth Per Share", "values": ["210"], "numericValues": [210]},
                    {"particulars": "Return on Equity", "values": ["16.2"], "numericValues": [16.2]},
                    {"particulars": "Non-Performing Loan (NPL) Ratio", "values": [str(npl_pct)], "numericValues": [npl_pct]},
                    {"particulars": "Capital Adequacy Ratio", "values": [str(car_pct)], "numericValues": [car_pct]},
                ],
            },
        ],
    }


class FinancialKnowledgeAutomationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp_dir.name)
        self.data_dir = self.root / "data"
        self.fin_dir = self.root / "financial"
        (self.data_dir / "financials").mkdir(parents=True, exist_ok=True)
        self.fin_dir.mkdir(parents=True, exist_ok=True)

        self.prev_data = os.environ.get("NEPSE_DATA")
        self.prev_fin = os.environ.get("NEPSE_FINANCIAL_DIR")
        os.environ["NEPSE_DATA"] = str(self.data_dir)
        os.environ["NEPSE_FINANCIAL_DIR"] = str(self.fin_dir)

    def tearDown(self) -> None:
        if self.prev_data is None:
            os.environ.pop("NEPSE_DATA", None)
        else:
            os.environ["NEPSE_DATA"] = self.prev_data
        if self.prev_fin is None:
            os.environ.pop("NEPSE_FINANCIAL_DIR", None)
        else:
            os.environ["NEPSE_FINANCIAL_DIR"] = self.prev_fin
        self.tmp_dir.cleanup()

    def test_security_ssrf_and_path_confinement(self) -> None:
        blocked = [
            "http://127.0.0.1/secret",
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.1/internal",
            "http://localhost:3000/api/status",
            "file:///etc/passwd",
        ]
        for bad_url in blocked:
            with self.assertRaises(ValueError):
                validate_public_http_url(bad_url)

        self.assertEqual(validate_public_http_url("https://8.8.8.8/report.pdf"), "https://8.8.8.8/report.pdf")

        with self.assertRaises(ValueError):
            sanitize_symbol("../etc")
        with self.assertRaises(ValueError):
            safe_subpath(self.fin_dir, "../secret.json")

    def test_gathering_stages_without_overwriting_existing_fy_kb(self) -> None:
        # Pre-seed an existing distilled FY_2081_82 file
        prior_fy = self.fin_dir / "NABIL" / "FY_2081_82"
        prior_fy.mkdir(parents=True, exist_ok=True)
        sentinel = {"symbol": "NABIL", "fiscalYear": "2081/82", "metrics": {"netProfitNpr": 5_000_000_000.0}}
        write_json_atomic(prior_fy / "financial_summary.json", sentinel)
        before_text = (prior_fy / "financial_summary.json").read_text(encoding="utf-8")

        write_json_atomic(
            self.data_dir / "financials" / "NABIL.json",
            make_snapshot("NABIL", "4th Quarter 2082/2083", net_profit_k=700_000.0, eps=29.0),
        )

        stats = run_gathering(
            argparse.Namespace(scope="all", symbol="", limit=0, gemini_limit=0, use_gemini=False, fetch_web=False)
        )
        self.assertEqual(stats["companiesScanned"], 1)
        self.assertEqual(stats["newReportsDiscovered"], 1)
        # Existing distilled FY must remain completely untouched
        self.assertEqual((prior_fy / "financial_summary.json").read_text(encoding="utf-8"), before_text)

        # Running gathering again without source changes detects 0 new/changed
        stats2 = run_gathering(
            argparse.Namespace(scope="all", symbol="", limit=0, gemini_limit=0, use_gemini=False, fetch_web=False)
        )
        self.assertEqual(stats2["newReportsDiscovered"], 0)

        # Mutating source snapshot detects change and resets status to pending
        write_json_atomic(
            self.data_dir / "financials" / "NABIL.json",
            make_snapshot("NABIL", "4th Quarter 2082/2083", net_profit_k=750_000.0, eps=31.0),
        )
        stats3 = run_gathering(
            argparse.Namespace(scope="all", symbol="", limit=0, gemini_limit=0, use_gemini=False, fetch_web=False)
        )
        self.assertEqual(stats3["changedSourcesDetected"], 1)

    def test_distillation_incremental_duplicate_skip_fy_immutability_and_alerts(self) -> None:
        # Prior distilled FY 2081/82 baseline
        prior_fy = self.fin_dir / "SHIVM" / "FY_2081_82"
        prior_fy.mkdir(parents=True, exist_ok=True)
        write_json_atomic(
            prior_fy / "financial_summary.json",
            {"symbol": "SHIVM", "fiscalYear": "2081/82", "metrics": {"netProfitNpr": 1_000_000_000.0, "epsNpr": 20.0}},
        )
        prior_text = (prior_fy / "financial_summary.json").read_text(encoding="utf-8")

        # Stage newer FY 2082/83 with >20% earnings surge -> should emit major_discovery alert
        write_json_atomic(
            self.data_dir / "financials" / "SHIVM.json",
            make_snapshot("SHIVM", "4th Quarter 2082/2083", net_profit_k=1_350_000.0, eps=27.0),
        )
        # Also stage a high-risk company (NPL >= 7%, CAR < 10%) -> should emit critical_risk alert
        write_json_atomic(
            self.data_dir / "financials" / "RISKY.json",
            make_snapshot("RISKY", "4th Quarter 2082/2083", net_profit_k=120_000.0, eps=4.0, npl_pct=7.4, car_pct=9.2),
        )

        run_gathering(
            argparse.Namespace(scope="all", symbol="", limit=0, gemini_limit=0, use_gemini=False, fetch_web=False)
        )

        distill_stats = run_distillation(
            argparse.Namespace(
                scope="only_new",
                symbol="",
                fy="",
                only_new=True,
                full_reprocess=False,
                retry_failed=True,
                limit=0,
                use_gemini=False,
                validate_only=False,
            )
        )
        self.assertEqual(distill_stats["documentsProcessed"], 2)
        self.assertEqual(distill_stats["fyKnowledgeBasesUpdated"], 2)
        self.assertGreaterEqual(distill_stats["newInsightsDiscovered"], 1)
        self.assertGreaterEqual(distill_stats["newRisksIdentified"], 2)
        self.assertEqual(distill_stats["failedProcessingJobs"], 0)

        # Prior FY_2081_82 must remain untouched
        self.assertEqual((prior_fy / "financial_summary.json").read_text(encoding="utf-8"), prior_text)
        # New FY_2082_83 + cumulative verdict must exist and match TypeScript schema
        self.assertTrue((self.fin_dir / "SHIVM" / "FY_2082_83" / "analysis_summary.md").exists())
        verdict_doc = json.loads((self.fin_dir / "SHIVM" / "knowledge_base" / "latest_research_verdict.json").read_text(encoding="utf-8"))
        intel = verdict_doc["intelligence"]
        self.assertTrue(isinstance(intel["whatChangedMyMind"], list) and len(intel["whatChangedMyMind"]) >= 1)
        self.assertIn("newDiscovery", intel["whatChangedMyMind"][0])
        self.assertTrue(isinstance(intel["redFlags"], list))

        # Execution status must have both critical_risk and major_discovery alerts
        paths = get_project_paths()
        exec_status = json.loads((paths["staging"] / "execution_status.json").read_text(encoding="utf-8"))
        severities = {a["severity"] for a in exec_status["alerts"]}
        self.assertIn("critical_risk", severities)
        self.assertIn("major_discovery", severities)

        # Re-running with full_reprocess=False on same pending queue item forced pending -> skips duplicate hash
        queue = json.loads((paths["staging"] / "discovery_registry.json").read_text(encoding="utf-8"))
        queue[0]["processingStatus"] = "pending"
        write_json_atomic(paths["staging"] / "discovery_registry.json", queue)
        dup_stats = run_distillation(
            argparse.Namespace(
                scope="only_new",
                symbol="",
                fy="",
                only_new=True,
                full_reprocess=False,
                retry_failed=True,
                limit=0,
                use_gemini=False,
                validate_only=False,
            )
        )
        self.assertEqual(dup_stats["skippedDuplicates"], 1)
        self.assertEqual(dup_stats["documentsProcessed"], 0)

        # Validate-only succeeds with 0 errors
        checked, errs = validate_knowledge_base(paths)
        self.assertGreater(checked, 4)
        self.assertEqual(errs, [])

    def test_failed_job_recording_and_retry_recovery(self) -> None:
        paths = get_project_paths()
        # Insert a bad staged job pointing outside staging (triggers path traversal error cleanly)
        bad_queue = [
            {
                "discoveryId": "BAD1:2082_83:deadbeef1234",
                "symbol": "BAD1",
                "companyName": "Bad Co",
                "documentType": "Annual Report",
                "fiscalYear": "2082/83",
                "quarter": "Q4",
                "reportingPeriod": "2082/83 Annual Report",
                "publicationDate": "2026-11-27",
                "sourceUrl": None,
                "sourceCategory": "Official Company Website",
                "documentHash": "deadbeef1234567890",
                "contentFormat": "json",
                "stagedFilePath": "../../etc/passwd",
                "discoveryDate": "2026-11-27",
                "lastCheckedDate": "2026-11-27",
                "processingStatus": "pending",
                "retryCount": 0,
                "lastError": None,
                "processedAt": None,
                "distilledFyPath": None,
            }
        ]
        write_json_atomic(paths["staging"] / "discovery_registry.json", bad_queue)

        fail_stats = run_distillation(
            argparse.Namespace(
                scope="only_new",
                symbol="",
                fy="",
                only_new=True,
                full_reprocess=False,
                retry_failed=True,
                limit=0,
                use_gemini=False,
                validate_only=False,
            )
        )
        self.assertEqual(fail_stats["failedProcessingJobs"], 1)
        failed_jobs = json.loads((paths["staging"] / "failed_jobs.json").read_text(encoding="utf-8"))
        self.assertEqual(len(failed_jobs), 1)
        self.assertEqual(failed_jobs[0]["symbol"], "BAD1")

        # Fix the staged document and retry failed jobs
        doc_path = paths["staging_docs"] / "BAD1" / "fixed.json"
        write_json_atomic(doc_path, make_snapshot("BAD1", "4th Quarter 2082/2083", net_profit_k=300_000.0, eps=18.0))
        fixed_queue = json.loads((paths["staging"] / "discovery_registry.json").read_text(encoding="utf-8"))
        fixed_queue[0]["stagedFilePath"] = "documents/BAD1/fixed.json"
        write_json_atomic(paths["staging"] / "discovery_registry.json", fixed_queue)

        retry_stats = run_distillation(
            argparse.Namespace(
                scope="only_new",
                symbol="",
                fy="",
                only_new=True,
                full_reprocess=False,
                retry_failed=True,
                limit=0,
                use_gemini=False,
                validate_only=False,
            )
        )
        self.assertEqual(retry_stats["documentsProcessed"], 1)
        self.assertEqual(retry_stats["failedProcessingJobs"], 0)
        remaining_failed = json.loads((paths["staging"] / "failed_jobs.json").read_text(encoding="utf-8"))
        self.assertEqual(remaining_failed, [])


if __name__ == "__main__":
    unittest.main()
