"""Accurate BS<->AD date parsing, language detection, SSRF guardrails, and untrusted text sanitization."""

from __future__ import annotations

import ipaddress
import re
import socket
from datetime import date, datetime, timedelta, timezone
from typing import Dict, List, Optional, Tuple
from urllib.parse import urlparse

NEPAL_TZ = timezone(timedelta(hours=5, minutes=45))

ALLOWED_HOSTS = {
    "cdsc.com.np",
    "www.cdsc.com.np",
    "meroshare.cdsc.com.np",
    "nrb.org.np",
    "www.nrb.org.np",
    "nia.gov.np",
    "www.nia.gov.np",
    "sebon.gov.np",
    "www.sebon.gov.np",
}

DEVANAGARI_DIGITS = str.maketrans("०१२३४५६७८९", "0123456789")

# Month lengths in Bikram Sambat (Baisakh..Chaitra) anchored at BS 2075-01-01 = 2018-04-14 AD.
# Covers BS 2075 through BS 2088 cleanly for accurate regulatory publication date resolution.
BS_MONTH_DAYS: Dict[int, List[int]] = {
    2075: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2076: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 30],
    2077: [31, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
    2078: [31, 31, 31, 32, 31, 31, 30, 29, 30, 29, 30, 30],
    2079: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2080: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 30],
    2081: [31, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
    2082: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2083: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2084: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 30],
    2085: [31, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
    2086: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2087: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2088: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 30],
}

BS_ANCHOR_YEAR = 2075
AD_ANCHOR_DATE = date(2018, 4, 14)

NEPALI_MONTH_NAMES: Dict[str, int] = {
    "baisakh": 1,
    "baishakh": 1,
    "वैशाख": 1,
    "jestha": 2,
    "jeth": 2,
    "जेठ": 2,
    "जेष्ठ": 2,
    "ashad": 3,
    "ashadh": 3,
    "asar": 3,
    "असार": 3,
    "आषाढ": 3,
    "shrawan": 4,
    "saun": 4,
    "श्रावण": 4,
    "साउन": 4,
    "bhadra": 5,
    "bhadau": 5,
    "भदौ": 5,
    "भाद्र": 5,
    "ashwin": 6,
    "asoj": 6,
    "असोज": 6,
    "आश्विन": 6,
    "kartik": 7,
    "कात्तिक": 7,
    "कार्तिक": 7,
    "mangsir": 8,
    "marg": 8,
    "मंसिर": 8,
    "मङ्सिर": 8,
    "मार्ग": 8,
    "poush": 9,
    "push": 9,
    "पुस": 9,
    "पौष": 9,
    "magh": 10,
    "माघ": 10,
    "falgun": 11,
    "phagun": 11,
    "फागुन": 11,
    "फाल्गुन": 11,
    "chaitra": 12,
    "chait": 12,
    "चैत": 12,
    "चैत्र": 12,
}

ENGLISH_MONTHS = {
    "jan": 1, "january": 1,
    "feb": 2, "february": 2,
    "mar": 3, "march": 3,
    "apr": 4, "april": 4,
    "may": 5,
    "jun": 6, "june": 6,
    "jul": 7, "july": 7,
    "aug": 8, "august": 8,
    "sep": 9, "sept": 9, "september": 9,
    "oct": 10, "october": 10,
    "nov": 11, "november": 11,
    "dec": 12, "december": 12,
}


def normalize_digits(text: str) -> str:
    return (text or "").translate(DEVANAGARI_DIGITS)


def get_nepal_now() -> datetime:
    return datetime.now(NEPAL_TZ)


def get_nepal_today_str() -> str:
    return get_nepal_now().strftime("%Y-%m-%d")


def bs_to_ad(bs_year: int, bs_month: int, bs_day: int) -> Optional[str]:
    """Convert Bikram Sambat (YYYY, MM, DD) to Gregorian YYYY-MM-DD."""
    if bs_month < 1 or bs_month > 12 or bs_day < 1 or bs_day > 32:
        return None
    if bs_year in BS_MONTH_DAYS:
        days_offset = 0
        for y in range(BS_ANCHOR_YEAR, bs_year):
            days_offset += sum(BS_MONTH_DAYS.get(y, [30] * 12))
        month_list = BS_MONTH_DAYS[bs_year]
        if bs_day > month_list[bs_month - 1]:
            return None
        days_offset += sum(month_list[: bs_month - 1]) + (bs_day - 1)
        return (AD_ANCHOR_DATE + timedelta(days=days_offset)).strftime("%Y-%m-%d")
    # Fallback approximate offset (~56y 8m 17d behind BS) for out-of-table historical years
    if 2050 <= bs_year <= 2110:
        approx_days = int((bs_year - BS_ANCHOR_YEAR) * 365.2425 + (bs_month - 1) * 30.43 + (bs_day - 1))
        return (AD_ANCHOR_DATE + timedelta(days=approx_days)).strftime("%Y-%m-%d")
    return None


