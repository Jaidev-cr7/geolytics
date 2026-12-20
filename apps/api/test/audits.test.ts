import { describe, expect, it } from 'vitest';
import {
  analyzeHtmlPage,
  computeInternalLinkGraph,
  extractVisibleWordCount,
} from '../src/modules/audits/auditor.js';
import { compareSiteAudits, type ComparableSiteAudit } from '../src/modules/audits/compare.js';
import { evaluateRendererRequestPolicy } from '../src/modules/audits/renderer.js';

describe('HTML Audit Analysis (canonical, schema, headings, assertionType, JS delta)', () => {
  it('detects missing, non-self, cross-domain, and invalid canonical URLs with OBSERVED assertionType', () => {
    const baseBody = `<h1>AcmeCloud Guide</h1><p>${'AcmeCloud workflow details '.repeat(120)}</p>`;

    const missing = analyzeHtmlPage({
      url: 'https://acmecloud.example.com/guide',
      statusCode: 200,
      contentType: 'text/html',
      depth: 0,
      html: `<html lang="en"><head><title>AcmeCloud Guide</title><meta name="description" content="Complete factual guide to AcmeCloud enterprise project management workflows." /></head><body>${baseBody}</body></html>`,
      lastModifiedHeader: '2026-12-01',
      brandName: 'AcmeCloud',
      allowedHost: 'acmecloud.example.com',
    });
    expect(missing.canonicalUrl).toBeNull();
    const missingFinding = missing.findings.find((f) => f.code === 'MISSING_CANONICAL');
    expect(missingFinding?.assertionType).toBe('OBSERVED');

    const crossDomain = analyzeHtmlPage({
      url: 'https://acmecloud.example.com/guide',
      statusCode: 200,
      contentType: 'text/html',
      depth: 0,
      html: `<html lang="en"><head><title>AcmeCloud Guide</title><link rel="canonical" href="https://other-host.example.org/guide" /></head><body>${baseBody}</body></html>`,
      lastModifiedHeader: null,
      brandName: 'AcmeCloud',
      allowedHost: 'acmecloud.example.com',
    });
    expect(crossDomain.canonicalUrl).toBe('https://other-host.example.org/guide');
    const crossFinding = crossDomain.findings.find((f) => f.code === 'CROSS_DOMAIN_CANONICAL');
    expect(crossFinding?.severity).toBe('MEDIUM');
    expect(crossFinding?.assertionType).toBe('OBSERVED');

    const nonSelf = analyzeHtmlPage({
      url: 'https://acmecloud.example.com/guide?ref=nav',
      statusCode: 200,
      contentType: 'text/html',
      depth: 1,
      html: `<html lang="en"><head><title>AcmeCloud Guide</title><link rel="canonical" href="https://acmecloud.example.com/guide" /></head><body>${baseBody}</body></html>`,
      lastModifiedHeader: null,
      brandName: 'AcmeCloud',
      allowedHost: 'acmecloud.example.com',
    });
    expect(nonSelf.findings.some((f) => f.code === 'NON_SELF_CANONICAL')).toBe(true);

    const invalid = analyzeHtmlPage({
      url: 'https://acmecloud.example.com/guide',
      statusCode: 200,
      contentType: 'text/html',
      depth: 0,
      html: `<html lang="en"><head><title>AcmeCloud Guide</title><link rel="canonical" href="javascript:alert(1)" /></head><body>${baseBody}</body></html>`,
      lastModifiedHeader: null,
      brandName: 'AcmeCloud',
      allowedHost: 'acmecloud.example.com',
    });
    expect(invalid.findings.some((f) => f.code === 'INVALID_CANONICAL')).toBe(true);
  });

  it('validates Schema.org JSON-LD blocks (invalid JSON, missing @context, missing @type, required props)', () => {
    const html = `
      <html lang="en">
        <head>
          <title>AcmeCloud Pricing & Product</title>
          <meta name="description" content="Explore AcmeCloud enterprise features, security controls, and transparent pricing." />
          <link rel="canonical" href="https://acmecloud.example.com/pricing" />
          <script type="application/ld+json">{ invalid json</script>
          <script type="application/ld+json">{"@type":"Organization","name":"AcmeCloud"}</script>
          <script type="application/ld+json">{"@context":"https://schema.org","@type":"Article","headline":"Pricing"}</script>
          <script type="application/ld+json">{"@context":"https://schema.org"}</script>
        </head>
        <body>
          <h1>AcmeCloud Pricing</h1>
          <p>${'AcmeCloud pricing feature '.repeat(120)}</p>
        </body>
      </html>
    `;
    const page = analyzeHtmlPage({
      url: 'https://acmecloud.example.com/pricing',
      statusCode: 200,
      contentType: 'text/html',
      depth: 0,
      html,
      lastModifiedHeader: '2026-12-01',
      brandName: 'AcmeCloud',
      allowedHost: 'acmecloud.example.com',
    });

    expect(page.jsonldTypes).toContain('Organization');
    expect(page.jsonldTypes).toContain('Article');
    expect(page.schemaErrors.some((e) => e.code === 'INVALID_JSON')).toBe(true);
    expect(page.schemaErrors.some((e) => e.code === 'MISSING_CONTEXT' && e.type === 'Organization')).toBe(true);
    expect(page.schemaErrors.some((e) => e.code === 'MISSING_REQUIRED_PROPERTY' && e.property === 'url')).toBe(true);
    expect(page.schemaErrors.some((e) => e.code === 'MISSING_REQUIRED_PROPERTY' && e.type === 'Article' && e.property === 'author')).toBe(true);
    expect(page.schemaErrors.some((e) => e.code === 'MISSING_TYPE')).toBe(true);

    expect(page.findings.find((f) => f.code === 'INVALID_JSONLD')?.assertionType).toBe('OBSERVED');
    expect(page.findings.find((f) => f.code === 'SCHEMA_VALIDATION_ERROR')?.assertionType).toBe('OBSERVED');
  });

  it('detects heading hierarchy issues (missing H1, multiple H1s, skipped heading levels) and classifies assertionTypes', () => {
    const html = `
      <html lang="en">
        <head><title>Short</title></head>
        <body>
          <h1>First H1</h1>
          <h1>Second H1</h1>
          <h4>Skipped from H1 to H4</h4>
          <p>Short thin page without brand.</p>
        </body>
      </html>
    `;
    const page = analyzeHtmlPage({
      url: 'https://acmecloud.example.com/thin',
      statusCode: 200,
      contentType: 'text/html',
      depth: 1,
      html,
      lastModifiedHeader: null,
      brandName: 'AcmeCloud',
      allowedHost: 'acmecloud.example.com',
    });

    expect(page.h1Count).toBe(2);
    expect(page.findings.find((f) => f.code === 'MULTIPLE_H1')?.assertionType).toBe('OBSERVED');
    expect(page.findings.find((f) => f.code === 'SKIPPED_HEADING_LEVEL')?.assertionType).toBe('OBSERVED');
    expect(page.findings.find((f) => f.code === 'MISSING_STRUCTURED_DATA')?.assertionType).toBe('RECOMMENDATION');
    expect(page.findings.find((f) => f.code === 'THIN_CONTENT')?.assertionType).toBe('INFERRED');
    expect(page.findings.find((f) => f.code === 'BRAND_NAME_ABSENT')?.assertionType).toBe('INFERRED');

    // Every single finding must have a valid assertionType
    for (const f of page.findings) {
      expect(['OBSERVED', 'RECOMMENDATION', 'INFERRED']).toContain(f.assertionType);
    }

    const noH1 = analyzeHtmlPage({
      url: 'https://acmecloud.example.com/noh1',
      statusCode: 200,
      contentType: 'text/html',
      depth: 0,
      html: '<html lang="en"><head><title>No H1 Page Title</title></head><body><h2>Subhead only</h2></body></html>',
      lastModifiedHeader: null,
      brandName: 'AcmeCloud',
      allowedHost: 'acmecloud.example.com',
    });
    expect(noH1.h1Count).toBe(0);
    expect(noH1.findings.find((f) => f.code === 'MISSING_H1')?.assertionType).toBe('OBSERVED');
  });

  it('detects JS-dependent content when rendered word count greatly exceeds static HTML word count', () => {
    const rawHtml = '<html><body><div id="root">Loading...</div></body></html>';
    const rawWordCount = extractVisibleWordCount(rawHtml);
    expect(rawWordCount).toBe(1);

    const renderedHtml = `<html lang="en"><head><title>AcmeCloud Docs</title></head><body><h1>AcmeCloud Docs</h1><p>${'Rendered AcmeCloud documentation content '.repeat(80)}</p></body></html>`;
    const page = analyzeHtmlPage({
      url: 'https://acmecloud.example.com/docs',
      statusCode: 200,
      contentType: 'text/html',
      depth: 0,
      html: renderedHtml,
      lastModifiedHeader: null,
      brandName: 'AcmeCloud',
      allowedHost: 'acmecloud.example.com',
      rawWordCount,
    });

    expect(page.rawWordCount).toBe(1);
    expect(page.rawVsRenderedWordDelta).toBeGreaterThan(200);
    const jsFinding = page.findings.find((f) => f.code === 'JS_DEPENDENT_CONTENT');
    expect(jsFinding).toBeDefined();
    expect(jsFinding?.assertionType).toBe('OBSERVED');
  });

  it('computes internal link in-degree and flags orphan pages at depth > 0', () => {
    const home = analyzeHtmlPage({
      url: 'https://acmecloud.example.com/',
      statusCode: 200,
      contentType: 'text/html',
      depth: 0,
      html: '<html><body><h1>Home</h1><a href="/features">Features</a></body></html>',
      lastModifiedHeader: null,
      brandName: 'AcmeCloud',
      allowedHost: 'acmecloud.example.com',
    });
    const features = analyzeHtmlPage({
      url: 'https://acmecloud.example.com/features',
      statusCode: 200,
      contentType: 'text/html',
      depth: 1,
      html: '<html><body><h1>Features</h1><a href="/">Home</a></body></html>',
      lastModifiedHeader: null,
      brandName: 'AcmeCloud',
      allowedHost: 'acmecloud.example.com',
    });
    const orphan = analyzeHtmlPage({
      url: 'https://acmecloud.example.com/orphan',
      statusCode: 200,
      contentType: 'text/html',
      depth: 1,
      html: '<html><body><h1>Orphan</h1></body></html>',
      lastModifiedHeader: null,
      brandName: 'AcmeCloud',
      allowedHost: 'acmecloud.example.com',
    });

    computeInternalLinkGraph([home, features, orphan]);
    expect(home.internalLinksIn).toBe(1);
    expect(features.internalLinksIn).toBe(1);
    expect(orphan.internalLinksIn).toBe(0);
    expect(orphan.findings.some((f) => f.code === 'ORPHAN_PAGE' && f.assertionType === 'OBSERVED')).toBe(true);
    expect(features.findings.some((f) => f.code === 'ORPHAN_PAGE')).toBe(false);
  });
});

