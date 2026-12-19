// INT-18: the CAMS address clients see (handover packs, emails, links). It's CAMS_APP_URL, or the
// public address when that's unset; never CAMS_API_URL, and never a local or Azure host name
// (localhost, 127.0.0.1, *.azurewebsites.net) even if that's what's configured.

export const CAMS_PUBLIC_URL = "https://cams.e-techsystemsja.com";

const isPrivateHost = (host: string) => {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h.endsWith(".localhost") || h === "::1" || h === "0.0.0.0" || /^127\./.test(h) || h.endsWith(".azurewebsites.net");
};

// A client-safe version of a CAMS address: anything on a private host (or unparseable) becomes the
// public address, keeping its path, query and hash.
export function clientSafeCamsUrl(url: string | null | undefined): string {
  const raw = String(url || "").trim();
  if (!raw) return CAMS_PUBLIC_URL;
  try {
    const u = new URL(raw);
    if (!/^https?:$/.test(u.protocol)) return CAMS_PUBLIC_URL;
    if (!isPrivateHost(u.hostname)) return raw.replace(/\/+$/, "");
    const rest = `${u.pathname}${u.search}${u.hash}`;
    return rest === "/" ? CAMS_PUBLIC_URL : `${CAMS_PUBLIC_URL}${rest}`;
  } catch {
    return CAMS_PUBLIC_URL;
  }
}

// The CAMS app's address for clients, with no trailing slash and no /api.
export function camsPublicUrl(): string {
  const base = (process.env.CAMS_APP_URL || "").trim().replace(/\/+$/, "").replace(/\/api$/, "");
  return clientSafeCamsUrl(base);
}
