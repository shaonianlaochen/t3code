const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const LOOPBACK_IPV4 = /^127\.(?:\d{1,3}\.){2}\d{1,3}$/;

/** A hostname merely starting with `127.` is not loopback; only real loopback hosts are. */
export function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  if (LOOPBACK_HOSTS.has(normalized)) return true;
  if (!LOOPBACK_IPV4.test(normalized)) return false;
  return normalized.split(".").every((part) => Number(part) <= 255);
}
