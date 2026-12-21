// Stored device photo names. EEST-069: photos are shown as stored (the original); the earlier
// background-removed copies (<name>.cut.png, <name>.cutv2.png) are no longer made or used.
const PHOTO = /^\/uploads\/device-library\/([a-f0-9]+)\.(webp|cut\.png|cutv2\.png)(\?.*)?$/;

export const isCutOut = (url: string | null | undefined) => !!url && /\.cut(v2)?\.png(\?|$)/.test(url);
export const photoName = (url: string | null | undefined) => (url ? PHOTO.exec(url)?.[1] ?? null : null);
// The photo as stored, for a cut-out's URL (any other URL is returned as it is).
export function originalOf(url: string): string;
export function originalOf(url: string | null | undefined): string | null | undefined;
export function originalOf(url: string | null | undefined) {
  const name = photoName(url);
  return name ? `/uploads/device-library/${name}.webp` : url;
}
