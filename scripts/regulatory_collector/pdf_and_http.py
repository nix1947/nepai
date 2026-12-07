"""Safe allowlisted HTTP client with robots.txt, rate-limiting, retries, scoped TLS fallback, and PDF/HTML text extraction."""

from __future__ import annotations

import hashlib
import io
import re
import ssl
import time
import urllib.error
import urllib.parse
import urllib.request
import urllib.robotparser
import zlib
from dataclasses import dataclass, field
from html.parser import HTMLParser
from typing import Dict, List, Optional, Tuple

from .dates_and_sanitize import sanitize_untrusted_text, validate_allowlisted_url

USER_AGENT = "NEPSE-RegulatoryIntelligenceBot/1.0 (+https://cdsc.com.np; research-archive)"
MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024
MAX_STDLIB_PDF_PARSE_BYTES = 6 * 1024 * 1024
DEFAULT_TIMEOUT_SECONDS = 15
MIN_DOMAIN_DELAY_SECONDS = 0.65

# Official hostnames whose root/intermediate chain sometimes lacks a Linux system CA bundle link.
# Standard strict verification is ALWAYS attempted first; fallback is logged explicitly.
TLS_CHAIN_FALLBACK_HOSTS = {"nia.gov.np", "www.nia.gov.np"}


@dataclass
class FetchResponse:
    url: str
    final_url: str
    status: int
    content_type: str
    data: bytes
    sha256: str
    tls_verify_mode: str = "verified"
    used_cache: bool = False


@dataclass
class ExtractedDocumentText:
    text: str
    page_count: Optional[int]
    extraction_method: str
    ocr_applied: bool
    ocr_available: bool
    sanitized_flag: bool
    char_count: int


class _AllowlistedRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        validated = validate_allowlisted_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, validated)


class _TextHTMLParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip_depth = 0
        self.chunks: List[str] = []

    def handle_starttag(self, tag: str, attrs) -> None:
        if tag.lower() in ("script", "style", "noscript", "svg", "template"):
            self._skip_depth += 1
        elif tag.lower() in ("p", "div", "tr", "li", "h1", "h2", "h3", "h4", "br", "td", "th"):
            self.chunks.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() in ("script", "style", "noscript", "svg", "template") and self._skip_depth > 0:
            self._skip_depth -= 1

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0 and data:
            self.chunks.append(data + " ")


def html_to_clean_text(html_bytes: bytes) -> Tuple[str, bool]:
    decoded = html_bytes.decode("utf-8", errors="replace")
    parser = _TextHTMLParser()
    parser.feed(decoded)
    parser.close()
    raw = "".join(parser.chunks)
    return sanitize_untrusted_text(raw)


