# Third-party material

Twocan's own code is proprietary. These components keep their own licenses, and some
require attribution when the product is distributed. Show them on the Credits page (M5).

| Component | License | Obligation |
| --- | --- | --- |
| EFF short wordlist #2 (spoken codes) | CC BY 3.0 US | Visible credit to the Electronic Frontier Foundation, https://www.eff.org/dice. Change noted: "yo-yo" is written "yoyo" |
| Geist and Geist Mono fonts (`@fontsource-variable/*`) | SIL OFL 1.1 | Keep the license text with the fonts |
| `@noble/curves`, `@noble/hashes` | MIT | Keep the copyright notice in distributed bundles |
| React, TanStack Router, Radix, Tailwind, Zod, Hono, lucide-react, uqr, and the other dependencies | MIT / ISC / Apache-2.0 | Keep notices; list on the Credits page |

Check before launch: generate the full list from the lockfile (for example with
`pnpm licenses list`) and confirm there is no copyleft (GPL/AGPL) dependency in the shipped
bundle.
