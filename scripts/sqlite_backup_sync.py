#!/usr/bin/env python3
"""
Shared SQLite primary-storage synchronization helpers for Python collection scripts.
Uses Python's built-in sqlite3 module (zero paid or external dependencies).
Matches the unified schema defined in server/db/migrations/001_initial_schema.ts.
"""

from __future__ import annotations

import datetime as dt
import json
import sqlite3
from pathlib import Path
from typing import Any, Dict, Optional

try:
    from zoneinfo import ZoneInfo

    _NPT_TZ = ZoneInfo("Asia/Kathmandu")
except Exception:
    _NPT_TZ = dt.timezone(dt.timedelta(hours=5, minutes=45))


def _now_iso() -> str:
    return dt.datetime.now(tz=_NPT_TZ).isoformat(timespec="seconds")


def resolve_db_path(data_dir: Path) -> Path:
    resolved = data_dir.resolve()
    resolved.mkdir(parents=True, exist_ok=True)
    return resolved / "nepse.sqlite"


def _ensure_tables(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS financial_snapshots (
          symbol TEXT PRIMARY KEY,
          company_name TEXT NOT NULL,
          sector TEXT NOT NULL,
          company_id TEXT NOT NULL,
          scraped_at TEXT NOT NULL,
          source_url TEXT NOT NULL,
          periods_json TEXT NOT NULL,
          tabs_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS valuation_company_metadata (
          symbol TEXT PRIMARY KEY,
          company_name TEXT NOT NULL,
          sector TEXT NOT NULL,
          sector_group TEXT NOT NULL,
          latest_available_fy TEXT,
          updated_at TEXT NOT NULL,
          payload_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS valuation_fy_records (
          symbol TEXT NOT NULL,
          fiscal_year TEXT NOT NULL,
          fy_slug TEXT NOT NULL,
          summary_json TEXT,
          valuation_json TEXT,
          statements_json TEXT,
          intelligence_json TEXT,
          sources_json TEXT,
          markdown_note TEXT,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (symbol, fiscal_year)
        );

        CREATE TABLE IF NOT EXISTS valuation_registry_state (
          state_key TEXT PRIMARY KEY,
          payload_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS regulatory_daily_reports (
          report_date TEXT PRIMARY KEY,
          generated_at TEXT NOT NULL,
          headline TEXT,
          markdown_content TEXT,
          payload_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS regulatory_run_history (
          run_id TEXT PRIMARY KEY,
          report_date TEXT NOT NULL,
          started_at TEXT NOT NULL,
          payload_json TEXT NOT NULL
        );
        """
    )


def open_sqlite(db_path: Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA synchronous = NORMAL")
    conn.execute("PRAGMA temp_store = MEMORY")
    conn.execute("PRAGMA busy_timeout = 5000")
    conn.execute("PRAGMA foreign_keys = ON")
    _ensure_tables(conn)
    return conn


def read_state_json(db_path: Path, state_key: str, default: Any = None) -> Any:
    if not db_path.exists():
        return default
    conn = open_sqlite(db_path)
    try:
        row = conn.execute(
            "SELECT payload_json FROM valuation_registry_state WHERE state_key = ?",
            (state_key,),
        ).fetchone()
        if not row or not row["payload_json"]:
            return default
        try:
            return json.loads(row["payload_json"])
        except Exception:
            return default
    finally:
        conn.close()


def read_state_prefer_newer_file(
    db_path: Path, state_key: str, disk_path: Path, default: Any = None
) -> Any:
    db_payload = None
    db_mtime = 0.0
    if db_path.exists():
        conn = open_sqlite(db_path)
        try:
            row = conn.execute(
                "SELECT payload_json, updated_at FROM valuation_registry_state WHERE state_key = ?",
                (state_key,),
            ).fetchone()
            if row and row["payload_json"]:
                try:
                    db_payload = json.loads(row["payload_json"])
                    if row["updated_at"]:
                        db_mtime = dt.datetime.fromisoformat(
                            str(row["updated_at"]).replace("Z", "+00:00")
                        ).timestamp()
                except Exception:
                    db_payload = None
        finally:
            conn.close()

    if disk_path.exists():
        disk_mtime = disk_path.stat().st_mtime
        if db_payload is None or disk_mtime > db_mtime + 0.01:
            try:
                disk_payload = json.loads(disk_path.read_text(encoding="utf-8"))
                upsert_state_json(db_path, state_key, disk_payload)
                return disk_payload
            except Exception:
                pass
    return db_payload if db_payload is not None else default


def load_company_metadata(db_path: Path, symbol: str) -> Optional[Dict[str, Any]]:
    if not db_path.exists():
        return None
    sym = symbol.strip().upper()
    conn = open_sqlite(db_path)
    try:
        row = conn.execute(
            "SELECT payload_json FROM valuation_company_metadata WHERE symbol = ?",
            (sym,),
        ).fetchone()
        if not row or not row["payload_json"]:
            return None
        parsed = json.loads(row["payload_json"])
        return parsed if isinstance(parsed, dict) else None
    except Exception:
        return None
    finally:
        conn.close()


def load_fy_summary(db_path: Path, symbol: str, fiscal_year: str) -> Optional[Dict[str, Any]]:
    if not db_path.exists():
        return None
    sym = symbol.strip().upper()
    conn = open_sqlite(db_path)
    try:
        row = conn.execute(
            "SELECT summary_json FROM valuation_fy_records WHERE symbol = ? AND fiscal_year = ?",
            (sym, fiscal_year),
        ).fetchone()
        if not row or not row["summary_json"]:
            return None
        parsed = json.loads(row["summary_json"])
        return parsed if isinstance(parsed, dict) else None
    except Exception:
        return None
    finally:
        conn.close()


def upsert_state_json(db_path: Path, state_key: str, payload: Any) -> None:
    conn = open_sqlite(db_path)
    try:
        with conn:
            conn.execute(
                """
                INSERT INTO valuation_registry_state (state_key, payload_json, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(state_key) DO UPDATE SET
                  payload_json = excluded.payload_json,
                  updated_at = excluded.updated_at
                """,
                (state_key, json.dumps(payload, ensure_ascii=False), _now_iso()),
            )
    finally:
        conn.close()


def load_financial_snapshots_map(db_path: Path) -> Dict[str, Dict[str, Any]]:
    if not db_path.exists():
        return {}
    conn = open_sqlite(db_path)
    try:
        rows = conn.execute(
            """
            SELECT symbol, company_name, sector, company_id, scraped_at, source_url, periods_json, tabs_json
            FROM financial_snapshots
            ORDER BY symbol ASC
            """
        ).fetchall()
        out: Dict[str, Dict[str, Any]] = {}
        for r in rows:
            sym = str(r["symbol"]).strip().upper()
            try:
                periods = json.loads(r["periods_json"] or "[]")
                tabs = json.loads(r["tabs_json"] or "[]")
            except Exception:
                periods, tabs = [], []
            out[sym] = {
                "symbol": sym,
                "companyName": r["company_name"] or sym,
                "sector": r["sector"] or "Unknown",
                "companyId": r["company_id"] or "",
                "scrapedAt": r["scraped_at"] or "",
                "sourceUrl": r["source_url"] or "",
                "periods": periods,
                "tabs": tabs,
            }
        return out
    finally:
        conn.close()


def load_company_metadata_map(db_path: Path) -> Dict[str, Dict[str, Any]]:
    if not db_path.exists():
        return {}
    conn = open_sqlite(db_path)
    try:
        rows = conn.execute(
            "SELECT symbol, payload_json FROM valuation_company_metadata ORDER BY symbol ASC"
        ).fetchall()
        out: Dict[str, Dict[str, Any]] = {}
        for r in rows:
            try:
                parsed = json.loads(r["payload_json"])
                if isinstance(parsed, dict):
                    out[str(r["symbol"]).strip().upper()] = parsed
            except Exception:
                continue
        return out
    finally:
        conn.close()


def upsert_valuation_company_metadata(db_path: Path, meta: Dict[str, Any]) -> None:
    sym = str(meta.get("symbol") or "").strip().upper()
    if not sym:
        return
    conn = open_sqlite(db_path)
    try:
        with conn:
            conn.execute(
                """
                INSERT INTO valuation_company_metadata (
                  symbol, company_name, sector, sector_group, latest_available_fy, updated_at, payload_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(symbol) DO UPDATE SET
                  company_name = excluded.company_name,
                  sector = excluded.sector,
                  sector_group = excluded.sector_group,
                  latest_available_fy = excluded.latest_available_fy,
                  updated_at = excluded.updated_at,
                  payload_json = excluded.payload_json
                """,
                (
                    sym,
                    str(meta.get("companyName") or sym),
                    str(meta.get("sector") or "Unknown"),
                    str(meta.get("sectorGroup") or "Other"),
                    meta.get("latestAvailableFy"),
                    str(meta.get("lastAnalysisUpdate") or _now_iso()),
                    json.dumps(meta, ensure_ascii=False),
                ),
            )
    finally:
        conn.close()


def upsert_valuation_fy_record(
    db_path: Path,
    symbol: str,
    fiscal_year: str,
    fy_slug_val: str,
    summary: Any = None,
    valuation: Any = None,
    statements: Any = None,
    intelligence: Any = None,
    sources: Any = None,
    markdown_note: Optional[str] = None,
) -> None:
    sym = symbol.strip().upper()
    to_json = lambda v: json.dumps(v, ensure_ascii=False) if v is not None else None
    conn = open_sqlite(db_path)
    try:
        with conn:
            conn.execute(
                """
                INSERT INTO valuation_fy_records (
                  symbol, fiscal_year, fy_slug, summary_json, valuation_json,
                  statements_json, intelligence_json, sources_json, markdown_note, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(symbol, fiscal_year) DO UPDATE SET
                  fy_slug = excluded.fy_slug,
                  summary_json = COALESCE(excluded.summary_json, valuation_fy_records.summary_json),
                  valuation_json = COALESCE(excluded.valuation_json, valuation_fy_records.valuation_json),
                  statements_json = COALESCE(excluded.statements_json, valuation_fy_records.statements_json),
                  intelligence_json = COALESCE(excluded.intelligence_json, valuation_fy_records.intelligence_json),
                  sources_json = COALESCE(excluded.sources_json, valuation_fy_records.sources_json),
                  markdown_note = COALESCE(excluded.markdown_note, valuation_fy_records.markdown_note),
                  updated_at = excluded.updated_at
                """,
                (
                    sym,
                    fiscal_year,
                    fy_slug_val,
                    to_json(summary),
                    to_json(valuation),
                    to_json(statements),
                    to_json(intelligence),
                    to_json(sources),
                    markdown_note,
                    _now_iso(),
                ),
            )
    finally:
        conn.close()


def upsert_regulatory_daily_report(db_path: Path, report_json: Dict[str, Any]) -> None:
    report_date = str(report_json.get("report_date") or "").strip()
    if not report_date:
        return
    conn = open_sqlite(db_path)
    try:
        with conn:
            conn.execute(
                """
                INSERT INTO regulatory_daily_reports (
                  report_date, generated_at, headline, markdown_content, payload_json
                ) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(report_date) DO UPDATE SET
                  generated_at = excluded.generated_at,
                  headline = excluded.headline,
                  markdown_content = excluded.markdown_content,
                  payload_json = excluded.payload_json
                """,
                (
                    report_date,
                    str(report_json.get("generated_at") or _now_iso()),
                    report_json.get("headline"),
                    report_json.get("markdown_summary"),
                    json.dumps(report_json, ensure_ascii=False),
                ),
            )
    finally:
        conn.close()


def upsert_regulatory_run_history(db_path: Path, run_summary: Dict[str, Any]) -> None:
    started_at = str(run_summary.get("started_at") or _now_iso())
    report_date = str(run_summary.get("report_date") or started_at[:10])
    run_id = str(run_summary.get("run_id") or f"run-{report_date}-{started_at}")
    conn = open_sqlite(db_path)
    try:
        with conn:
            conn.execute(
                """
                INSERT INTO regulatory_run_history (run_id, report_date, started_at, payload_json)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(run_id) DO UPDATE SET
                  report_date = excluded.report_date,
                  started_at = excluded.started_at,
                  payload_json = excluded.payload_json
                """,
                (run_id, report_date, started_at, json.dumps(run_summary, ensure_ascii=False)),
            )
    finally:
        conn.close()


def checkpoint_db(db_path: Path) -> None:
    if not db_path.exists():
        return
    conn = sqlite3.connect(str(db_path), timeout=10.0)
    try:
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    finally:
        conn.close()
