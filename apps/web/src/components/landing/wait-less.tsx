import { useId, useState } from "react";
import { copy } from "@/copy";
import { formatBytes, formatDuration } from "@/lib/format";

const SIZES = [100e6, 250e6, 500e6, 1e9, 2e9, 5e9, 10e9, 25e9, 50e9, 100e9, 250e9, 500e9];
const SPEEDS = [5, 10, 20, 35, 50, 75, 100, 150, 200];
/** The receiver's download speed in the sum below. */
const THEIR_MBPS = 100;

const seconds = (bytes: number, mbps: number) => (bytes * 8) / (mbps * 1e6);

/** Uploading and then downloading, against doing both at once, drawn to scale. */
export function WaitLess() {
  const [size, setSize] = useState(6);
  const [speed, setSpeed] = useState(4);
  const bytes = SIZES[size] as number;
  const mbps = SPEEDS[speed] as number;
  const up = seconds(bytes, mbps);
  const down = seconds(bytes, THEIR_MBPS);
  const direct = seconds(bytes, Math.min(mbps, THEIR_MBPS));
  const total = up + down;
  const t = copy.wait;
  return (
    <section className="mx-auto grid max-w-7xl gap-x-16 gap-y-10 px-5 lg:grid-cols-[5fr_7fr] lg:px-10">
      <div>
        <h2 className="font-bold text-4xl leading-[1.02] tracking-[-0.025em] sm:text-5xl">
          {t.title}
        </h2>
        <p className="mt-4 max-w-md text-land-muted text-lg leading-relaxed">{t.body}</p>
        <div className="mt-8 max-w-md space-y-6">
          <Slider
            label={t.size}
            value={size}
            text={formatBytes(bytes)}
            max={SIZES.length - 1}
            onChange={setSize}
          />
          <Slider
            label={t.speed}
            value={speed}
            text={t.speedValue(mbps)}
            max={SPEEDS.length - 1}
            onChange={setSpeed}
          />
        </div>
      </div>
      <div className="self-end">
        <Lane label={t.service} time={formatDuration(total * 1000)}>
          <Bar share={up / total} className="bg-land-border text-land-foreground">
            {t.uploading}
          </Bar>
          <Bar share={down / total} className="bg-[#cfe9d8] text-[#0b3b2c]">
            {t.downloading}
          </Bar>
        </Lane>
        <div className="h-9" />
        <Lane label={t.direct} time={formatDuration(direct * 1000)}>
          <Bar share={direct / total} className="bg-primary text-primary-foreground">
            {t.both}
          </Bar>
        </Lane>
        <p className="mt-9 max-w-xl text-land-muted text-sm leading-relaxed">
          {t.note(THEIR_MBPS)}
        </p>
      </div>
    </section>
  );
}

function Slider({
  label,
  value,
  text,
  max,
  onChange,
}: {
  label: string;
  value: number;
  text: string;
  max: number;
  onChange: (v: number) => void;
}) {
  const id = useId();
  return (
    <div>
      <div className="flex items-baseline justify-between gap-4">
        <label htmlFor={id} className="font-medium">
          {label}
        </label>
        <output htmlFor={id} className="font-semibold tabular-nums">
          {text}
        </output>
      </div>
      <input
        id={id}
        type="range"
        min={0}
        max={max}
        value={value}
        aria-valuetext={text}
        onChange={(e) => onChange(Number(e.currentTarget.value))}
        className="slider mt-3"
      />
    </div>
  );
}

function Lane({
  label,
  time,
  children,
}: {
  label: string;
  time: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="mb-3 flex items-baseline justify-between gap-4">
        <p className="font-medium text-lg">{label}</p>
        <p className="font-bold font-display text-3xl tabular-nums tracking-[-0.02em]">{time}</p>
      </div>
      <div className="flex h-16 gap-1">{children}</div>
    </div>
  );
}

function Bar({
  share,
  className,
  children,
}: {
  share: number;
  className: string;
  children: string;
}) {
  return (
    <div
      className={`flex min-w-0 items-center overflow-hidden rounded-xl px-4 font-medium text-sm transition-[flex-basis] duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] ${className}`}
      style={{ flexBasis: `${share * 100}%` }}
    >
      {/* Too narrow for its label: the colours still match the wider states. */}
      <span className={share < 0.2 ? "sr-only" : "truncate"}>{children}</span>
    </div>
  );
}