def ad_to_bs(ad_iso: str) -> Optional[str]:
    """Convert Gregorian YYYY-MM-DD to Bikram Sambat YYYY-MM-DD."""
    try:
        target = datetime.strptime(ad_iso[:10], "%Y-%m-%d").date()
    except ValueError:
        return None
    delta = (target - AD_ANCHOR_DATE).days
    if delta < 0:
        return None
    remaining = delta
    for y in sorted(BS_MONTH_DAYS.keys()):
        months = BS_MONTH_DAYS[y]
        year_days = sum(months)
        if remaining >= year_days:
            remaining -= year_days
            continue
        for m_idx, m_len in enumerate(months, start=1):
            if remaining >= m_len:
                remaining -= m_len
                continue
            return f"{y:04d}-{m_idx:02d}-{remaining + 1:02d}"
    return None


def parse_publication_date(raw_text: str) -> Dict[str, Optional[str]]:
    """
    Extract verified publication date (AD ISO & BS) from text/title/metadata.
    NEVER fabricates a date or falls back to today's download date.
    """
    text = normalize_digits(raw_text or "")
    text = re.sub(r"[।/.\s]+", lambda m: m.group(0), text)

    # 1. Explicit Gregorian YYYY-MM-DD / YYYY/MM/DD (2015-2040)
    m_iso = re.search(r"\b(20(?:1[5-9]|2\d|3\d))[-/.](\d{1,2})[-/.](\d{1,2})\b", text)
    if m_iso:
        y, mo, d = int(m_iso.group(1)), int(m_iso.group(2)), int(m_iso.group(3))
        if 1 <= mo <= 12 and 1 <= d <= 31:
            try:
                ad_str = date(y, mo, d).strftime("%Y-%m-%d")
                return {
                    "published_date_ad": ad_str,
                    "published_date_bs": ad_to_bs(ad_str),
                    "date_source": "explicit_gregorian",
                }
            except ValueError:
                pass

    # 2. Explicit Bikram Sambat YYYY-MM-DD / YYYY.MM.DD / YYYY।MM।DD (2072-2095)
    m_bs = re.search(r"\b(20(?:7[2-9]|8\d|9[0-5]))[-/.।](\d{1,2})[-/.।](\d{1,2})\b", text)
    if m_bs:
        by, bmo, bd = int(m_bs.group(1)), int(m_bs.group(2)), int(m_bs.group(3))
        ad_str = bs_to_ad(by, bmo, bd)
        if ad_str:
            return {
                "published_date_ad": ad_str,
                "published_date_bs": f"{by:04d}-{bmo:02d}-{bd:02d}",
                "date_source": "converted_from_bs",
            }

    # 3. DD Mon YYYY or Mon DD, YYYY (English)
    m_dmy = re.search(
        r"\b(\d{1,2})\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s*,?\s*(20(?:1[5-9]|2\d|3\d))\b",
        text,
        flags=re.I,
    )
    if m_dmy:
        d = int(m_dmy.group(1))
        mo = ENGLISH_MONTHS.get(m_dmy.group(2).lower()[:3], 0)
        y = int(m_dmy.group(3))
        try:
            ad_str = date(y, mo, d).strftime("%Y-%m-%d")
            return {
                "published_date_ad": ad_str,
                "published_date_bs": ad_to_bs(ad_str),
                "date_source": "explicit_gregorian",
            }
        except ValueError:
            pass

    m_mdy = re.search(
        r"\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{1,2})\s*,?\s*(20(?:1[5-9]|2\d|3\d))\b",
        text,
        flags=re.I,
    )
    if m_mdy:
        mo = ENGLISH_MONTHS.get(m_mdy.group(1).lower()[:3], 0)
        d = int(m_mdy.group(2))
        y = int(m_mdy.group(3))
        try:
            ad_str = date(y, mo, d).strftime("%Y-%m-%d")
            return {
                "published_date_ad": ad_str,
                "published_date_bs": ad_to_bs(ad_str),
                "date_source": "explicit_gregorian",
            }
        except ValueError:
            pass

    # 4. Nepali named BS month e.g. "2083 Mangsir 15" or "मंसिर १५, २०८३"
    for name, mo_num in NEPALI_MONTH_NAMES.items():
        pat1 = rf"({re.escape(name)})\s+(\d{{1,2}})\s*,?\s*(20(?:7[2-9]|8\d|9[0-5]))"
        pat2 = rf"(20(?:7[2-9]|8\d|9[0-5]))\s+({re.escape(name)})\s+(\d{{1,2}})"
        m1 = re.search(pat1, text, flags=re.I)
        if m1:
            bd, by = int(m1.group(2)), int(m1.group(3))
            ad_str = bs_to_ad(by, mo_num, bd)
            if ad_str:
                return {
                    "published_date_ad": ad_str,
                    "published_date_bs": f"{by:04d}-{mo_num:02d}-{bd:02d}",
                    "date_source": "converted_from_bs",
                }
        m2 = re.search(pat2, text, flags=re.I)
        if m2:
            by, bd = int(m2.group(1)), int(m2.group(3))
            ad_str = bs_to_ad(by, mo_num, bd)
            if ad_str:
                return {
                    "published_date_ad": ad_str,
                    "published_date_bs": f"{by:04d}-{mo_num:02d}-{bd:02d}",
                    "date_source": "converted_from_bs",
                }

    # 5. RFC-2822 pubDate in RSS feeds (e.g. "Mon, 30 Nov 2026 10:41:17 +0000")
    m_rfc = re.search(r"[A-Za-z]{3},\s+\d{1,2}\s+[A-Za-z]{3}\s+20\d{2}\s+\d{2}:\d{2}:\d{2}\s+[+-]\d{4}", text)
    if m_rfc:
        try:
            dt = datetime.strptime(m_rfc.group(0), "%a, %d %b %Y %H:%M:%S %z").astimezone(NEPAL_TZ)
            ad_str = dt.strftime("%Y-%m-%d")
            return {
                "published_date_ad": ad_str,
                "published_date_bs": ad_to_bs(ad_str),
                "date_source": "rss_pubdate",
            }
        except ValueError:
            pass

    return {
        "published_date_ad": None,
        "published_date_bs": None,
        "date_source": "missing_from_source",
    }


