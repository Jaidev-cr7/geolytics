import dns from 'node:dns/promises';
import ipaddr from 'ipaddr.js';
import { AppError } from './errors.js';

const BLOCKED_IPV4_RANGES = new Set([
  'unspecified',
  'broadcast',
  'multicast',
  'linkLocal',
  'loopback',
  'private',
  'reserved',
  'carrierGradeNat',
]);

const BLOCKED_IPV6_RANGES = new Set([
  'unspecified',
  'loopback',
  'multicast',
  'linkLocal',
  'uniqueLocal',
  'reserved',
  'ipv4Mapped',
]);

/**
 * Checks whether an IPv4 or IPv6 address falls into any private, loopback,
 * link-local, metadata, multicast, CGNAT, or reserved range.
 */
export function isBlockedIp(ipString: string): boolean {
  try {
    const parsed = ipaddr.process(ipString);
    if (parsed.kind() === 'ipv4') {
      const range = parsed.range();
      return BLOCKED_IPV4_RANGES.has(range);
    }
    const range = parsed.range();
    return BLOCKED_IPV6_RANGES.has(range);
  } catch {
    return true;
  }
}

export interface ValidatedUrl {
  url: URL;
  hostname: string;
  pinnedIp: string;
}

/**
 * Validates an outbound crawl URL against SSRF controls:
 * 1. Only http/https schemes.
 * 2. No embedded credentials (`user:pass@`).
 * 3. Only default ports (80/443).
 * 4. Hostname must match an allowed registered brand domain (or its subdomain).
 * 5. DNS resolved once; every resolved IP checked against private/reserved blocklist.
 */
export async function validateOutboundUrl(
  rawUrl: string,
  allowedDomains: readonly string[],
  options: { skipDnsForTest?: boolean; resolveFn?: (host: string) => Promise<string[]> } = {},
): Promise<ValidatedUrl> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AppError(400, 'INVALID_URL', 'Malformed URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AppError(400, 'SSRF_BLOCKED', 'Only http and https URLs are permitted');
  }

  if (parsed.username || parsed.password) {
    throw new AppError(400, 'SSRF_BLOCKED', 'Credentials in URL are not permitted');
  }

  if (parsed.port && parsed.port !== '80' && parsed.port !== '443') {
    throw new AppError(400, 'SSRF_BLOCKED', 'Only ports 80 and 443 are permitted');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');

  // Reject raw IP literals (including decimal/octal/hex obfuscated IPs)
  if (ipaddr.isValid(hostname) || /^\d+$/.test(hostname) || /^0x[0-9a-f]+$/i.test(hostname)) {
    throw new AppError(400, 'SSRF_BLOCKED', 'Direct IP addresses are not permitted');
  }

  if (hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new AppError(400, 'SSRF_BLOCKED', 'Local/internal hostnames are not permitted');
  }

  const domainAllowed = allowedDomains.some((d) => {
    const clean = d.toLowerCase();
    return hostname === clean || hostname.endsWith(`.${clean}`);
  });
  if (!domainAllowed) {
    throw new AppError(
      403,
      'DOMAIN_NOT_ALLOWED',
      `Host "${hostname}" is not a registered brand domain for this organization`,
    );
  }

  if (options.skipDnsForTest) {
    return { url: parsed, hostname, pinnedIp: '93.184.216.34' };
  }

  const resolver =
    options.resolveFn ??
    (async (host: string) => {
      const records = await dns.lookup(host, { all: true });
      return records.map((r) => r.address);
    });

  let addresses: string[];
  try {
    addresses = await resolver(hostname);
  } catch {
    throw new AppError(400, 'DNS_FAILED', `Could not resolve hostname "${hostname}"`);
  }

  if (addresses.length === 0) {
    throw new AppError(400, 'DNS_FAILED', `No DNS records found for "${hostname}"`);
  }

  for (const addr of addresses) {
    if (isBlockedIp(addr)) {
      throw new AppError(403, 'SSRF_BLOCKED', `Resolved address for "${hostname}" is in a blocked range`);
    }
  }

  return { url: parsed, hostname, pinnedIp: addresses[0]! };
}
