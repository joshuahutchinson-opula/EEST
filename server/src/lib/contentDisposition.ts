// Content-Disposition for a download. HTTP headers must be plain ASCII, so the quoted name has
// anything else (an en dash in "Client – Support", accents) replaced, and the real name goes in
// filename* for browsers that read it.
export function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "-").replace(/["\\]/g, "");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}
