#!/usr/bin/env bash
set -euo pipefail

# GEOlytics Docker Compose end-to-end smoke validation (fixture mode, zero API keys).
BASE_URL="${BASE_URL:-http://localhost:8080/api/v1}"
COOKIE_JAR="$(mktemp)"
trap 'rm -f "$COOKIE_JAR"' EXIT

echo "[1/5] Waiting for readiness endpoint..."
curl -fsS "${BASE_URL}/health/ready" | grep -q '"status":"ok"'

echo "[2/5] Registering smoke user & workspace..."
EMAIL="smoke-$(date +%s)@example.com"
REG_JSON=$(curl -fsS -c "$COOKIE_JAR" -X POST "${BASE_URL}/auth/register" \
  -H "Content-Type: application/json" \
  -d "{\"name\":\"Smoke Admin\",\"email\":\"${EMAIL}\",\"password\":\"SmokePass123!\",\"organizationName\":\"Smoke Org\"}")

ORG_ID=$(echo "$REG_JSON" | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.activeOrgId)")
CSRF=$(echo "$REG_JSON" | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.csrfToken)")

echo "[3/5] Creating primary brand, competitor, and prompt..."
BRAND_ID=$(curl -fsS -b "$COOKIE_JAR" -X POST "${BASE_URL}/orgs/${ORG_ID}/brands" \
  -H "Content-Type: application/json" -H "X-CSRF-Token: ${CSRF}" \
  -d '{"kind":"PRIMARY","name":"AcmeCloud","websiteUrl":"https://acmecloud.example.com","industry":"SaaS","description":"Cloud project management"}' \
  | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.brand.id)")

curl -fsS -b "$COOKIE_JAR" -X POST "${BASE_URL}/orgs/${ORG_ID}/brands" \
  -H "Content-Type: application/json" -H "X-CSRF-Token: ${CSRF}" \
  -d "{\"kind\":\"COMPETITOR\",\"primaryBrandId\":\"${BRAND_ID}\",\"name\":\"RivalPM\",\"websiteUrl\":\"https://rivalpm.example.com\",\"industry\":\"SaaS\"}" >/dev/null

PROMPT_ID=$(curl -fsS -b "$COOKIE_JAR" -X POST "${BASE_URL}/orgs/${ORG_ID}/prompts" \
  -H "Content-Type: application/json" -H "X-CSRF-Token: ${CSRF}" \
  -d '{"text":"What are the best cloud project management tools for remote teams?","businessRelevance":5}' \
  | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.prompt.id)")

MODEL_ID=$(curl -fsS -b "$COOKIE_JAR" "${BASE_URL}/orgs/${ORG_ID}/models" \
  | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.models[0].id)")

echo "[4/5] Triggering fixture benchmark run..."
BATCH_ID=$(curl -fsS -b "$COOKIE_JAR" -X POST "${BASE_URL}/orgs/${ORG_ID}/runs" \
  -H "Content-Type: application/json" -H "X-CSRF-Token: ${CSRF}" \
  -d "{\"promptIds\":[\"${PROMPT_ID}\"],\"modelIds\":[\"${MODEL_ID}\"],\"repetitions\":1,\"includeSearch\":true}" \
  | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.batch.id)")

echo "[5/5] Polling batch ${BATCH_ID}..."
for _ in $(seq 1 30); do
  STATUS=$(curl -fsS -b "$COOKIE_JAR" "${BASE_URL}/orgs/${ORG_ID}/runs/${BATCH_ID}" \
    | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.batch.status)")
  if [ "$STATUS" = "COMPLETED" ] || [ "$STATUS" = "PARTIAL" ]; then
    echo "Batch finished with status=${STATUS}"
    curl -fsS -b "$COOKIE_JAR" "${BASE_URL}/orgs/${ORG_ID}/analytics/overview" | grep -q '"evidenceType":"LLM_BENCHMARK"'
    echo "Smoke validation PASSED."
    exit 0
  fi
  sleep 2
done

echo "Smoke validation timed out waiting for batch ${BATCH_ID}"
exit 1
