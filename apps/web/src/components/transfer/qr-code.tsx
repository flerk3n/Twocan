import { useMemo } from "react";
import { encode } from "uqr";
import { cn } from "@/lib/utils";

/**
 * QR code drawn as one SVG path by React, so no HTML strings are injected (Trusted Types, D-030).
 */
export function QrCode({
  value,
  label,
  className,
}: {
  value: string;
  label: string;
  className?: string;
}) {
  const { path, size } = useMemo(() => {
    const qr = encode(value, { ecc: "M", border: 2 });
    let d = "";
    for (let y = 0; y < qr.size; y++) {
      const row = qr.data[y] ?? [];
      for (let x = 0; x < qr.size; x++) if (row[x]) d += `M${x} ${y}h1v1h-1z`;
    }
    return { path: d, size: qr.size };
  }, [value]);

  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
      className={cn("rounded-lg bg-white p-1", className)}
    >
      <path d={path} fill="#09090b" />
    </svg>
  );
}
