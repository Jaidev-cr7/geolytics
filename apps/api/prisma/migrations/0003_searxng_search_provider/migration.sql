-- GEOlytics Additive Migration 0003:
-- Add SEARXNG to ProviderName enum for self-hosted independent web search.
-- Non-destructive: preserves all historical Tavily and OpenRouter records.

ALTER TYPE "ProviderName" ADD VALUE IF NOT EXISTS 'SEARXNG';
