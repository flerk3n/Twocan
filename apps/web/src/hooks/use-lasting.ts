import { useEffect, useState } from "react";

/** `value` once it has stayed the same for `ms`; null before that, and as soon as it is null. */
export function useLasting<T>(value: T | null, ms: number): T | null {
  const [lasting, setLasting] = useState<T | null>(null);
  useEffect(() => {
    if (value === null) return;
    const timer = setTimeout(() => setLasting(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return value !== null && lasting === value ? value : null;
}
