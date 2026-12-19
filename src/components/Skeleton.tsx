import { clsx } from "clsx";

export function Skeleton({ className }: { className?: string }) { return <div className={clsx("animate-pulse rounded-2xl", className)} style={{ background: "rgba(var(--ink),0.04)" }} />; }