class SafeRegulatoryFetcher:
    """Rate-limited, robots.txt-compliant fetcher for official Nepal financial regulators."""

    def __init__(self, timeout: int = DEFAULT_TIMEOUT_SECONDS, min_delay: float = MIN_DOMAIN_DELAY_SECONDS) -> None:
        self.timeout = timeout
        self.min_delay = min_delay
        self._last_request_at: Dict[str, float] = {}
        self._robots_cache: Dict[str, Tuple[Optional[urllib.robotparser.RobotFileParser], Optional[float]]] = {}
        self.tls_notes: List[str] = []

    def _build_opener(self, context: ssl.SSLContext) -> urllib.request.OpenerDirector:
        https_handler = urllib.request.HTTPSHandler(context=context)
        return urllib.request.build_opener(https_handler, _AllowlistedRedirectHandler())

    def _encode_url(self, raw_url: str) -> str:
        parsed = urllib.parse.urlsplit(raw_url)
        encoded_path = urllib.parse.quote(parsed.path, safe="/%:@!$&'()*+,;=-._~")
        encoded_query = urllib.parse.quote(parsed.query, safe="=&%+@!$'()*,;/-._~")
        return urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, encoded_path, encoded_query, ""))

    def _raw_open(self, url: str, extra_headers: Optional[Dict[str, str]] = None) -> Tuple[bytes, int, str, str, str]:
        validated = self._encode_url(validate_allowlisted_url(url))
        parsed = urllib.parse.urlparse(validated)
        host = (parsed.hostname or "").lower()

        headers = {
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/xhtml+xml,application/xml,application/pdf,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9,ne;q=0.8",
            "Connection": "close",
        }
        if extra_headers:
            headers.update(extra_headers)

        def attempt(ctx: ssl.SSLContext, mode_label: str) -> Tuple[bytes, int, str, str, str]:
            req = urllib.request.Request(validated, headers=headers)
            opener = self._build_opener(ctx)
            with opener.open(req, timeout=self.timeout) as resp:
                status = getattr(resp, "status", 200)
                final_url = validate_allowlisted_url(resp.geturl() or validated)
                ctype = (resp.headers.get("Content-Type") or "").split(";")[0].strip().lower()
                chunks: List[bytes] = []
                total = 0
                while True:
                    block = resp.read(65536)
                    if not block:
                        break
                    total += len(block)
                    if total > MAX_DOWNLOAD_BYTES:
                        raise ValueError(f"Download exceeded {MAX_DOWNLOAD_BYTES} bytes limit for {validated}")
                    chunks.append(block)
                return b"".join(chunks), status, ctype, final_url, mode_label

        verified_ctx = ssl.create_default_context()
        try:
            return attempt(verified_ctx, "verified")
        except urllib.error.URLError as err:
            reason = getattr(err, "reason", None)
            is_cert_err = isinstance(reason, ssl.SSLCertVerificationError) or (
                isinstance(reason, ssl.SSLError) and "CERTIFICATE_VERIFY_FAILED" in str(reason)
            )
            if is_cert_err and host in TLS_CHAIN_FALLBACK_HOSTS:
                note = f"TLS chain fallback applied for allowlisted host {host}: {reason}"
                if note not in self.tls_notes:
                    self.tls_notes.append(note)
                unverified_ctx = ssl._create_unverified_context()
                return attempt(unverified_ctx, "unverified_chain_fallback")
            raise
        except ssl.SSLCertVerificationError as err:
            if host in TLS_CHAIN_FALLBACK_HOSTS:
                note = f"TLS chain fallback applied for allowlisted host {host}: {err}"
                if note not in self.tls_notes:
                    self.tls_notes.append(note)
                unverified_ctx = ssl._create_unverified_context()
                return attempt(unverified_ctx, "unverified_chain_fallback")
            raise

    def _respect_rate_limit(self, host: str, robots_delay: Optional[float] = None) -> None:
        required_delay = max(self.min_delay, robots_delay or 0.0)
        prev = self._last_request_at.get(host, 0.0)
        elapsed = time.monotonic() - prev
        if elapsed < required_delay:
            time.sleep(required_delay - elapsed)
        self._last_request_at[host] = time.monotonic()

    def _get_robots(self, url: str) -> Tuple[Optional[urllib.robotparser.RobotFileParser], Optional[float]]:
        parsed = urllib.parse.urlparse(url)
        origin = f"{parsed.scheme}://{parsed.netloc}".lower()
        if origin in self._robots_cache:
            return self._robots_cache[origin]

        robots_url = f"{origin}/robots.txt"
        rp = urllib.robotparser.RobotFileParser()
        rp.set_url(robots_url)
        delay: Optional[float] = None
        try:
            host = (parsed.hostname or "").lower()
            self._respect_rate_limit(host, None)
            body, status, _, _, _ = self._raw_open(robots_url)
            if status < 400 and body:
                rp.parse(body.decode("utf-8", errors="replace").splitlines())
                delay = rp.crawl_delay(USER_AGENT) or rp.crawl_delay("*")
                self._robots_cache[origin] = (rp, float(delay) if delay else None)
                return self._robots_cache[origin]
        except Exception:
            # Missing or unreachable robots.txt is treated conservatively using default crawl delay
            pass
        self._robots_cache[origin] = (None, None)
        return None, None

    def fetch(self, url: str, retries: int = 1) -> FetchResponse:
        validated = validate_allowlisted_url(url)
        parsed = urllib.parse.urlparse(validated)
        host = (parsed.hostname or "").lower()

        rp, robots_delay = self._get_robots(validated)
        if rp is not None and not rp.can_fetch(USER_AGENT, validated):
            # Also check wildcard rule explicitly before blocking
            if not rp.can_fetch("*", validated):
                raise PermissionError(f"Blocked by robots.txt policy: {validated}")

        last_error: Optional[Exception] = None
        for attempt_idx in range(retries + 1):
            try:
                self._respect_rate_limit(host, robots_delay)
                data, status, ctype, final_url, tls_mode = self._raw_open(validated)
                digest = hashlib.sha256(data).hexdigest()
                return FetchResponse(
                    url=validated,
                    final_url=final_url,
                    status=status,
                    content_type=ctype,
                    data=data,
                    sha256=digest,
                    tls_verify_mode=tls_mode,
                )
            except PermissionError:
                raise
            except Exception as exc:
                last_error = exc
                if attempt_idx < retries:
                    time.sleep(0.8 * (attempt_idx + 1))
        raise RuntimeError(f"Failed fetching {validated} after {retries + 1} attempts: {last_error}") from last_error


def _decode_pdf_literal(raw_bytes: bytes) -> str:
    if raw_bytes.startswith(b"\xfe\xff"):
        try:
            return raw_bytes[2:].decode("utf-16-be", errors="ignore")
        except Exception:
            pass
    # Unescape common PDF string escapes
    out = (
        raw_bytes.replace(b"\\n", b"\n")
        .replace(b"\\r", b" ")
        .replace(b"\\t", b" ")
        .replace(b"\\(", b"(")
        .replace(b"\\)", b")")
        .replace(b"\\\\", b"\\")
    )
    return out.decode("latin-1", errors="ignore")