describe('Renderer Request Policy SSRF Blocking', () => {
  const allowedDomains = ['acmecloud.example.com'];

  it('allows safe http(s) document/script/fetch requests to allowed domains and subdomains', () => {
    expect(evaluateRendererRequestPolicy('https://acmecloud.example.com/', 'document', allowedDomains).allow).toBe(true);
    expect(evaluateRendererRequestPolicy('https://cdn.acmecloud.example.com/app.js', 'script', allowedDomains).allow).toBe(true);
    expect(evaluateRendererRequestPolicy('https://acmecloud.example.com/api/data', 'fetch', allowedDomains).allow).toBe(true);
    expect(evaluateRendererRequestPolicy('https://acmecloud.example.com/styles.css', 'stylesheet', allowedDomains).allow).toBe(true);
  });

  it('blocks non-http(s) schemes, websockets, media/downloads, disallowed hosts, IP literals, and non-default ports', () => {
    expect(evaluateRendererRequestPolicy('file:///etc/passwd', 'document', allowedDomains).allow).toBe(false);
    expect(evaluateRendererRequestPolicy('javascript:alert(1)', 'script', allowedDomains).allow).toBe(false);
    expect(evaluateRendererRequestPolicy('wss://acmecloud.example.com/ws', 'websocket', allowedDomains).allow).toBe(false);
    expect(evaluateRendererRequestPolicy('https://acmecloud.example.com/video.mp4', 'media', allowedDomains).allow).toBe(false);
    expect(evaluateRendererRequestPolicy('https://acmecloud.example.com/archive.zip', 'fetch', allowedDomains).allow).toBe(false);
    expect(evaluateRendererRequestPolicy('https://acmecloud.example.com/logo.png', 'image', allowedDomains).allow).toBe(false);
    expect(evaluateRendererRequestPolicy('https://evil.example.org/app.js', 'script', allowedDomains).allow).toBe(false);
    expect(evaluateRendererRequestPolicy('http://169.254.169.254/latest/meta-data/', 'fetch', allowedDomains).allow).toBe(false);
    expect(evaluateRendererRequestPolicy('http://127.0.0.1/admin', 'document', allowedDomains).allow).toBe(false);
    expect(evaluateRendererRequestPolicy('http://localhost:8080/', 'document', allowedDomains).allow).toBe(false);
    expect(evaluateRendererRequestPolicy('https://acmecloud.example.com:8443/app.js', 'script', allowedDomains).allow).toBe(false);
    expect(evaluateRendererRequestPolicy('https://user:pass@acmecloud.example.com/', 'document', allowedDomains).allow).toBe(false);
  });
});

