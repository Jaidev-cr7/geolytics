# GEOlytics — Measurement Methodology & Statistical Protocol

This document defines the measurement framing, evidence taxonomy, metric formulas, statistical inference procedures, and human sentiment validation protocol implemented in GEOlytics.

---

## 1. Measurement Framing & Scope Boundaries

GEOlytics is a **controlled API benchmark and web-evidence measurement platform**. Every dashboard, API payload, and report enforces the following framing invariants:

1. **Controlled API Benchmarks ≠ Consumer AI Apps:** Observations generated via Google Gemini / Gemma API (`@google/genai`) or OpenRouter (`LLM_BENCHMARK`) measure how a specific model responds to a standardized prompt panel under controlled parameters (`temperature`, `maxTokens`, `seed`, `systemPromptVersion`). GEOlytics **never** claims to reproduce consumer ChatGPT, consumer Gemini, consumer Perplexity, or Google AI Overview rankings, which include proprietary system prompts, personalization, live retrieval pipelines, A/B experiments, and UI ranking layers.
2. **Independent Web Search ≠ Google SERP or AI Citations:** Results collected from Tavily (`WEB_SEARCH`) reflect Tavily's search index for a prompt query. They are **not** Google organic rankings and **not** proof that an LLM read or cited those pages.
3. **Prompt Counts ≠ Consumer Search Volume:** The number of prompts in a workspace panel is an analyst-defined evaluation sample, never an estimate of consumer query demand.
4. **Live Check = Single-Sample Observation:** Single ad-hoc checks in the Live Check UI are explicitly labeled as single-sample observations and are never presented as statistically significant trends.
5. **No Silent Pooling:** Metrics are computed per `(provider, servedModel)` and per `EvidenceType`. Models and evidence surfaces are never silently pooled into a single blended headline number.

---

## 2. Evidence-Type Taxonomy

Every observation, citation, and metric in GEOlytics carries an explicit `EvidenceType` (defined in `packages/shared/src/enums.ts` and `apps/api/prisma/schema.prisma`) and `MeasurementSurface` (`GENERATED_ANSWER` vs. `SEARCH_RESULTS`). Evidence types are **strictly separated** in database queries, API responses, and UI badges, and are **never pooled**:

| `EvidenceType` | Surface | Source | Meaning & Allowed Interpretation |
|---|---|---|---|
| `LLM_BENCHMARK` | `GENERATED_ANSWER` | Direct Google Gemini/Gemma API or OpenRouter API | Controlled text response to a benchmark prompt with recorded `provider`, `requestedModel`, `servedModel`, `modelRouting`, `temperature`, `maxTokens`, `seed`, and `benchmarkConfigHash`. |
| `SEARCH_GROUNDING` | `GENERATED_ANSWER` (grounding metadata) | `groundingMetadata.groundingChunks` returned alongside a grounded model response (e.g., Gemini `googleSearch` tool when verified supported) | Grounding web chunks/queries explicitly returned by the provider's search-grounding pipeline. Tracked separately from ungrounded LLM answers and independent web searches. |
| `PROVIDER_CITATION` | `GENERATED_ANSWER` (provider annotations) | Structured citation objects explicitly returned by a provider API (e.g., OpenRouter `url_citation` annotations) | Provider-emitted citation URLs. Availability depends on upstream provider and model capabilities. |
| `MODEL_STATED_URL` | `GENERATED_ANSWER` (answer text) | URLs/domains regex-extracted from raw generated answer text (`extractModelStatedUrls`) | **Unverified** URLs written by the model itself. Always labeled unverified (`CitationVerifyStatus = UNCHECKED` by default) because LLMs can hallucinate URLs or domains. |
| `WEB_SEARCH` | `SEARCH_RESULTS` | Independent web search provider (Tavily) | Ranked web documents retrieved independently for the same prompt text, with `ownership` (`OWNED \| COMPETITOR \| THIRD_PARTY`) and `sourceCategory`. |
| `DERIVED_ESTIMATE` | Analytical / Scoring | Deterministic formula outputs (e.g., Opportunity scores) | Transparent heuristic/derived scores computed from collected observations; never presented as measured consumer outcomes. |
| `EXTERNAL_AI_SEARCH` | Reserved | Future licensed third-party AI search panels | Reserved enum value; **not collected** in the current release. |

---

## 3. Core Metric Formulas

All benchmark metrics are implemented as pure deterministic functions in `apps/api/src/modules/analytics/metrics.ts` and `apps/api/src/modules/analytics/stats.ts`.

