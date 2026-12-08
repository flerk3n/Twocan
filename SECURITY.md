# Security policy

Twocan's job is keeping files private, so security reports get priority.

## Reporting
Please report vulnerabilities privately through GitHub's **Report a vulnerability** button (Security tab → Advisories). Do not open a public issue.

Include what you found, how to reproduce it, and the impact you expect. We aim to acknowledge within 3 days and to agree on a disclosure date with you.

## Scope
In scope: the web client, the signal servers (`apps/signal`, `apps/signal-worker`), the protocol and crypto packages, and the self-hosting configuration.

The design and threat model are in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) §5 and §11.

## Supported versions
Only the latest deployed version and the `main` branch.