describe('Audit Comparison Diff', () => {
  it('computes HISTORICAL diff (new, resolved, persistent findings, score & structured data deltas)', () => {
    const baseline: ComparableSiteAudit = {
      id: 'audit-1',
      brandId: 'brand-1',
      brandName: 'AcmeCloud',
      rootUrl: 'https://acmecloud.example.com/',
      targetKind: 'OWN',
      renderMode: 'STATIC',
      status: 'COMPLETED',
      pagesCrawled: 2,
      summaryScores: { overallHeuristicScore: 72 },
      pages: [
        { id: 'p1', url: 'https://acmecloud.example.com/', statusCode: 200, wordCount: 500, jsonldTypes: [], schemaErrors: [{ code: 'INVALID_JSON' }] },
        { id: 'p2', url: 'https://acmecloud.example.com/pricing', statusCode: 200, wordCount: 400, jsonldTypes: ['Organization'], schemaErrors: [] },
      ],
      findings: [
        { code: 'MISSING_CANONICAL', category: 'TECHNICAL', severity: 'LOW', assertionType: 'OBSERVED', message: 'Missing canonical', auditPageId: 'p1' },
        { code: 'INVALID_JSONLD', category: 'STRUCTURED_DATA', severity: 'HIGH', assertionType: 'OBSERVED', message: 'Invalid JSON-LD', auditPageId: 'p1' },
      ],
    };

    const target: ComparableSiteAudit = {
      id: 'audit-2',
      brandId: 'brand-1',
      brandName: 'AcmeCloud',
      rootUrl: 'https://acmecloud.example.com/',
      targetKind: 'OWN',
      renderMode: 'STATIC',
      status: 'COMPLETED',
      pagesCrawled: 2,
      summaryScores: { overallHeuristicScore: 88 },
      pages: [
        { id: 'p3', url: 'https://acmecloud.example.com/', statusCode: 200, wordCount: 550, jsonldTypes: ['Organization', 'FAQPage'], schemaErrors: [] },
        { id: 'p4', url: 'https://acmecloud.example.com/pricing', statusCode: 200, wordCount: 450, jsonldTypes: ['Product'], schemaErrors: [] },
      ],
      findings: [
        { code: 'MISSING_CANONICAL', category: 'TECHNICAL', severity: 'LOW', assertionType: 'OBSERVED', message: 'Missing canonical', auditPageId: 'p3' },
        { code: 'SKIPPED_HEADING_LEVEL', category: 'CONTENT', severity: 'LOW', assertionType: 'OBSERVED', message: 'Skipped heading', auditPageId: 'p4' },
      ],
    };

    const diff = compareSiteAudits(baseline, target);
    expect(diff.comparisonKind).toBe('HISTORICAL');
    expect(diff.deltas.overallScoreDelta).toBe(16);
    expect(diff.deltas.structuredDataCoverageDelta).toBe(0.5);
    expect(diff.findingCounts).toEqual({ new: 1, resolved: 1, persistent: 1 });
    expect(diff.resolvedFindings[0]?.code).toBe('INVALID_JSONLD');
    expect(diff.newFindings[0]?.code).toBe('SKIPPED_HEADING_LEVEL');
    expect(diff.persistentFindings[0]?.code).toBe('MISSING_CANONICAL');
    expect(diff.structuredData.addedSchemaTypes).toEqual(['FAQPage', 'Product']);
    expect(diff.structuredData.baselineSchemaErrorCount).toBe(1);
    expect(diff.structuredData.targetSchemaErrorCount).toBe(0);
  });

  it('classifies cross-brand comparison as COMPETITOR', () => {
    const own: ComparableSiteAudit = {
      id: 'a-own',
      brandId: 'brand-1',
      brandName: 'AcmeCloud',
      rootUrl: 'https://acmecloud.example.com/',
      targetKind: 'OWN',
      status: 'COMPLETED',
      pagesCrawled: 1,
      summaryScores: { overallHeuristicScore: 80 },
      pages: [{ url: 'https://acmecloud.example.com/', statusCode: 200, wordCount: 600, jsonldTypes: ['Organization'] }],
      findings: [],
    };
    const comp: ComparableSiteAudit = {
      id: 'a-comp',
      brandId: 'brand-2',
      brandName: 'RivalPM',
      rootUrl: 'https://rivalpm.example.com/',
      targetKind: 'COMPETITOR',
      status: 'COMPLETED',
      pagesCrawled: 1,
      summaryScores: { overallHeuristicScore: 90 },
      pages: [{ url: 'https://rivalpm.example.com/', statusCode: 200, wordCount: 800, jsonldTypes: ['Organization', 'FAQPage'] }],
      findings: [],
    };

    const diff = compareSiteAudits(own, comp);
    expect(diff.comparisonKind).toBe('COMPETITOR');
    expect(diff.deltas.overallScoreDelta).toBe(10);
    expect(diff.structuredData.addedSchemaTypes).toEqual(['FAQPage']);
  });
});