Let a filtered slice for a fixed `(provider, servedModel)` contain $P$ distinct prompts $p \in \{1, \dots, P\}$, where prompt $p$ has $R_p \ge 1$ successful benchmark repetitions $r \in \{1, \dots, R_p\}$. Let $\mathcal{B}$ be the organization's active configured brands (primary + competitors).

### 3.1 Prompt-Level Repetition Averaging (First Step)

To ensure that prompts with more repetitions never over-weight the benchmark, repetitions are **always averaged within each prompt first**:

$$
m_{b, p} = \frac{1}{R_p} \sum_{r=1}^{R_p} \mathbb{I}[\text{brand } b \text{ is mentioned (accepted) in repetition } r \text{ of prompt } p] \in [0, 1]
$$

where accepted mentions satisfy `BrandMention.isAccepted = true` and `BrandMention.supersededAt IS NULL`.

### 3.2 Macro-Averaged Mention Rate (MR)

For brand $b$ on a given `(provider, servedModel)`:

$$
\text{MR}_b = \frac{1}{P} \sum_{p=1}^{P} m_{b, p}
$$

Default benchmark configuration uses $R = 3$ repetitions per prompt (`createRunSchema.repetitions.default(3)`, configurable 1–5) so within-prompt stochasticity is smoothed without inflating effective prompt sample size $P$.

### 3.3 Share of Voice (Presence-Based vs. Raw-Count)

GEOlytics reports **both** presence-based and raw-count Share of Voice so verbosity does not silently distort brand share:

1. **Presence-Based Share of Voice (primary metric):**
   $$
   \text{SoV}^{\text{presence}}_b = \frac{\sum_{p=1}^{P} m_{b, p}}{\sum_{b' \in \mathcal{B}} \sum_{p=1}^{P} m_{b', p}} = \frac{\text{MR}_b}{\sum_{b' \in \mathcal{B}} \text{MR}_{b'}}
   $$
   (defined as `0` when the denominator is `0`).

2. **Raw-Count Share of Voice (secondary verbosity-sensitive metric):**
   Let $c_{b, p, r} \ge 0$ be the accepted mention count of brand $b$ in repetition $r$ of prompt $p$.
   $$
   \text{SoV}^{\text{raw}}_b = \frac{\sum_{p=1}^{P} \sum_{r=1}^{R_p} c_{b, p, r}}{\sum_{b' \in \mathcal{B}} \sum_{p=1}^{P} \sum_{r=1}^{R_p} c_{b', p, r}}
   $$

### 3.4 Prominence (Unconditional vs. Conditional, Valid Ranks Only)

When a brand is mentioned in an answer, its rank $\text{rank}_{b, p, r} \in \mathbb{Z}_{>0}$ is the 1-indexed order of its first accepted appearance in that answer (`ResponseFeature.brandRanks`).

**Strict Missing-Rank Rule:** If `brandRanks[b.id]` is missing, `null`, `undefined`, or $\le 0$, it is **never** defaulted to `1`. Missing/invalid ranks are excluded from reciprocal-rank calculations.

1. **Macro-Averaged Unconditional Prominence:**
   For each prompt $p$, compute the prompt-level average reciprocal rank across all $R_p$ repetitions (unmentioned repetitions contribute `0`; mentioned repetitions with a valid positive rank contribute $1 / \text{rank}_{b, p, r}$):
   $$
   u_{b, p} = \frac{1}{R_p} \sum_{r=1}^{R_p}
   \begin{cases}
   \dfrac{1}{\text{rank}_{b, p, r}} & \text{if } b \text{ is mentioned and } \text{rank}_{b, p, r} > 0 \\
   0 & \text{otherwise}
   \end{cases}
   $$
   Then macro-average across all $P$ prompts:
   $$
   \text{Prominence}^{\text{uncond}}_b = \frac{1}{P} \sum_{p=1}^{P} u_{b, p}
   $$

2. **Valid-Rank Conditional Prominence:**
   Let $\mathcal{V}_b = \{(p, r) : b \text{ is mentioned and } \text{rank}_{b, p, r} > 0\}$.
   $$
   \text{Prominence}^{\text{cond}}_b = \frac{1}{|\mathcal{V}_b|} \sum_{(p, r) \in \mathcal{V}_b} \frac{1}{\text{rank}_{b, p, r}}
   $$
   (defined as `0` when $|\mathcal{V}_b| = 0$). Conditional prominence answers: *"When the brand appears with a valid rank, how early is it positioned?"* Unconditional prominence combines visibility frequency with position without repetition-count bias.

### 3.5 Sentiment: Mention-Level Net Sentiment vs. Aspect-Level Breakdown

