# cron-chaos-lab

[![CI](https://github.com/AI-GrandFather/cron-chaos-lab/actions/workflows/ci.yml/badge.svg)](https://github.com/AI-GrandFather/cron-chaos-lab/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen)](https://nodejs.org/)
[![Dependencies](https://img.shields.io/badge/dependencies-0-blue)](./package.json)
[![npm](https://img.shields.io/npm/v/cron-chaos-lab)](https://www.npmjs.com/package/cron-chaos-lab)
[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](./LICENSE)

**Zero-dependency cron expression debugger, human-English translator, IANA timezone/DST ghost-run auditor, repository schedule scanner, overlap/thundering-herd simulator, and SVG Gantt timeline generator.**

Built with pure Node.js 20+ ESM and `Intl.DateTimeFormat`. Zero npm dependencies. Zero external CDNs.

---

![Terminal demo of cron-chaos-lab](docs/demo.svg)

Run it without cloning or installing (Node.js 20 or newer):

```bash
npx cron-chaos-lab dst-audit "30 2 * * *" --tz America/New_York --year 2027
```

[What changed in the latest version](CHANGELOG.md)

## Why This Exists

Production cron outages almost never come from a syntax typo—they come from **timezones, Daylight Saving Time, calendar edge cases, and silent collisions**:

- **Ghost runs on Spring Forward:** `30 2 * * *` in `America/New_York` silently skips **March 8, 2026** because `02:00–02:59` never exists.
- **Double billing on Fall Back:** `30 1 * * *` in `America/New_York` fires **twice** on **November 1, 2026** (`05:30Z` EDT and `06:30Z` EST).
- **Calendar traps:** `0 0 31 * *` only runs 7 months a year; `0 0 29 2 *` runs 0 times in 2026; restricting both day-of-month and day-of-week triggers Vixie cron's **OR** semantics, not AND.
- **Self-overlap & thundering herds:** A `*/5 * * * *` job that takes 8 minutes overlaps itself 287 times a day, and 6 jobs scheduled at `0 0 * * *` hammer your database simultaneously at midnight.

`cron-chaos-lab` catches all of these locally and in CI before they page you at 2 AM.

---

## Quick Start

```bash
git clone https://github.com/AI-GrandFather/cron-chaos-lab.git
cd cron-chaos-lab

# Translate an expression & inspect next 10 runs in any IANA timezone
node bin/cron-lab.mjs explain "*/15 9-17 * * 1-5" --tz America/New_York --next 10

# Audit a full calendar year for DST ghost runs, duplicate runs & calendar traps
node bin/cron-lab.mjs dst-audit "30 2 * * *" --tz America/New_York --year 2026 --fail-on-hazard

# Scan a repository (GitHub Actions, Kubernetes CronJobs, crontab, vercel.json) & emit SVG Gantt HTML
node bin/cron-lab.mjs scan . --html timeline.html

# Simulate 24h overlap/thundering-herd collisions and generate staggered schedules
node bin/cron-lab.mjs simulate examples/jobs.json --hours 24 --stagger --html timeline.html
```

---

## Core Modules

| Module | Responsibility |
| --- | --- |
| `src/parser.mjs` | Full 5-field and 6-field (seconds) cron parser supporting `*`, ranges (`1-5`), steps (`*/15`, `1-30/5`), lists (`MON,WED,FRI`), named months/days (`JAN-DEC`, `SUN-SAT`, `0` & `7` for Sunday), and `@hourly`/`@daily`/`@weekly`/`@monthly`/`@yearly`/`@midnight` macros with diagnostic `CronSyntaxError`. |
| `src/english.mjs` | Concise human-English translator (e.g., `*/15 9-17 * * 1-5` → `Every 15 minutes, between 09:00 and 17:59, Monday through Friday`). |
| `src/tz-engine.mjs` | Exact IANA timezone & DST simulation engine built on `Intl.DateTimeFormat`. Binary-searches exact DST transitions, computes next N occurrences, and audits a full year for Spring-Forward skipped runs, Fall-Back duplicate runs, day-31/Feb-29 traps, and Vixie DOM+DOW OR traps. |
| `src/repo-scanner.mjs` | Recursively scans repos for `.github/workflows/*.yml`, Kubernetes `kind: CronJob` manifests (including `spec.timeZone` & `concurrencyPolicy`), `crontab` / `*.cron` files (with `TZ=` / `CRON_TZ=`), and `vercel.json` `crons[]`. |
| `src/simulator.mjs` | Simulates 24h/7d UTC windows to detect **self-overlaps**, **thundering-herd pileups**, and peak concurrency, plus `suggestStagger()` to smooth peak launches while preserving cadence. |
| `src/report-html.mjs` | Generates a self-contained dark-mode HTML report with an inline **SVG 24-hour Gantt timeline**, **peak-concurrency sparkbar**, filterable hazard table, and one-click copyable staggered schedules. |

---

## CLI Reference

### `explain`
```bash
cron-lab explain "<expr>" [--tz <iana>] [--next <n>] [--json]
```

### `dst-audit`
```bash
cron-lab dst-audit "<expr>" --tz <iana> [--year <yyyy>] [--json] [--fail-on-hazard]
```
Exits with code `2` when `--fail-on-hazard` is set and any DST or calendar hazard is detected—ready for CI gates.

### `scan`
```bash
cron-lab scan [dir] [--year <yyyy>] [--hours <n>] [--html <file>] [--json] [--fail-on-hazard]
```
Automatically discovers and audits every scheduled job across GitHub Actions, Kubernetes CronJobs, crontabs, and `vercel.json`.

### `simulate`
```bash
cron-lab simulate <jobs.json> [--hours <n>] [--stagger] [--html <file>] [--json] [--fail-on-hazard]
```
Accepts a JSON array of `{ "name", "expression", "tz", "durationMin" }` objects, detects self-overlaps and thundering herds, and optionally computes staggered schedules.

---

## Programmatic API

```js
import {
  parseCron,
  toEnglish,
  nextOccurrences,
  auditDstAndCalendar,
  scanRepository,
  simulateSchedule,
  suggestStagger,
  generateHtmlReport,
} from "cron-chaos-lab";

const parsed = parseCron("30 2 * * *");
console.log(toEnglish(parsed));
// => "At 02:30"

const audit = auditDstAndCalendar(parsed, { tz: "America/New_York", year: 2026 });
console.log(audit.skippedRuns[0].message);
// => "Spring Forward in America/New_York on 2026-03-08 skips 02:00–03:00 (-05:00 → -04:00): 1 scheduled run(s) silently ghosted (e.g. 02:30)."
```

---

## Testing

```bash
npm test
```

---

## Author

Built by **Mian Muhammad Athar** ([@AI-GrandFather](https://github.com/AI-GrandFather) · [atharbuilds.com](https://atharbuilds.com)).

## License

MIT © 2026 Mian Muhammad Athar