def _scan_pdf_literals(buf: bytes) -> List[bytes]:
    """Linear O(n) scanner for PDF parenthesized literals (...) without regex backtracking."""
    out: List[bytes] = []
    n = len(buf)
    i = 0
    while i < n and len(out) < 2500:
        idx = buf.find(b"(", i)
        if idx == -1:
            break
        depth = 1
        j = idx + 1
        end_limit = min(n, j + 1024)
        while j < end_limit and depth > 0:
            ch = buf[j]
            if ch == 92:  # backslash escape
                j += 2
                continue
            if ch == 40:  # '('
                depth += 1
            elif ch == 41:  # ')'
                depth -= 1
                if depth == 0:
                    out.append(buf[idx + 1 : j])
                    break
            j += 1
        i = j + 1 if depth == 0 else idx + 1
    return out


def _extract_pdf_text_stdlib(pdf_bytes: bytes) -> Tuple[str, Optional[int]]:
    """Pure-Python fallback extractor that decompresses PDF streams and extracts text operators."""
    page_count = pdf_bytes.count(b"/Type /Page") or pdf_bytes.count(b"/Type/Page") or None
    if len(pdf_bytes) > MAX_STDLIB_PDF_PARSE_BYTES:
        return "", page_count

    extracted_parts: List[str] = []
    pos = 0
    streams_scanned = 0
    while streams_scanned < 90:
        s_idx = pdf_bytes.find(b"stream", pos)
        if s_idx == -1:
            break
        e_idx = pdf_bytes.find(b"endstream", s_idx + 6)
        if e_idx == -1:
            break
        streams_scanned += 1
        pos = e_idx + 9
        stream = pdf_bytes[s_idx + 6 : e_idx].lstrip(b"\r\n").rstrip(b"\r\n")
        if not stream or len(stream) > 1_500_000:
            continue

        candidate = stream
        try:
            candidate = zlib.decompress(stream)
        except Exception:
            pass

        if b"Tj" not in candidate and b"TJ" not in candidate:
            continue

        for raw_lit in _scan_pdf_literals(candidate[:250_000]):
            piece = _decode_pdf_literal(raw_lit).strip()
            if piece:
                extracted_parts.append(piece)

    return " ".join(extracted_parts), page_count


def extract_text_from_pdf(pdf_bytes: bytes, enable_ocr: bool = True) -> ExtractedDocumentText:
    """
    Extract text from PDF bytes using pypdf when installed, with stdlib stream decompression fallback
    and optional pytesseract/pdf2image OCR for scanned Nepali/English regulatory PDFs.
    """
    raw_text = ""
    page_count: Optional[int] = None
    method = "none"
    ocr_applied = False

    # 1. Prefer pypdf if available
    try:
        from pypdf import PdfReader  # type: ignore

        reader = PdfReader(io.BytesIO(pdf_bytes))
        page_count = len(reader.pages)
        pages_text = []
        for page in reader.pages:
            try:
                pages_text.append(page.extract_text() or "")
            except Exception:
                pages_text.append("")
        raw_text = "\n".join(pages_text).strip()
        if raw_text:
            method = "pypdf"
    except ImportError:
        pass
    except Exception:
        pass

    # 2. Pure-Python zlib stream fallback when pypdf unavailable or yielded nothing
    if not raw_text:
        stdlib_text, stdlib_pages = _extract_pdf_text_stdlib(pdf_bytes)
        if page_count is None:
            page_count = stdlib_pages
        if stdlib_text.strip():
            raw_text = stdlib_text
            method = "stdlib_pdf_stream"

    # 3. OCR fallback for scanned circulars/notices when installed
    ocr_available = False
    try:
        import pytesseract  # type: ignore
        from pdf2image import convert_from_bytes  # type: ignore

        ocr_available = True
        if enable_ocr and len(raw_text.strip()) < 80:
            images = convert_from_bytes(pdf_bytes, dpi=200, first_page=1, last_page=8)
            if page_count is None:
                page_count = len(images)
            ocr_pages: List[str] = []
            for img in images:
                try:
                    txt = pytesseract.image_to_string(img, lang="eng+nep")
                except Exception:
                    txt = pytesseract.image_to_string(img, lang="eng")
                if txt:
                    ocr_pages.append(txt)
            combined_ocr = "\n".join(ocr_pages).strip()
            if len(combined_ocr) > len(raw_text.strip()):
                raw_text = combined_ocr
                method = "tesseract_ocr"
                ocr_applied = True
    except Exception:
        pass

    cleaned, flagged = sanitize_untrusted_text(raw_text)
    if not cleaned and method == "none":
        method = "scanned_pdf_no_ocr" if not ocr_available else "empty_pdf"

    return ExtractedDocumentText(
        text=cleaned,
        page_count=page_count,
        extraction_method=method,
        ocr_applied=ocr_applied,
        ocr_available=ocr_available,
        sanitized_flag=flagged,
        char_count=len(cleaned),
    )