Each active `BrandMention` (`superseded_at IS NULL`) can have one or more aspect-conditioned `SentimentPrediction` rows (`PRICING`, `QUALITY`, `FEATURES`, `EASE_OF_USE`, `SUPPORT`, `RELIABILITY`, `PERFORMANCE`, `SECURITY_PRIVACY`, `INTEGRATIONS`, `GENERAL`) for a specific `ModelVersion`.

To eliminate multi-aspect double-counting (Audit Finding #9):

- **Mention-Level Aggregation (`aggregateMentionLevelSentiment`, used for brand `netSentiment` and overall sentiment distribution):** Every distinct active `BrandMention` casts **exactly 1 vote** (resolved from its aspect predictions for the displayed model version—majority label or highest-confidence prediction when tied). Let $N_b$ be the number of distinct active scored mentions for brand $b$:
  $$
  \text{NetSentiment}_b = \frac{N_b^{\text{POSITIVE}} - N_b^{\text{NEGATIVE}}}{N_b} \in [-1, 1]
  $$
  where $N_b = N_b^{\text{POSITIVE}} + N_b^{\text{NEGATIVE}} + N_b^{\text{NEUTRAL}} + N_b^{\text{MIXED}}$.
- **Aspect-Level Breakdown (`byAspect`):** Reports counts per `(aspect, label)` clearly labeled as **aspect-level predictions** (where one mention can appear under multiple aspects), flagging aspects with fewer than 5 observations as `insufficientData`.
- **Surface Separation:** `LLM_BENCHMARK` sentiment (`bm.ai_response_id IS NOT NULL`) and `WEB_SEARCH` sentiment (`bm.search_result_id IS NOT NULL`) are queried separately and never pooled by default.

---

## 4. Statistical Inference & Uncertainty Quantification

Implemented in `apps/api/src/modules/analytics/stats.ts` with configurable defaults in `apps/api/src/config/env.ts`:
- `STATS_MIN_PROMPTS = 20`
- `STATS_MIN_REPS = 2`
- `STATS_MIN_EFFECT_SIZE = 0.05` (5 percentage points)
- `STATS_BOOTSTRAP_RESAMPLES = 2000`

### 4.1 Prompts as the Sampling Unit

Repetitions of the same prompt are correlated observations of one prompt's response distribution; treating $P \times R$ responses as independent trials artificially shrinks confidence intervals by $\sqrt{R}$. Therefore, **prompts are always the sampling unit** for inference.

### 4.2 Deterministic Seeded Percentile Bootstrap CIs

Using a deterministic `mulberry32` PRNG (`seed = 42` by default) and $B = 2{,}000$ resamples:

1. **Mention Rate CI (`bootstrapProportionCi`):**
   Given prompt-level rates $\{m_{b, 1}, \dots, m_{b, P}\}$:
   - For $t = 1 \dots B$, draw $P$ indices with replacement from $\{1, \dots, P\}$ and compute $\bar{m}^{(t)} = \frac{1}{P}\sum_{k=1}^P m_{b, i_k}$.
   - Return the 2.5th and 97.5th percentiles of $\{\bar{m}^{(1)}, \dots, \bar{m}^{(B)}\}$ clamped to $[0, 1]$.

2. **Presence-Based Share of Voice CI (`bootstrapShareOfVoiceCi`):**
   - For $t = 1 \dots B$, draw $P$ prompt indices jointly across all brands (preserving within-prompt brand co-occurrence) and compute $\text{SoV}_b^{(t)} = \frac{\sum_k m_{b, i_k}}{\sum_{b'} \sum_k m_{b', i_k}}$.
   - Return the 2.5th and 97.5th percentiles.

3. **Wilson 95% Interval (`wilson95`) Restriction:**
   `wilson95(p, n)` is strictly restricted to genuine single Bernoulli proportions ($n$ independent binary $0/1$ trials, e.g., when every prompt has $R_p = 1$ or a single binary domain indicator) and is **never** used for multi-repetition prompt averages.

### 4.3 Paired Period Comparisons (`compareFrom` / `compareTo`)

When comparing Period A (`from`..`to`) against Period B (`compareFrom`..`compareTo`) on `/analytics/overview` or `/analytics/competitors`:

1. Match prompts present in **both** periods (paired design eliminates prompt-panel composition drift).
2. For each paired prompt $i \in \{1, \dots, P_{\text{paired}}\}$, compute $\Delta_i = m_{b, i}^{(B)} - m_{b, i}^{(A)}$.
3. Point estimate: $\bar{\Delta} = \frac{1}{P_{\text{paired}}} \sum_i \Delta_i$.
4. Draw $B = 2{,}000$ seeded bootstrap resamples of $\{\Delta_i\}$ to obtain the 95% percentile CI $[L, U]$ and two-sided bootstrap p-value:
   $$
   p_{\text{boot}} = 2 \cdot \min\left(\frac{1 + \sum_t \mathbb{I}[\bar{\Delta}^{(t)} \le 0]}{B + 1},\; \frac{1 + \sum_t \mathbb{I}[\bar{\Delta}^{(t)} \ge 0]}{B + 1}\right)
   $$
5. **Change Status Classification (`ChangeStatus`):**
   - **`INSUFFICIENT_EVIDENCE`:** Assigned if $P_{\text{paired}} < \text{minPrompts}$ (default `20`), OR either period has $< \text{minPrompts}$, OR successful repetitions per prompt fail the `minReps` requirement (default `2`).
   - **`SUPPORTED`:** Assigned **only** when evidence is sufficient, the 95% bootstrap CI $[L, U]$ strictly excludes `0` ($L > 0$ or $U < 0$), **and** $|\bar{\Delta}| \ge \text{minEffectSize}$ (default `0.05`).
   - **`INCONCLUSIVE`:** Sufficient evidence exists, but the CI crosses `0` or the effect size is below the practical threshold.

In the UI (`ChangeStatusBadge`), directional green/red improvement arrows are **only** displayed when status is `SUPPORTED`.

### 4.4 Multiple-Comparison Control (Benjamini-Hochberg FDR)

When comparing multiple `(brand × model)` cells simultaneously on `/analytics/competitors` or `/analytics/overview`, raw $p$-values inflate false discoveries. `benjaminiHochberg(pValues, alpha = 0.05)` computes step-up FDR-adjusted $q$-values:

1. Sort $m$ p-values $p_{(1)} \le \dots \le p_{(m)}$.
2. Compute $q_{(k)} = \min\left(1,\; \min_{j \ge k} \frac{m}{j} p_{(j)}\right)$.
3. Cells whose raw CI excludes `0` but whose Benjamini-Hochberg adjusted $q > 0.05$ are flagged as exploratory rather than confirmed multi-comparison changes.

---

## 5. Sentiment Validation & Human Gold Set Protocol

### 5.1 Explicit Status of `geolytics-aspect-sentiment v1.0.0`

The currently active custom sentiment model `geolytics-aspect-sentiment v1.0.0` (`distilbert-base-uncased`, `input_format_version = 1`, `calibration_temperature = 1.2102`) was trained on 1,268 **LLM-assisted** sentiment annotations (861 train / 198 validation / 209 test) and achieved **79.90% accuracy** and **0.6798 Macro-F1** (Positive `0.6667`, Negative `0.7442`, Neutral `0.8872`, Mixed `0.4211`) on that 209-sample held-out split.

**Governance Rule:** LLM-assisted labels are explicitly **NOT** treated as human-verified ground truth (`LabelSource = LLM_ASSISTED` vs. `HUMAN`). Those v1.0.0 numbers are documented strictly as initial development-split metrics and are never used as proof of real-world accuracy or superiority over `distilbert-baseline (baseline-v1)`.

### 5.2 Unbiased Evaluation Sampling vs. Active Learning

Implemented in `apps/api/src/modules/annotations/sampling.ts` (`AnnotationPurpose`):

- **`GOLD_EVALUATION` (`sampleForGoldEvaluation`):**
  - Draws from the **complete** eligible active mention pool (`supersededAt: null`, `isAccepted: true`, excluding prior training IDs when specified) — **no** recency truncation (`take: targetCount * 3` removed) and **no** confidence sorting.
  - Stratifies proportionally with floor quotas (`minPerClass`) across `brandId × predictedClass × sourceType × provider` (ensuring minority classes such as `MIXED` have adequate evaluation support while sampling uniformly via seeded shuffle within every stratum).
  - Persists the exact `samplingPlan` and per-item `stratumKey` on `AnnotationTask` and `GoldSet`.
- **`ACTIVE_LEARNING` (`sampleForActiveLearning`):**
  - Separate uncertainty-prioritized sampler with per-brand cap ratio, strictly tagged `ACTIVE_LEARNING` for training data collection and **prohibited** from being used as an unbiased evaluation Gold Set.

### 5.3 Blind Double Review, Adjudication & Inter-Annotator Agreement

Implemented in `apps/api/src/modules/annotations/router.ts` and `apps/api/src/modules/annotations/agreement.ts`:

1. **Frozen Task Snapshots:** `AnnotationTask` freezes `frozenText`, `frozenTarget`, `aspect`, `sourceType`, and `sourceRef` at task creation so subsequent re-analysis cannot mutate an item under review.
2. **Blind First-Pass Rule:** Until the authenticated reviewer submits their own `AnnotationLabel` on a task (`POST /annotations/tasks/:taskId/labels`), `GET /annotations/tasks` and `GET /annotations/tasks/:taskId` strip model predictions and other reviewers' labels (`modelPredictionShown = false`). Only *after* submission (or during admin adjudication) is the model's prediction revealed.
3. **Append-Only Label History:** Reviewer revisions insert a new `AnnotationLabel` row pointing `supersedesId` to the prior row, preserving a complete audit trail.
4. **Double Review & Adjudication State Machine:**
   - First distinct reviewer submits → task transitions to `NEEDS_SECOND_REVIEW`.
   - Second distinct reviewer submits → if latest labels agree, task transitions to `RESOLVED` (`finalLabel` set, `labelBasis = AGREEMENT`); if they disagree, task transitions to `NEEDS_ADJUDICATION`.
   - Org `ADMIN` resolves disagreements via `POST /annotations/tasks/:taskId/adjudicate`, recording an `Adjudication` row with rationale and setting `status = RESOLVED` (`labelBasis = ADJUDICATION`).
5. **Inter-Annotator Agreement (IAA):**
   - **Cohen's $\kappa$** (`cohensKappa`) for paired dual-reviewer tasks: $\kappa = \frac{p_o - p_e}{1 - p_e}$, reporting observed agreement $p_o$, expected chance agreement $p_e$, sample size $n$, and per-class agreement.
   - **Nominal Krippendorff's $\alpha$** (`krippendorffsAlpha`) supporting $2+$ reviewers and sparse/missing ratings across the full task × reviewer matrix.
   - Emits an explicit `lowAgreementWarning` whenever $\kappa < 0.60$ (or $\alpha < 0.60$) or double-reviewed $n < 30$, with actionable rubric guidance.

### 5.4 Frozen Gold Sets, Calibration Metrics & Promotion Gate

1. **Immutable Versioned Gold Sets:** `POST /annotations/gold-sets` snapshots resolved `GOLD_EVALUATION` tasks into a versioned `GoldSet` (`DRAFT`) and `GoldSetItem` rows. `POST /annotations/gold-sets/:goldSetId/freeze` transitions it to `FROZEN`, computing a deterministic `contentSha256` over sorted items and locking it permanently against edits.
2. **Non-Mutating Evaluation (`ml-service/app/evaluation.py` → `POST /v1/evaluate`):**
   Evaluates any registered model (baseline or custom by `name` + `version`) against a `FROZEN` Gold Set **without** mutating the live active inference model, persisting an `EvaluationRun` with:
   - **Accuracy** and **Macro-F1** with **95% bootstrap CIs**
   - **Per-class** precision, recall, F1, and support (`POSITIVE`, `NEGATIVE`, `NEUTRAL`, `MIXED`)
   - **4×4 labeled confusion matrix**
   - **Error slices** by `brand` and `aspect` (accuracy, Macro-F1, error counts)
   - **Probability calibration:**
     - **Expected Calibration Error (ECE, 10 equal-width bins):**
       $$\text{ECE} = \sum_{m=1}^{10} \frac{|B_m|}{N} \left|\text{acc}(B_m) - \text{conf}(B_m)\right|$$
     - **Multiclass Brier Score:**
       $$\text{Brier} = \frac{1}{N} \sum_{i=1}^{N} \sum_{c=1}^{4} \left(p_{i, c} - y_{i, c}\right)^2$$
     - **Reliability diagram bin statistics**
   - **Paired baseline comparison:** Paired bootstrap difference in Macro-F1 ($\Delta F_1 = F_1^{\text{custom}} - F_1^{\text{baseline}}$) and its 95% CI.
3. **Gold Set Promotion Gate (`POST /ml/models/:modelId/activate`):**
   A `CUSTOM` sentiment model can only be promoted to `ACTIVE` when an `EvaluationRun` on the **same `FROZEN` Gold Set** demonstrates:
   - $\text{Macro-F1}_{\text{custom}} > \text{Macro-F1}_{\text{baseline}}$, **and**
   - Paired bootstrap 95% CI lower bound $> 0$.

   Platform admins retain an explicit `overrideJustification` escape hatch logged to `audit_events` for emergency/operational overrides, and `distilbert-baseline (baseline-v1)` remains available as an instant rollback target.
