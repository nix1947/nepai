"""Source-specific regulatory adapters for CDSC, NRB, NIA, and SEBON."""

from __future__ import annotations

import re
import urllib.parse
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from html.parser import HTMLParser
from typing import Dict, List, Optional, Tuple

from .dates_and_sanitize import (
    ALLOWED_HOSTS,
    parse_publication_date,
    sanitize_untrusted_text,
)
from .pdf_and_http import SafeRegulatoryFetcher, html_to_clean_text

DOC_EXT_RE = re.compile(r"\.(pdf|docx?|xlsx?|csv|zip)(?:[?#].*)?$", re.I)


@dataclass
class RawRegulatoryDiscovery:
    source_id: str  # cdsc | nrb | nia | sebon
    agency_name: str
    sub_category: str
    title: str
    detail_url: str
    document_urls: List[str] = field(default_factory=list)
    published_date_ad: Optional[str] = None
    published_date_bs: Optional[str] = None
    date_source: str = "missing_from_source"
    raw_snippet: str = ""
    discovery_page_url: str = ""
    tls_verify_mode: str = "verified"


class _RowAndLinkHTMLParser(HTMLParser):
    """Extracts <tr> rows (cell texts + anchors) and standalone list/card links cleanly with stdlib."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.rows: List[Tuple[List[str], List[Tuple[str, str]]]] = []
        self.all_links: List[Tuple[str, str]] = []
        self._in_tr = False
        self._in_td = False
        self._in_a = False
        self._skip_depth = 0
        self._curr_cells: List[str] = []
        self._curr_cell_buf: List[str] = []
        self._curr_row_links: List[Tuple[str, str]] = []
        self._curr_href = ""
        self._curr_link_buf: List[str] = []

    def handle_starttag(self, tag: str, attrs) -> None:
        t = tag.lower()
        attr_map = dict(attrs)
        if t in ("script", "style", "noscript", "svg"):
            self._skip_depth += 1
            return
        if self._skip_depth > 0:
            return
        if t == "tr":
            self._in_tr = True
            self._curr_cells = []
            self._curr_row_links = []
        elif t in ("td", "th") and self._in_tr:
            self._in_td = True
            self._curr_cell_buf = []
        elif t == "a":
            href = (attr_map.get("href") or "").strip()
            self._in_a = True
            self._curr_href = href
            self._curr_link_buf = []

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in ("script", "style", "noscript", "svg") and self._skip_depth > 0:
            self._skip_depth -= 1
            return
        if self._skip_depth > 0:
            return
        if t == "a" and self._in_a:
            link_text = " ".join("".join(self._curr_link_buf).split())
            if self._curr_href:
                self.all_links.append((self._curr_href, link_text))
                if self._in_tr:
                    self._curr_row_links.append((self._curr_href, link_text))
            self._in_a = False
            self._curr_href = ""
            self._curr_link_buf = []
        elif t in ("td", "th") and self._in_td:
            cell_txt = " ".join("".join(self._curr_cell_buf).split())
            self._curr_cells.append(cell_txt)
            self._in_td = False
            self._curr_cell_buf = []
        elif t == "tr" and self._in_tr:
            if self._curr_cells or self._curr_row_links:
                self.rows.append((self._curr_cells, self._curr_row_links))
            self._in_tr = False

    def handle_data(self, data: str) -> None:
        if self._skip_depth > 0 or not data:
            return
        if self._in_td:
            self._curr_cell_buf.append(data + " ")
        if self._in_a:
            self._curr_link_buf.append(data + " ")


def _is_valid_official_link(abs_url: str) -> bool:
    try:
        parsed = urllib.parse.urlparse(abs_url)
        host = (parsed.hostname or "").lower()
        return parsed.scheme in ("http", "https") and host in ALLOWED_HOSTS
    except Exception:
        return False


def _normalize_url(base_url: str, href: str, force_https_hosts: Optional[set] = None) -> Optional[str]:
    if not href or href.startswith(("#", "javascript:", "mailto:", "tel:")):
        return None
    joined = urllib.parse.urljoin(base_url, href.strip())
    parsed = urllib.parse.urlparse(joined)
    host = (parsed.hostname or "").lower()
    if force_https_hosts and host in force_https_hosts and parsed.scheme == "http":
        joined = urllib.parse.urlunparse(parsed._replace(scheme="https"))
    if not _is_valid_official_link(joined):
        return None
    return joined


def _pick_best_title(cells: List[str], links: List[Tuple[str, str]]) -> str:
    # Prefer the longest meaningful cell or anchor label (skip generic "Download", "View", serial numbers)
    candidates: List[str] = []
    for _, lbl in links:
        clean = " ".join((lbl or "").split())
        if clean and clean.lower() not in ("view", "download", "click here", "pdf", "link", "details", "read more"):
            candidates.append(clean)
    for cell in cells:
        clean = " ".join((cell or "").split())
        if not clean or clean.isdigit() or len(clean) < 4:
            continue
        if clean.lower() in ("view", "download", "action", "sn", "s.n.", "date", "published date"):
            continue
        # Skip pure date strings as primary title
        if re.fullmatch(r"[\d०-९./-]{6,12}", clean):
            continue
        candidates.append(clean)
    if not candidates:
        return ""
    return max(candidates, key=len)[:360]


class BaseRegulatorAdapter:
    source_id: str = ""
    agency_name: str = ""

    def discover(self, fetcher: SafeRegulatoryFetcher, max_items_per_section: int = 12) -> Tuple[List[RawRegulatoryDiscovery], List[str]]:
        raise NotImplementedError


class CdscAdapter(BaseRegulatorAdapter):
    source_id = "cdsc"
    agency_name = "CDS and Clearing Limited (CDSC)"

    SECTIONS = [
        ("News & Notices", "https://cdsc.com.np/Home/news"),
        ("Circulars", "https://cdsc.com.np/circulars"),
        ("Lock-in & Corporate Actions", "https://cdsc.com.np/lockin"),
        ("Dematerialisation", "https://cdsc.com.np/dematerialisation"),
        ("By-laws & Procedures", "https://cdsc.com.np/bylaws"),
        ("Press Releases", "https://cdsc.com.np/pressrelease"),
        ("Documentation", "https://cdsc.com.np/documentation"),
    ]

    def discover(self, fetcher: SafeRegulatoryFetcher, max_items_per_section: int = 12) -> Tuple[List[RawRegulatoryDiscovery], List[str]]:
        items: List[RawRegulatoryDiscovery] = []
        errors: List[str] = []
        seen_keys = set()

        for sub_cat, page_url in self.SECTIONS:
            try:
                resp = fetcher.fetch(page_url)
                parser = _RowAndLinkHTMLParser()
                parser.feed(resp.data.decode("utf-8", errors="replace"))
                parser.close()

                found_in_section = 0
                for cells, row_links in parser.rows:
                    if found_in_section >= max_items_per_section:
                        break
                    resolved_links: List[Tuple[str, str]] = []
                    for href, lbl in row_links:
                        abs_u = _normalize_url(page_url, href)
                        if abs_u:
                            resolved_links.append((abs_u, lbl))
                    if not resolved_links:
                        continue

                    doc_urls = [u for u, _ in resolved_links if DOC_EXT_RE.search(u) or "news_notice_files" in u or "download" in u.lower()]
                    detail_url = doc_urls[0] if doc_urls else resolved_links[0][0]
                    title = _pick_best_title(cells, resolved_links)
                    if not title or len(title) < 5:
                        continue

                    row_blob = " | ".join(cells) + " " + title
                    date_meta = parse_publication_date(row_blob)
                    dedup_key = (title.lower(), detail_url)
                    if dedup_key in seen_keys:
                        continue
                    seen_keys.add(dedup_key)

                    snippet, _ = sanitize_untrusted_text(" | ".join(c for c in cells if c), max_chars=900)
                    items.append(
                        RawRegulatoryDiscovery(
                            source_id=self.source_id,
                            agency_name=self.agency_name,
                            sub_category=sub_cat,
                            title=title,
                            detail_url=detail_url,
                            document_urls=list(dict.fromkeys(doc_urls or [detail_url])),
                            published_date_ad=date_meta["published_date_ad"],
                            published_date_bs=date_meta["published_date_bs"],
                            date_source=date_meta["date_source"] or "missing_from_source",
                            raw_snippet=snippet,
                            discovery_page_url=page_url,
                            tls_verify_mode=resp.tls_verify_mode,
                        )
                    )
                    found_in_section += 1

                # Fallback for non-table file/link listings (documentation/bylaws)
                if found_in_section == 0:
                    for href, lbl in parser.all_links:
                        if found_in_section >= max_items_per_section:
                            break
                        abs_u = _normalize_url(page_url, href)
                        if not abs_u or not (DOC_EXT_RE.search(abs_u) or "news_notice_files" in abs_u):
                            continue
                        title = " ".join((lbl or "").split()) or abs_u.rsplit("/", 1)[-1]
                        if len(title) < 5 or (title.lower(), abs_u) in seen_keys:
                            continue
                        seen_keys.add((title.lower(), abs_u))
                        date_meta = parse_publication_date(title + " " + abs_u)
                        items.append(
                            RawRegulatoryDiscovery(
                                source_id=self.source_id,
                                agency_name=self.agency_name,
                                sub_category=sub_cat,
                                title=title[:360],
                                detail_url=abs_u,
                                document_urls=[abs_u],
                                published_date_ad=date_meta["published_date_ad"],
                                published_date_bs=date_meta["published_date_bs"],
                                date_source=date_meta["date_source"] or "missing_from_source",
                                raw_snippet=title,
                                discovery_page_url=page_url,
                                tls_verify_mode=resp.tls_verify_mode,
                            )
                        )
                        found_in_section += 1
            except Exception as exc:
                errors.append(f"CDSC [{sub_cat}] {page_url}: {exc}")

        return items, errors


class NrbAdapter(BaseRegulatorAdapter):
    source_id = "nrb"
    agency_name = "Nepal Rastra Bank (NRB)"

    RSS_FEEDS = [
        ("Banking Directives & Circulars", "https://www.nrb.org.np/category/circulars/feed/?department=bfr"),
        ("Public Notices", "https://www.nrb.org.np/category/notices/feed/"),
        ("Monetary Policy", "https://www.nrb.org.np/category/monetary-policy/feed/"),
        ("Financial Stability Reports", "https://www.nrb.org.np/category/financial-stability-report/feed/"),
        ("BFR Miscellaneous Notices", "https://www.nrb.org.np/category/miscellaneous-notices/feed/?department=bfr"),
        ("FXM Circulars", "https://www.nrb.org.np/category/fxm/feed/"),
        ("Payment Systems Circulars", "https://www.nrb.org.np/category/circulars/feed/?department=psd"),
        ("Rules & By-laws", "https://www.nrb.org.np/category/rules-by-laws/feed/"),
    ]

    HTML_FALLBACKS = [
        ("Banking Directives & Circulars", "https://www.nrb.org.np/category/circulars/?department=bfr"),
        ("Public Notices", "https://www.nrb.org.np/category/notices/"),
    ]

    @staticmethod
    def _extract_links_from_html_fragment(fragment_html: str, base_url: str) -> List[str]:
        parser = _RowAndLinkHTMLParser()
        parser.feed(fragment_html or "")
        parser.close()
        out: List[str] = []
        for href, _ in parser.all_links:
            abs_u = _normalize_url(base_url, href)
            if abs_u and DOC_EXT_RE.search(abs_u):
                out.append(abs_u)
        return list(dict.fromkeys(out))

    def discover(self, fetcher: SafeRegulatoryFetcher, max_items_per_section: int = 10) -> Tuple[List[RawRegulatoryDiscovery], List[str]]:
        items: List[RawRegulatoryDiscovery] = []
        errors: List[str] = []
        seen_urls = set()

        for sub_cat, feed_url in self.RSS_FEEDS:
            try:
                resp = fetcher.fetch(feed_url)
                xml_text = resp.data.decode("utf-8", errors="replace")
                root = ET.fromstring(xml_text)
                channel_items = root.findall(".//item")
                count = 0
                for item_el in channel_items:
                    if count >= max_items_per_section:
                        break
                    title = " ".join((item_el.findtext("title") or "").split())
                    link = (item_el.findtext("link") or "").strip()
                    pub_date_raw = (item_el.findtext("pubDate") or "").strip()
                    desc_html = item_el.findtext("description") or ""
                    content_html = ""
                    for child in item_el:
                        if child.tag.endswith("encoded") and child.text:
                            content_html = child.text
                            break
                    if not title or not link:
                        continue
                    norm_link = _normalize_url(feed_url, link)
                    if not norm_link or norm_link in seen_urls:
                        continue
                    seen_urls.add(norm_link)

                    # Try title/body date first; fall back to RSS pubDate
                    desc_text, _ = html_to_clean_text((desc_html + "\n" + content_html).encode("utf-8"))
                    date_meta = parse_publication_date(f"{title} {desc_text[:300]} {pub_date_raw}")
                    doc_urls = self._extract_links_from_html_fragment(desc_html + "\n" + content_html, norm_link)

                    snippet, _ = sanitize_untrusted_text(desc_text, max_chars=1200)
                    items.append(
                        RawRegulatoryDiscovery(
                            source_id=self.source_id,
                            agency_name=self.agency_name,
                            sub_category=sub_cat,
                            title=title[:360],
                            detail_url=norm_link,
                            document_urls=doc_urls,
                            published_date_ad=date_meta["published_date_ad"],
                            published_date_bs=date_meta["published_date_bs"],
                            date_source=date_meta["date_source"] or "missing_from_source",
                            raw_snippet=snippet,
                            discovery_page_url=feed_url,
                            tls_verify_mode=resp.tls_verify_mode,
                        )
                    )
                    count += 1
            except Exception as exc:
                errors.append(f"NRB [{sub_cat}] {feed_url}: {exc}")

        if not items:
            for sub_cat, page_url in self.HTML_FALLBACKS:
                try:
                    resp = fetcher.fetch(page_url)
                    parser = _RowAndLinkHTMLParser()
                    parser.feed(resp.data.decode("utf-8", errors="replace"))
                    parser.close()
                    for href, lbl in parser.all_links:
                        abs_u = _normalize_url(page_url, href)
                        title = " ".join((lbl or "").split())
                        if not abs_u or not title or len(title) < 12:
                            continue
                        if "/category/" in abs_u or abs_u in seen_urls:
                            continue
                        seen_urls.add(abs_u)
                        date_meta = parse_publication_date(title + " " + abs_u)
                        items.append(
                            RawRegulatoryDiscovery(
                                source_id=self.source_id,
                                agency_name=self.agency_name,
                                sub_category=sub_cat,
                                title=title[:360],
                                detail_url=abs_u,
                                document_urls=[abs_u] if DOC_EXT_RE.search(abs_u) else [],
                                published_date_ad=date_meta["published_date_ad"],
                                published_date_bs=date_meta["published_date_bs"],
                                date_source=date_meta["date_source"] or "missing_from_source",
                                raw_snippet=title,
                                discovery_page_url=page_url,
                                tls_verify_mode=resp.tls_verify_mode,
                            )
                        )
                        if len(items) >= max_items_per_section:
                            break
                except Exception as exc:
                    errors.append(f"NRB HTML Fallback [{sub_cat}] {page_url}: {exc}")

        return items, errors


class NiaAdapter(BaseRegulatorAdapter):
    source_id = "nia"
    agency_name = "Nepal Insurance Authority (NIA)"

    PATHS = [
        ("Insurance Directives", "/law/directive"),
        ("Insurance Circulars", "/law/circular"),
        ("Insurance Policies", "/law/policy"),
        ("Press Releases", "/event/press-release"),
        ("Press Release Notices", "/event/press/release"),
        ("Insurer Transactions & Statistics", "/business-transaction-insurers"),
    ]

    DOMAINS = ["https://nia.gov.np", "https://www.nia.gov.np"]

    def discover(self, fetcher: SafeRegulatoryFetcher, max_items_per_section: int = 12) -> Tuple[List[RawRegulatoryDiscovery], List[str]]:
        items: List[RawRegulatoryDiscovery] = []
        errors: List[str] = []
        seen_keys = set()

        for sub_cat, path in self.PATHS:
            fetched_resp = None
            fetched_url = ""
            last_err = None
            for base_domain in self.DOMAINS:
                candidate = f"{base_domain}{path}"
                try:
                    fetched_resp = fetcher.fetch(candidate)
                    fetched_url = candidate
                    break
                except Exception as exc:
                    last_err = exc
            if fetched_resp is None:
                errors.append(f"NIA [{sub_cat}] {path}: {last_err}")
                continue

            parser = _RowAndLinkHTMLParser()
            parser.feed(fetched_resp.data.decode("utf-8", errors="replace"))
            parser.close()

            count = 0
            for cells, row_links in parser.rows:
                if count >= max_items_per_section:
                    break
                resolved_links: List[Tuple[str, str]] = []
                for href, lbl in row_links:
                    abs_u = _normalize_url(fetched_url, href, force_https_hosts={"nia.gov.np", "www.nia.gov.np"})
                    if abs_u:
                        resolved_links.append((abs_u, lbl))
                if not resolved_links:
                    continue

                doc_urls = [u for u, _ in resolved_links if DOC_EXT_RE.search(u) or "/uploads/" in u]
                detail_url = doc_urls[0] if doc_urls else resolved_links[0][0]
                title = _pick_best_title(cells, resolved_links)
                if not title or len(title) < 5:
                    continue

                dedup_key = (title.lower(), detail_url)
                if dedup_key in seen_keys:
                    continue
                seen_keys.add(dedup_key)

                date_meta = parse_publication_date(" | ".join(cells) + " " + title)
                snippet, _ = sanitize_untrusted_text(" | ".join(c for c in cells if c), max_chars=900)
                items.append(
                    RawRegulatoryDiscovery(
                        source_id=self.source_id,
                        agency_name=self.agency_name,
                        sub_category=sub_cat,
                        title=title,
                        detail_url=detail_url,
                        document_urls=list(dict.fromkeys(doc_urls or [detail_url])),
                        published_date_ad=date_meta["published_date_ad"],
                        published_date_bs=date_meta["published_date_bs"],
                        date_source=date_meta["date_source"] or "missing_from_source",
                        raw_snippet=snippet,
                        discovery_page_url=fetched_url,
                        tls_verify_mode=fetched_resp.tls_verify_mode,
                    )
                )
                count += 1

        return items, errors


class SebonAdapter(BaseRegulatorAdapter):
    source_id = "sebon"
    agency_name = "Securities Board of Nepal (SEBON)"

    SECTIONS = [
        ("SEBON Notices", "https://www.sebon.gov.np/notices"),
        ("SEBON Circulars", "https://www.sebon.gov.np/circulars"),
        ("Press Releases", "https://www.sebon.gov.np/press-releases"),
        ("Securities By-laws & Directives", "https://www.sebon.gov.np/bylaws"),
        ("Policy & Consultation Papers", "https://www.sebon.gov.np/report-consultation-paper"),
        ("Enforcement Actions", "https://www.sebon.gov.np/enforcement-actions"),
        ("Annual Reports", "https://www.sebon.gov.np/annual-report"),
        ("Market News", "https://www.sebon.gov.np/news"),
    ]

    def discover(self, fetcher: SafeRegulatoryFetcher, max_items_per_section: int = 12) -> Tuple[List[RawRegulatoryDiscovery], List[str]]:
        items: List[RawRegulatoryDiscovery] = []
        errors: List[str] = []
        seen_keys = set()

        for sub_cat, page_url in self.SECTIONS:
            try:
                resp = fetcher.fetch(page_url)
                parser = _RowAndLinkHTMLParser()
                parser.feed(resp.data.decode("utf-8", errors="replace"))
                parser.close()

                count = 0
                for cells, row_links in parser.rows:
                    if count >= max_items_per_section:
                        break
                    resolved_links: List[Tuple[str, str]] = []
                    for href, lbl in row_links:
                        abs_u = _normalize_url(page_url, href, force_https_hosts={"sebon.gov.np", "www.sebon.gov.np"})
                        if abs_u:
                            resolved_links.append((abs_u, lbl))
                    if not resolved_links:
                        continue

                    doc_urls = [u for u, _ in resolved_links if DOC_EXT_RE.search(u) or "/uploads/" in u]
                    detail_url = doc_urls[0] if doc_urls else resolved_links[0][0]
                    title = _pick_best_title(cells, resolved_links)
                    if not title or len(title) < 5:
                        continue

                    dedup_key = (title.lower(), detail_url)
                    if dedup_key in seen_keys:
                        continue
                    seen_keys.add(dedup_key)

                    date_meta = parse_publication_date(" | ".join(cells) + " " + title)
                    snippet, _ = sanitize_untrusted_text(" | ".join(c for c in cells if c), max_chars=900)
                    items.append(
                        RawRegulatoryDiscovery(
                            source_id=self.source_id,
                            agency_name=self.agency_name,
                            sub_category=sub_cat,
                            title=title,
                            detail_url=detail_url,
                            document_urls=list(dict.fromkeys(doc_urls or [detail_url])),
                            published_date_ad=date_meta["published_date_ad"],
                            published_date_bs=date_meta["published_date_bs"],
                            date_source=date_meta["date_source"] or "missing_from_source",
                            raw_snippet=snippet,
                            discovery_page_url=page_url,
                            tls_verify_mode=resp.tls_verify_mode,
                        )
                    )
                    count += 1
            except Exception as exc:
                errors.append(f"SEBON [{sub_cat}] {page_url}: {exc}")

        return items, errors


ADAPTER_REGISTRY: Dict[str, BaseRegulatorAdapter] = {
    "cdsc": CdscAdapter(),
    "nrb": NrbAdapter(),
    "nia": NiaAdapter(),
    "sebon": SebonAdapter(),
}