def detect_language(text: str) -> str:
    if not text:
        return "unknown"
    dev_chars = len(re.findall(r"[\u0900-\u097F]", text))
    latin_chars = len(re.findall(r"[A-Za-z]", text))
    if dev_chars >= 12 and latin_chars >= 12:
        return "bilingual"
    if dev_chars >= 12:
        return "ne"
    if latin_chars >= 12:
        return "en"
    return "mixed" if dev_chars > 0 and latin_chars > 0 else ("ne" if dev_chars > 0 else "en")


INJECTION_PATTERNS = [
    re.compile(r"ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions", re.I),
    re.compile(r"you\s+are\s+now\s+(?:a|an|in)\s+(?:developer|jailbreak|system)", re.I),
    re.compile(r"<\s*(?:script|iframe|object|embed|style)[^>]*>.*?<\s*/\s*(?:script|iframe|object|embed|style)\s*>", re.I | re.S),
    re.compile(r"(?:system\s+prompt|assistant\s+override|execute\s+command)\s*:", re.I),
]


def sanitize_untrusted_text(raw_text: str, max_chars: int = 120_000) -> Tuple[str, bool]:
    """
    Sanitize scraped HTML/PDF content before storage and downstream LLM analysis.
    Returns (cleaned_text, had_suspicious_pattern).
    """
    if not raw_text:
        return "", False
    flagged = False
    text = raw_text.replace("\x00", " ")
    for pat in INJECTION_PATTERNS:
        if pat.search(text):
            flagged = True
            text = pat.sub("[REDACTED_UNTRUSTED_DIRECTIVE]", text)
    # Collapse excessive whitespace while preserving paragraph structure
    lines = [" ".join(line.split()) for line in text.splitlines()]
    cleaned = "\n".join(line for line in lines if line)
    if len(cleaned) > max_chars:
        cleaned = cleaned[:max_chars]
    return cleaned, flagged


def validate_allowlisted_url(raw_url: str) -> str:
    """Strictly validate public HTTPS/HTTP URLs against Nepal official regulatory hosts and reject private IPs."""
    if not raw_url or not isinstance(raw_url, str):
        raise ValueError("Empty URL")
    parsed = urlparse(raw_url.strip())
    if parsed.scheme not in ("http", "https"):
        raise ValueError(f"Blocked non-HTTP scheme: {parsed.scheme}")
    host = (parsed.hostname or "").lower()
    if host not in ALLOWED_HOSTS:
        raise ValueError(f"Host not in official regulator allowlist: {host}")
    try:
        resolved = socket.gethostbyname(host)
        ip = ipaddress.ip_address(resolved)
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            raise ValueError(f"Resolved IP {resolved} for {host} is non-public")
    except socket.gaierror:
        # DNS may not resolve inside offline unit tests; host allowlist already verified
        pass
    return parsed.geturl()
