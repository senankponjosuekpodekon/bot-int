import axios, { AxiosInstance } from 'axios';
import dns from 'dns';
import http from 'http';
import https from 'https';
import { isPrivateHostname, isPrivateIp } from './ssrf-guard';

/**
 * dns.lookup replacement used by the agents below. It runs for EVERY outgoing connection
 * (initial request and each redirect hop), resolves all addresses and refuses private ones, so
 * a hostname that resolves to a public IP at validation time and to 127.0.0.1/169.254.169.254
 * at connect time (DNS rebinding) is still blocked.
 */
export function safeLookup(hostname: string, options: any, callback?: any): void {
  const cb = typeof options === 'function' ? options : callback;
  const opts = typeof options === 'function' ? {} : options || {};
  dns.lookup(hostname, { ...opts, all: true }, (err, addresses: any) => {
    if (err) return cb(err);
    const list: Array<{ address: string; family: number }> = Array.isArray(addresses) ? addresses : [];
    if (!list.length) return cb(new Error('SSRF guard: hostname did not resolve'));
    if (list.some((a) => isPrivateIp(a.address))) {
      return cb(new Error('SSRF guard: hostname resolves to a private/internal address'));
    }
    if (opts.all) return cb(null, list);
    return cb(null, list[0].address, list[0].family);
  });
}

const httpAgent = new http.Agent({ lookup: safeLookup as any, keepAlive: false });
const httpsAgent = new https.Agent({ lookup: safeLookup as any, keepAlive: false });

function assertUrlAllowed(rawUrl: string | undefined, baseURL?: string): void {
  if (!rawUrl) return;
  let u: URL;
  try {
    u = new URL(rawUrl, baseURL);
  } catch {
    throw new Error('SSRF guard: invalid URL');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('SSRF guard: only http(s) is allowed');
  // IP literals skip dns.lookup entirely, so they must be checked here (also covers redirects below)
  if (isPrivateHostname(u.hostname)) throw new Error('SSRF guard: private/internal address');
}

/**
 * axios instance for every server-side fetch of a user-influenced URL (scraping, imports, outgoing
 * webhooks). Connect-time lookup guard + hostname check on the request and on every redirect hop,
 * bounded redirects and body size.
 */
export const safeHttp: AxiosInstance = axios.create({
  httpAgent,
  httpsAgent,
  maxRedirects: 5,
  maxContentLength: 20 * 1024 * 1024,
  maxBodyLength: 5 * 1024 * 1024,
  beforeRedirect: (options: any) => {
    assertUrlAllowed(`${options.protocol || 'http:'}//${options.hostname || options.host}${options.path || ''}`);
  },
} as any);

safeHttp.interceptors.request.use((config) => {
  assertUrlAllowed(config.url, config.baseURL);
  return config;
});
