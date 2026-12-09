import { z } from "zod";

/**
 * Zod compiles validators with `new Function` when it can. Under our CSP (no eval, Trusted
 * Types) that probe is blocked and reported as a violation, so validate without code generation.
 * Imported first in `main.tsx`.
 */
z.config({ jitless: true });
