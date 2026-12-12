#!/usr/bin/env python3
"""
Shared helpers for NEPSE Weekly Financial Gathering & Daily Knowledge Distillation.
Handles Nepal timezone (Asia/Kathmandu), strict path confinement, SSRF-safe URL fetching,
atomic JSON/text writes, staging registry management, and Gemini API integration.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import ipaddress
import json
import os
import re
import socket
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from sqlite_backup_sync import (  # noqa: E402
    read_state_prefer_newer_file,
    resolve_db_path,
    upsert_state_json,
)

try:
    from zoneinfo import ZoneInfo

    NPT_TZ = ZoneInfo("Asia/Kathmandu")
except Exception:
    NPT_TZ = dt.timezone(dt.timedelta(hours=5, minutes=45))

MAX_DOWNLOAD_BYTES = 15 * 1024 * 1024  # 15 MB hard cap
GEMINI_PRIMARY_MODEL = "gemini-4-hydrogen"
GEMINI_FALLBACK_MODEL = "gemini-3.1-flash-lite"


def now_npt() -> dt.datetime:
    return dt.datetime.now(tz=NPT_TZ)


def now_npt_iso() -> str:
    return now_npt().isoformat(timespec="seconds")


def today_npt_date() -> str:
    return now_npt().strftime("%Y-%m-%d")


def sanitize_symbol(symbol: str) -> str:
    clean = (symbol or "").strip().upper()
    if not re.fullmatch(r"[A-Z0-9._-]{1,20}", clean):
        raise ValueError(f"Invalid stock symbol: {symbol!r}")
    return clean


def fy_slug(fy: str) -> str:
    clean = re.sub(r"[^0-9A-Za-z/_-]", "", (fy or "").strip()).replace("/", "_")
    return clean or "Latest"


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_text(text: str) -> str:
    return sha256_bytes(text.encode("utf-8"))


def get_project_paths(project_root: Optional[Path] = None) -> Dict[str, Path]:
    root = (project_root or Path(__file__).resolve().parent.parent).resolve()
    custom_fin = os.environ.get("NEPSE_FINANCIAL_DIR", "").strip()
    fin_dir = Path(custom_fin).resolve() if custom_fin else (root / "financial").resolve()
    custom_data = os.environ.get("NEPSE_DATA", "").strip()
    data_dir = Path(custom_data).resolve() if custom_data else (root / "data").resolve()

    staging_dir = fin_dir / "staging"
    docs_dir = staging_dir / "documents"
    logs_dir = staging_dir / "logs"
    index_dir = fin_dir / "index"
    archive_dir = fin_dir / "archive"

    for d in (fin_dir, staging_dir, docs_dir, logs_dir, index_dir, archive_dir):
        d.mkdir(parents=True, exist_ok=True)

    return {
        "root": root,
        "data": data_dir,
        "financial": fin_dir,
        "staging": staging_dir,
        "staging_docs": docs_dir,
        "logs": logs_dir,
        "index": index_dir,
        "archive": archive_dir,
    }


def safe_subpath(base_dir: Path, rel_path: str) -> Path:
    base_resolved = base_dir.resolve()
    cleaned = (rel_path or "").replace("\\", "/").lstrip("/")
    if not cleaned or ".." in cleaned.split("/"):
        raise ValueError(f"Path traversal denied: {rel_path!r}")
    target = (base_resolved / cleaned).resolve()
    if not target.is_relative_to(base_resolved) or target == base_resolved:
        raise ValueError(f"Path escaped boundary {base_resolved}: {rel_path!r}")
    return target


def read_json_safe(path: Path, default: Any = None) -> Any:
    try:
        if not path.exists():
            return default
        with path.open("r", encoding="utf-8") as fh:
            return json.load(fh)
    except Exception:
        return default


def write_json_atomic(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(
        prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent)
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=2, ensure_ascii=False)
            fh.write("\n")
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def write_text_atomic(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(
        prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent)
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def _is_blocked_ip(ip_str: str) -> bool:
    try:
        ip = ipaddress.ip_address(ip_str)
    except ValueError:
        return True
    return bool(
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def validate_public_http_url(raw_url: str) -> str:
    url = (raw_url or "").strip()
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise ValueError("Only http and https URLs are allowed.")
    if parsed.username or parsed.password:
        raise ValueError("URLs containing embedded credentials are blocked.")
    host = (parsed.hostname or "").strip().lower()
    if not host:
        raise ValueError("URL host is missing.")
    if host in ("localhost", "localhost.localdomain") or host.endswith(
        (".local", ".internal", ".localhost")
    ):
        raise ValueError(f"Blocked internal/local host: {host}")

    # Direct IP literal check
    try:
        ipaddress.ip_address(host)
        if _is_blocked_ip(host):
            raise ValueError(f"Blocked private, loopback, or link-local IP: {host}")
        return url
    except ValueError as exc:
        if "Blocked" in str(exc):
            raise

    # DNS resolution check (if reachable)
    try:
        infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80))
        if not infos:
            raise ValueError(f"Unable to resolve host: {host}")
        for info in infos:
            ip_addr = info[4][0]
            if _is_blocked_ip(ip_addr):
                raise ValueError(f"Host {host} resolved to blocked IP {ip_addr}")
    except socket.gaierror as exc:
        raise ValueError(f"DNS lookup failed for {host}: {exc}") from exc

    return url


class _SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        resolved = urllib.parse.urljoin(req.full_url, newurl)
        validate_public_http_url(resolved)
        return super().redirect_request(req, fp, code, msg, headers, resolved)


def fetch_public_url_bytes(raw_url: str, timeout: int = 20) -> Tuple[bytes, str, str]:
    safe_url = validate_public_http_url(raw_url)
    opener = urllib.request.build_opener(_SafeRedirectHandler())
    req = urllib.request.Request(
        safe_url,
        headers={
            "User-Agent": "NEPSE-Valuation-Research-Bot/1.0 (+https://github.com)",
            "Accept": "application/pdf,text/html,application/json,text/plain;q=0.9,*/*;q=0.5",
        },
    )
    with opener.open(req, timeout=timeout) as resp:
        final_url = resp.geturl()
        validate_public_http_url(final_url)
        ctype = resp.headers.get("Content-Type", "application/octet-stream")
        chunks: List[bytes] = []
        total = 0
        while True:
            chunk = resp.read(65536)
            if not chunk:
                break
            total += len(chunk)
            if total > MAX_DOWNLOAD_BYTES:
                raise ValueError("Remote document exceeded 15 MB safety limit.")
            chunks.append(chunk)
        return b"".join(chunks), ctype, final_url


def default_execution_status() -> Dict[str, Any]:
    return {
        "timezone": "Asia/Kathmandu",
        "weeklyGathering": {
            "runId": None,
            "lastRunAt": None,
            "timezone": "Asia/Kathmandu",
            "scheduleCronUtc": "0 20 * * 6",
            "scheduleDescriptionNpt": "Every Sunday at 2:00 AM NPT",
            "status": "idle",
            "companiesScanned": 0,
            "newReportsDiscovered": 0,
            "documentsProcessed": 0,
            "fyKnowledgeBasesUpdated": 0,
            "newInsightsDiscovered": 0,
            "newRisksIdentified": 0,
            "valuationRecordsUpdated": 0,
            "failedProcessingJobs": 0,
            "summaryNotes": "Awaiting first scheduled or manual weekly gathering run.",
        },
        "dailyDistillation": {
            "runId": None,
            "lastRunAt": None,
            "timezone": "Asia/Kathmandu",
            "scheduleCronUtc": "15 17 * * *",
            "scheduleDescriptionNpt": "Every day at 11:00 PM NPT",
            "status": "idle",
            "companiesScanned": 0,
            "newReportsDiscovered": 0,
            "documentsProcessed": 0,
            "fyKnowledgeBasesUpdated": 0,
            "newInsightsDiscovered": 0,
            "newRisksIdentified": 0,
            "valuationRecordsUpdated": 0,
            "failedProcessingJobs": 0,
            "skippedDuplicates": 0,
            "summaryNotes": "Awaiting first scheduled or manual daily distillation run.",
        },
        "queueSummary": {
            "totalStaged": 0,
            "pending": 0,
            "processed": 0,
            "failed": 0,
            "skippedDuplicates": 0,
        },
        "notificationSettings": {
            "notifyCriticalRisks": True,
            "notifyMajorDiscoveries": True,
        },
        "alerts": [],
        "recentQueueItems": [],
        "failedJobs": [],
        "history": [],
    }


def load_execution_status(paths: Dict[str, Path]) -> Dict[str, Any]:
    status_path = paths["staging"] / "execution_status.json"
    db_path = resolve_db_path(paths["data"])
    data = read_state_prefer_newer_file(db_path, "execution_status", status_path)
    base = default_execution_status()
    if isinstance(data, dict):
        for key in (
            "weeklyGathering",
            "dailyDistillation",
            "queueSummary",
            "notificationSettings",
        ):
            if isinstance(data.get(key), dict):
                base[key].update(data[key])
        if isinstance(data.get("alerts"), list):
            base["alerts"] = data["alerts"]
        if isinstance(data.get("history"), list):
            base["history"] = data["history"]
    return base


def compute_queue_summary(queue: List[Dict[str, Any]]) -> Dict[str, int]:
    return {
        "totalStaged": len(queue),
        "pending": sum(1 for item in queue if item.get("processingStatus") == "pending"),
        "processed": sum(1 for item in queue if item.get("processingStatus") == "processed"),
        "failed": sum(1 for item in queue if item.get("processingStatus") == "failed"),
        "skippedDuplicates": sum(
            1 for item in queue if item.get("processingStatus") == "skipped_duplicate"
        ),
    }


def save_execution_status(
    paths: Dict[str, Path],
    status: Dict[str, Any],
    queue: Optional[List[Dict[str, Any]]] = None,
    failed_jobs: Optional[List[Dict[str, Any]]] = None,
) -> None:
    db_path = resolve_db_path(paths["data"])
    if queue is not None:
        status["queueSummary"] = compute_queue_summary(queue)
        status["recentQueueItems"] = queue[:40]
    if failed_jobs is not None:
        status["failedJobs"] = failed_jobs[:60]
    status["alerts"] = (status.get("alerts") or [])[:50]
    status["history"] = (status.get("history") or [])[:40]
    write_json_atomic(paths["staging"] / "execution_status.json", status)
    upsert_state_json(db_path, "execution_status", status)
    if queue is not None:
        upsert_state_json(db_path, "discovery_registry", queue)
    if failed_jobs is not None:
        upsert_state_json(db_path, "failed_jobs", failed_jobs)


def call_gemini_json(
    prompt: str,
    pdf_bytes: Optional[bytes] = None,
    use_search: bool = False,
) -> Tuple[Optional[Dict[str, Any]], Optional[str], Optional[str]]:
    """
    Calls Gemini API via google-genai SDK using gemini-4-hydrogen (fallback gemini-3.1-flash-lite).
    Does NOT pass deprecated sampling parameters (temperature/topP/topK) to Gemini 4 models.
    Returns (parsed_json_or_none, model_used_or_none, error_or_none).
    """
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        return None, None, "GEMINI_API_KEY not configured"

    try:
        from google import genai  # type: ignore
        from google.genai import types  # type: ignore
    except ImportError:
        return None, None, "google-genai Python package not installed"

    client = genai.Client(
        api_key=api_key,
        http_options=types.HttpOptions(headers={"User-Agent": "aistudio-build"}),
    )

    contents: Any = prompt
    if pdf_bytes:
        contents = [
            types.Part.from_bytes(data=pdf_bytes, mime_type="application/pdf"),
            prompt,
        ]

    config_kwargs: Dict[str, Any] = {}
    if use_search:
        config_kwargs["tools"] = [{"google_search": {}}]
    else:
        config_kwargs["response_mime_type"] = "application/json"

    last_err = None
    for model_name in (GEMINI_PRIMARY_MODEL, GEMINI_FALLBACK_MODEL):
        try:
            resp = client.models.generate_content(
                model=model_name,
                contents=contents,
                config=types.GenerateContentConfig(**config_kwargs),
            )
            raw = (getattr(resp, "text", None) or "").strip()
            parsed = extract_json_object(raw)
            if parsed is not None:
                return parsed, model_name, None
            last_err = f"{model_name} returned non-JSON payload"
        except Exception as exc:
            last_err = f"{model_name}: {exc}"
    return None, None, last_err


def extract_json_object(raw_text: str) -> Optional[Dict[str, Any]]:
    if not raw_text:
        return None
    cleaned = re.sub(r"```(?:json)?", "", raw_text, flags=re.IGNORECASE).replace("```", "").strip()
    try:
        val = json.loads(cleaned)
        if isinstance(val, dict):
            return val
    except Exception:
        pass
    first = cleaned.find("{")
    last = cleaned.rfind("}")
    if first != -1 and last > first:
        try:
            val = json.loads(cleaned[first : last + 1])
            if isinstance(val, dict):
                return val
        except Exception:
            return None
    return None


def parse_nepal_fy_from_period(period_label: str) -> Tuple[str, Optional[str]]:
    """Extracts canonical Nepal FY 'YYYY/YY' and quarter 'Q1'..'Q4'|'Annual' from labels like '1st Quarter 2083/2084'."""
    text = (period_label or "").strip()
    quarter = None
    low = text.lower()
    if "1st" in low or "q1" in low or "first" in low:
        quarter = "Q1"
    elif "2nd" in low or "q2" in low or "second" in low:
        quarter = "Q2"
    elif "3rd" in low or "q3" in low or "third" in low:
        quarter = "Q3"
    elif "4th" in low or "q4" in low or "fourth" in low:
        quarter = "Q4"
    elif "annual" in low or "full year" in low:
        quarter = "Annual"

    m = re.search(r"(20\d{2})\s*[/\-]\s*(?:20)?(\d{2})", text)
    if m:
        fy = f"{m.group(1)}/{m.group(2)}"
    else:
        m2 = re.search(r"(20\d{2})", text)
        fy = f"{m2.group(1)}/{str(int(m2.group(1)) + 1)[-2:]}" if m2 else "Latest"
    return fy, quarter
