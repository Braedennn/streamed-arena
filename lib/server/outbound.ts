import { isIP } from 'node:net';

/** True for an IPv4 address that must never be reached with provider data. */
function privateIpv4(host: string): boolean {
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a = 0, b = 0] = parts;
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

/**
 * Validates provider-supplied outbound addresses without trusting their text.
 * DNS names are allowed only when they are not local names; literal private,
 * loopback, link-local, multicast and credential-bearing addresses are not.
 */
export function safeExternalUrl(raw: string, httpsOnly = true): boolean {
  try {
    const url = new URL(raw);
    if (url.username || url.password || (httpsOnly ? url.protocol !== 'https:' : !['http:', 'https:'].includes(url.protocol))) {
      return false;
    }
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
      return false;
    }
    const family = isIP(host);
    if (family === 4) return !privateIpv4(host);
    if (family === 6) {
      if (host === '::' || host === '::1' || /^(?:fc|fd|fe[89ab])/i.test(host)) return false;
      const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(host)?.[1];
      if (mapped && privateIpv4(mapped)) return false;
    }
    return true;
  } catch {
    return false;
  }
}
