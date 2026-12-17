"""Lexicon-based aspect detection for the fixed 10-class GEOlytics aspect taxonomy."""

from __future__ import annotations

import re

ASPECT_LEXICON: dict[str, tuple[str, ...]] = {
    "PRICING": (
        "price",
        "pricing",
        "cost",
        "expensive",
        "pricier",
        "cheap",
        "affordable",
        "subscription",
        "tier",
        "free plan",
        "billing",
        "value for money",
    ),
    "QUALITY": (
        "quality",
        "polish",
        "craftsmanship",
        "accurate",
        "accuracy",
        "precision",
    ),
    "FEATURES": (
        "feature",
        "features",
        "reporting",
        "analytics",
        "workflow",
        "automation",
        "dashboard",
        "customization",
        "template",
        "capability",
    ),
    "EASE_OF_USE": (
        "easy",
        "intuitive",
        "simple",
        "usability",
        "user-friendly",
        "ux",
        "ui",
        "learning curve",
        "onboarding",
        "clunky",
    ),
    "SUPPORT": (
        "support",
        "customer service",
        "helpdesk",
        "documentation",
        "responsive team",
        "account manager",
    ),
    "RELIABILITY": (
        "reliable",
        "reliability",
        "uptime",
        "downtime",
        "outage",
        "bug",
        "bugs",
        "stable",
        "stability",
    ),
    "PERFORMANCE": (
        "fast",
        "slow",
        "speed",
        "performance",
        "latency",
        "responsive",
        "lag",
        "scalable",
    ),
    "SECURITY_PRIVACY": (
        "security",
        "privacy",
        "gdpr",
        "soc2",
        "soc 2",
        "hipaa",
        "encryption",
        "compliance",
        "sso",
    ),
    "INTEGRATIONS": (
        "integration",
        "integrations",
        "api",
        "webhook",
        "slack",
        "zapier",
        "ecosystem",
        "plugin",
    ),
}


def detect_aspects(text: str) -> list[str]:
    """Returns matching aspects from the taxonomy, or ['GENERAL'] if none match."""
    lower = text.lower()
    matched: list[str] = []
    for aspect, keywords in ASPECT_LEXICON.items():
        if any(re.search(rf"(?<!\w){re.escape(kw)}(?!\w)", lower) for kw in keywords):
            matched.append(aspect)
    return matched if matched else ["GENERAL"]
