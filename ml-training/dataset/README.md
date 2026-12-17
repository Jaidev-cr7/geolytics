# Dataset Guidelines

Place your manually labelled CSV in this folder (e.g., `dataset/labelled_sentiment.csv`).

## Required Columns

- `text`: sentence or ±1 sentence context window mentioning the brand
- `target_brand`: exact brand or competitor name being evaluated
- `aspect`: one of `PRICING`, `QUALITY`, `FEATURES`, `EASE_OF_USE`, `SUPPORT`, `RELIABILITY`, `PERFORMANCE`, `SECURITY_PRIVACY`, `INTEGRATIONS`, `GENERAL`
- `label`: one of `positive`, `negative`, `neutral`, `mixed` (or `skip` to exclude unusable rows)
- `response_id`: ID of the source LLM response (used for leakage-free grouped splitting)
- `provider`: e.g. `openrouter`
- `prompt_id`: ID of the source prompt

## Labelling Rules

1. Judge sentiment **strictly toward `target_brand` on `aspect`**, not the overall sentence.
2. Use `mixed` only when both clearly positive and clearly negative statements apply to the **same brand and aspect**.
3. Use `neutral` for factual mentions without evaluative language.
4. Never mix synthetic/LLM-generated labels into ground-truth training data.
