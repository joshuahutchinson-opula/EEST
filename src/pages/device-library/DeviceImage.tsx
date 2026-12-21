import { useState } from "react";
import { Camera } from "lucide-react";
import { fileHref } from "../../api";

// EEST-069: every device photo is the original, on one soft neutral backdrop that fills the whole
// tile. The photo is multiplied onto it, so its white background takes the backdrop's colour instead of
// showing as a white square, and a dark product still shows in Dark theme.
export const PHOTO_TILE: React.CSSProperties = { background: "var(--photo-tile)" };
const PHOTO_IMG: React.CSSProperties = { mixBlendMode: "multiply" };
// A badge over a photo tile: its usual tint on a solid panel, so its text keeps its contrast on the light backdrop.
export const onTile = (tint: string): React.CSSProperties => ({ background: `linear-gradient(${tint}, ${tint}), rgb(var(--panel))` });

// Catalog image URLs are external (manufacturer sites) and go dead over time — falls back to
// the same placeholder used for devices with no image at all, instead of a broken-image icon.
export function DeviceImage({ device, className, iconClassName, style }: { device: { imageUrl?: string; model: string }; className: string; iconClassName: string; style?: React.CSSProperties }) {
  const [failed, setFailed] = useState(false);
  if (!device.imageUrl || failed) {
    return <div className="w-full h-full flex items-center justify-center"><Camera className={iconClassName} style={{ color: "var(--photo-tile-text)" }} /></div>;
  }
  return <img src={fileHref(device.imageUrl)} alt={device.model} className={className} style={{ ...PHOTO_IMG, ...style }} onError={() => setFailed(true)} />;
}
