import flyingArt from "@/assets/toucan-flying.webp";
import { copy } from "@/copy";

const ARC = "M46 132 Q280 -34 514 132";

/**
 * Progress as a flight: the toucan is as far along as the files are. A solid line is what has
 * arrived, the dots are what is left, and a relay shows up as a stop on the way.
 */
export function FlightPath({
  value,
  label,
  relayed,
  side,
}: {
  value: number;
  label: string;
  relayed: boolean;
  side: "sender" | "receiver";
}) {
  const t = copy.progress;
  const [from, to] = side === "sender" ? [t.you, t.them] : [t.them, t.you];
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value)}
    >
      <svg viewBox="0 0 560 176" aria-hidden="true" className="w-full overflow-visible">
        <path
          d={ARC}
          fill="none"
          className="stroke-input"
          strokeWidth="5"
          strokeLinecap="round"
          strokeDasharray="0.1 14"
        />
        <path
          d={ARC}
          fill="none"
          pathLength={100}
          className="stroke-primary transition-[stroke-dashoffset] duration-500 ease-linear motion-reduce:transition-none"
          strokeWidth="7"
          strokeLinecap="round"
          strokeDasharray="100 200"
          style={{ strokeDashoffset: 100 - Math.max(0.01, value) }}
        />
        {relayed && (
          <g data-testid="path-relay">
            <circle cx="280" cy="49" r="13" className="fill-card stroke-warning" strokeWidth="5" />
            <text
              x="280"
              y="88"
              textAnchor="middle"
              className="fill-warning font-semibold text-[15px]"
            >
              {t.relay}
            </text>
          </g>
        )}
        <End x={46} label={from} filled />
        <End x={514} label={to} filled={value >= 100} />
        <g
          className="transition-[offset-distance] duration-500 ease-linear [offset-rotate:0deg] motion-reduce:transition-none"
          style={{ offsetPath: `path("${ARC}")`, offsetDistance: `${value}%` }}
        >
          <g className="animate-glide [transform-box:fill-box] [transform-origin:center] motion-reduce:animate-none">
            <image
              className="toucan-edge"
              href={flyingArt}
              x="-66"
              y="-62"
              width="112"
              height="78"
            />
          </g>
        </g>
      </svg>
    </div>
  );
}

function End({ x, label, filled }: { x: number; label: string; filled: boolean }) {
  return (
    <g>
      <circle
        cx={x}
        cy="132"
        r="10"
        strokeWidth="5"
        className={filled ? "fill-primary stroke-primary" : "fill-card stroke-input"}
      />
      <text x={x} y="168" textAnchor="middle" className="fill-foreground font-semibold text-[17px]">
        {label}
      </text>
    </g>
  );
}
