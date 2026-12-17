"""Brand and competitor entity extraction with exact, alias, and fuzzy matching."""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from typing import Any

from rapidfuzz import fuzz


@dataclass(frozen=True)
class SentenceSpan:
    text: str
    start: int
    end: int


def split_sentences(text: str) -> list[SentenceSpan]:
    """Splits text into sentences while preserving character offsets."""
    spans: list[SentenceSpan] = []
    for match in re.finditer(r"[^.!?\n]+(?:[.!?]+|\n+|$)", text):
        raw = match.group(0)
        stripped = raw.strip()
        if not stripped:
            continue
        lead_ws = len(raw) - len(raw.lstrip())
        start = match.start() + lead_ws
        end = start + len(stripped)
        spans.append(SentenceSpan(text=stripped, start=start, end=end))
    if not spans and text.strip():
        spans.append(SentenceSpan(text=text.strip(), start=0, end=len(text.strip())))
    return spans


def build_context_window(
    sentences: list[SentenceSpan], char_start: int, char_end: int
) -> tuple[str, str]:
    """Returns (sentence_text, ±1 sentence context_text) covering a mention span."""
    if not sentences:
        return "", ""
    idx = 0
    for i, sent in enumerate(sentences):
        if sent.start <= char_start < sent.end or sent.start < char_end <= sent.end:
            idx = i
            break
    lo = max(0, idx - 1)
    hi = min(len(sentences), idx + 2)
    context = " ".join(s.text for s in sentences[lo:hi])
    return sentences[idx].text, context


def extract_entities(text: str, brands: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Extracts brand/competitor mentions with longest-match-first deduplication.

    Supports:
    - Exact brand name matching
    - Alias matching (respecting case_sensitive)
    - Fuzzy n-gram matching via rapidfuzz (threshold >= 90, aliases >= 5 chars)
    - Keyword-cue disambiguation for aliases marked `is_ambiguous`
    """
    normalized_text = unicodedata.normalize("NFKC", text)
    sentences = split_sentences(normalized_text)
    mentions: list[dict[str, Any]] = []

    candidates: list[dict[str, Any]] = []
    for brand in brands:
        brand_id = brand["brand_id"]
        name = (brand.get("name") or "").strip()
        if name:
            candidates.append(
                {
                    "brand_id": brand_id,
                    "alias_id": None,
                    "alias": name,
                    "case_sensitive": False,
                    "is_ambiguous": False,
                    "context_keywords": [],
                    "is_exact_name": True,
                }
            )
        for alias_obj in brand.get("aliases") or []:
            alias = (alias_obj.get("alias") or "").strip()
            if not alias:
                continue
            candidates.append(
                {
                    "brand_id": brand_id,
                    "alias_id": alias_obj.get("alias_id"),
                    "alias": alias,
                    "case_sensitive": bool(alias_obj.get("case_sensitive", False)),
                    "is_ambiguous": bool(alias_obj.get("is_ambiguous", False)),
                    "context_keywords": [
                        k.lower() for k in (alias_obj.get("context_keywords") or []) if k
                    ],
                    "is_exact_name": False,
                }
            )

    # Longest-match-first prevents e.g. "Notion" from preempting "Notion AI"
    candidates.sort(key=lambda c: len(c["alias"]), reverse=True)

    def overlaps_existing(start: int, end: int) -> bool:
        return any(not (end <= m["char_start"] or start >= m["char_end"]) for m in mentions)

    # 1. Exact & alias regex pass
    for cand in candidates:
        flags = 0 if cand["case_sensitive"] else re.IGNORECASE
        pattern = re.compile(rf"(?<!\w){re.escape(cand['alias'])}(?:'s)?(?!\w)", flags)
        for match in pattern.finditer(normalized_text):
            start, end = match.start(), match.end()
            if overlaps_existing(start, end):
                continue
            sentence_text, context_text = build_context_window(sentences, start, end)
            match_type = "EXACT" if cand["is_exact_name"] else "ALIAS"
            confidence = 0.98 if cand["is_exact_name"] else 0.95

            if cand["is_ambiguous"]:
                ctx_lower = context_text.lower()
                hits = sum(1 for kw in cand["context_keywords"] if kw in ctx_lower)
                disambig_score = min(1.0, 0.35 + 0.35 * hits)
                match_type = "DISAMBIGUATED"
                confidence = round(0.45 + 0.50 * disambig_score, 4)

            mentions.append(
                {
                    "brand_id": cand["brand_id"],
                    "alias_id": cand["alias_id"],
                    "alias": cand["alias"],
                    "matched_text": match.group(0),
                    "char_start": start,
                    "char_end": end,
                    "match_type": match_type,
                    "confidence": confidence,
                    "sentence_text": sentence_text,
                    "context_text": context_text,
                }
            )

    # 2. Fuzzy pass for aliases >= 5 chars (skipping already-matched spans)
    token_matches = list(re.finditer(r"[A-Za-z0-9][A-Za-z0-9'-]*", normalized_text))
    for cand in candidates:
        alias = cand["alias"]
        if len(alias) < 5 or cand["is_ambiguous"]:
            continue
        alias_tokens = alias.split()
        n = len(alias_tokens)
        alias_cmp = alias if cand["case_sensitive"] else alias.lower()

        for i in range(0, max(0, len(token_matches) - n + 1)):
            start = token_matches[i].start()
            end = token_matches[i + n - 1].end()
            if overlaps_existing(start, end):
                continue
            span_text = normalized_text[start:end]
            span_cmp = span_text if cand["case_sensitive"] else span_text.lower()
            ratio = fuzz.ratio(alias_cmp, span_cmp)
            if ratio >= 90.0:
                sentence_text, context_text = build_context_window(sentences, start, end)
                confidence = round(0.60 + 0.35 * ((ratio - 90.0) / 10.0), 4)
                mentions.append(
                    {
                        "brand_id": cand["brand_id"],
                        "alias_id": cand["alias_id"],
                        "alias": alias,
                        "matched_text": span_text,
                        "char_start": start,
                        "char_end": end,
                        "match_type": "FUZZY",
                        "confidence": min(0.95, confidence),
                        "sentence_text": sentence_text,
                        "context_text": context_text,
                    }
                )

    mentions.sort(key=lambda m: m["char_start"])
    return mentions
