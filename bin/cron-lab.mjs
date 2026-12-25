#!/usr/bin/env node
/**
 * cron-chaos-lab CLI
 * Zero-dependency cron debugger, IANA DST auditor, repo scanner & overlap simulator.
 */

import fs from "node:fs";
import path from "node:path";
import { parseCron } from "../src/parser.mjs";
import { toEnglish } from "../src/english.mjs";
import { nextOccurrences, auditDstAndCalendar } from "../src/tz-engine.mjs";
import { scanRepository } from "../src/repo-scanner.mjs";
import { simulateSchedule, suggestStagger } from "../src/simulator.mjs";
import { generateHtmlReport } from "../src/report-html.mjs";

const VERSION = "1.1.0";

function printHelp() {
  console.log(`cron-chaos-lab v${VERSION}
Zero-dependency cron debugger, IANA DST ghost-run auditor, repo scanner & overlap simulator.

Usage:
  cron-lab explain "<expr>" [--tz <iana>] [--next <n>] [--json]
  cron-lab dst-audit "<expr>" --tz <iana> [--year <yyyy>] [--json] [--fail-on-hazard]
  cron-lab scan [dir] [--year <yyyy>] [--hours <n>] [--html <file>] [--json] [--fail-on-hazard]
  cron-lab simulate <jobs.json> [--hours <n>] [--stagger] [--html <file>] [--json] [--fail-on-hazard]

Options:
  --tz <iana>         IANA timezone (default: UTC), e.g. America/New_York, Europe/London, Asia/Karachi
  --next <n>          Number of next occurrences to show (default: 10)
  --year <yyyy>       Calendar year to audit for DST & leap-year traps (default: current UTC year)
  --hours <n>         Simulation window in hours (default: 24)
  --stagger           Compute staggered minute offsets to smooth thundering herds
  --html <file>       Write self-contained interactive HTML SVG Gantt timeline report
  --json              Output machine-readable JSON
  --fail-on-hazard    Exit with code 2 if any DST, calendar, overlap, or herd hazard is found
  -h, --help          Show this help
  -v, --version       Show version`);
}

function parseArgs(argv) {
  const positionals = [];
  const flags = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      flags.help = true;
    } else if (arg === "-v" || arg === "--version") {
      flags.version = true;
    } else if (arg === "--json" || arg === "--stagger" || arg === "--fail-on-hazard") {
      flags[arg.slice(2)] = true;
    } else if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const val = argv[i + 1];
      if (val === undefined || val.startsWith("--")) {
        throw new Error(`Missing value for flag --${key}`);
      }
      flags[key] = val;
      i += 1;
    } else {
      positionals.push(arg);
    }
  }

  return { positionals, flags };
}

function runExplain(positionals, flags) {
  const expr = positionals[0];
  if (!expr) {
    throw new Error('Missing cron expression. Example: cron-lab explain "*/15 9-17 * * 1-5" --tz America/New_York');
  }
  const tz = flags.tz ?? "UTC";
  const count = flags.next ? Number(flags.next) : 10;
  if (!Number.isInteger(count) || count < 1 || count > 500) {
    throw new Error("--next must be an integer between 1 and 500");
  }

  const parsed = parseCron(expr);
  const english = toEnglish(parsed);
  const occurrences = nextOccurrences(parsed, { tz, count });

  if (flags.json) {
    console.log(JSON.stringify({
      expression: parsed.expression,
      normalized: parsed.normalized,
      hasSeconds: parsed.hasSeconds,
      english,
      timeZone: tz,
      next: occurrences.map((o) => ({
        localIso: o.localIso,
        utcIso: o.utcIso,
        offset: o.offset,
        ambiguous: o.ambiguous,
      })),
    }, null, 2));
    return 0;
  }

  console.log(`Expression : ${parsed.expression}${parsed.macro ? ` (${parsed.normalized})` : ""}`);
  console.log(`English    : ${english}`);
  console.log(`Timezone   : ${tz}`);
  console.log(`Next ${occurrences.length} runs:`);
  occurrences.forEach((o, idx) => {
    const tag = o.ambiguous ? `  [DST ${o.ambiguous}]` : "";
    console.log(`  ${String(idx + 1).padStart(2, " ")}. ${o.localIso}  (UTC: ${o.utcIso})${tag}`);
  });
  return 0;
}

function runDstAudit(positionals, flags) {
  const expr = positionals[0];
  if (!expr) {
    throw new Error('Missing cron expression. Example: cron-lab dst-audit "30 2 * * *" --tz America/New_York --year 2026');
  }
  const tz = flags.tz ?? "UTC";
  const year = flags.year ? Number(flags.year) : new Date().getUTCFullYear();
  if (!Number.isInteger(year) || year < 1970 || year > 2100) {
    throw new Error("--year must be an integer between 1970 and 2100");
  }

  const parsed = parseCron(expr);
  const english = toEnglish(parsed);
  const audit = auditDstAndCalendar(parsed, { tz, year });

  if (flags.json) {
    console.log(JSON.stringify({ english, ...audit }, null, 2));
  } else {
    console.log(`Expression : ${audit.expression}`);
    console.log(`English    : ${english}`);
    console.log(`Timezone   : ${audit.timeZone} (Year ${audit.year}, DST observed: ${audit.observesDst ? "yes" : "no"})`);
    if (audit.transitions.length > 0) {
      console.log("DST transitions:");
      for (const tr of audit.transitions) {
        console.log(`  - ${tr.date} ${tr.kind} (${tr.beforeOffset} → ${tr.afterOffset}, window ${tr.window})`);
      }
    }
    if (audit.hazards.length === 0) {
      console.log("Status     : CLEAN (0 DST or calendar hazards)");
    } else {
      console.log(`Hazards    : ${audit.hazards.length}`);
      for (const h of audit.hazards) {
        console.log(`  [${h.severity}] ${h.type}: ${h.message}`);
      }
    }
  }

  return flags["fail-on-hazard"] && audit.hasHazards ? 2 : 0;
}

function runScan(positionals, flags) {
  const dir = positionals[0] ?? ".";
  const year = flags.year ? Number(flags.year) : new Date().getUTCFullYear();
  const hours = flags.hours ? Number(flags.hours) : 24;

  const scan = scanRepository(dir, { year });
  const validJobs = scan.jobs.filter((j) => j.valid);
  const simulation = simulateSchedule(validJobs, { hours });
  const stagger = suggestStagger(validJobs, { hours });

  const combinedHazards = [];
  for (const job of scan.jobs) {
    for (const h of job.hazards) {
      combinedHazards.push({ ...h, jobName: job.name, source: job.source, file: job.file });
    }
  }
  for (const h of simulation.hazards) {
    combinedHazards.push({ ...h, jobName: h.jobName ?? (h.jobs ? h.jobs.join(", ") : "cluster") });
  }

  if (flags.html) {
    const html = generateHtmlReport({
      title: `cron-chaos-lab — Scan Report (${path.basename(scan.rootDir)})`,
      jobs: scan.jobs,
      hazards: combinedHazards,
      simulation,
      stagger,
    });
    fs.writeFileSync(path.resolve(flags.html), html, "utf8");
  }

  if (flags.json) {
    console.log(JSON.stringify({
      scan,
      simulation: {
        ...simulation,
        concurrencySeries: undefined,
      },
      stagger: {
        recommendations: stagger.recommendations,
        before: stagger.before,
        after: stagger.after,
      },
      totalHazards: combinedHazards.length,
      htmlReport: flags.html ? path.resolve(flags.html) : null,
    }, null, 2));
  } else {
    console.log(`Scanned    : ${scan.rootDir} (${scan.filesScanned} files, ${scan.scheduleFilesMatched.length} schedule file(s))`);
    console.log(`Jobs found : ${scan.jobCount}`);
    for (const j of scan.jobs) {
      const status = j.valid ? `${j.english} [${j.tz}]` : `INVALID: ${j.error}`;
      console.log(`  - [${j.source}] ${j.name} (${j.file}:${j.line}) => "${j.expression}" — ${status}`);
    }
    console.log(`Simulation : ${hours}h UTC · ${simulation.totalRuns} runs · Peak starts: ${simulation.peakSimultaneousStarts} · Peak concurrency: ${simulation.peakConcurrency}`);
    console.log(`Hazards    : ${combinedHazards.length}`);
    for (const h of combinedHazards) {
      console.log(`  [${h.severity}] ${h.type}: ${h.message}`);
    }
    if (stagger.recommendations.length > 0) {
      console.log(`Stagger    : ${stagger.recommendations.length} recommendation(s) (peak starts ${stagger.before.peakSimultaneousStarts} → ${stagger.after.peakSimultaneousStarts})`);
    }
    if (flags.html) {
      console.log(`HTML report: ${path.resolve(flags.html)}`);
    }
  }

  return flags["fail-on-hazard"] && combinedHazards.length > 0 ? 2 : 0;
}

function runSimulate(positionals, flags) {
  const filePath = positionals[0];
  if (!filePath) {
    throw new Error("Missing jobs JSON file. Example: cron-lab simulate examples/jobs.json --hours 24 --stagger");
  }
  const resolved = path.resolve(filePath);
  const raw = JSON.parse(fs.readFileSync(resolved, "utf8"));
  const jobs = Array.isArray(raw) ? raw : raw.jobs;
  if (!Array.isArray(jobs)) {
    throw new Error("Jobs file must be a JSON array or an object with a 'jobs' array");
  }

  const hours = flags.hours ? Number(flags.hours) : 24;
  const simulation = simulateSchedule(jobs, { hours });
  const stagger = flags.stagger || flags.html ? suggestStagger(jobs, { hours }) : null;

  if (flags.html) {
    const html = generateHtmlReport({
      title: `cron-chaos-lab — Simulation (${path.basename(resolved)})`,
      jobs,
      hazards: simulation.hazards.map((h) => ({ ...h, jobName: h.jobName ?? (h.jobs ? h.jobs.join(", ") : "cluster") })),
      simulation,
      stagger,
    });
    fs.writeFileSync(path.resolve(flags.html), html, "utf8");
  }

  if (flags.json) {
    console.log(JSON.stringify({
      simulation: { ...simulation, concurrencySeries: undefined },
      stagger: stagger
        ? {
            recommendations: stagger.recommendations,
            before: stagger.before,
            after: stagger.after,
            peakStartsReduction: stagger.peakStartsReduction,
            peakConcurrencyReduction: stagger.peakConcurrencyReduction,
          }
        : null,
      htmlReport: flags.html ? path.resolve(flags.html) : null,
    }, null, 2));
  } else {
    console.log(`Simulated  : ${simulation.jobCount} jobs over ${hours}h UTC (${simulation.totalRuns} total runs)`);
    console.log(`Peak starts: ${simulation.peakSimultaneousStarts} at ${simulation.peakStartsTime}`);
    console.log(`Concurrency: peak ${simulation.peakConcurrency} at ${simulation.peakConcurrencyTime} (avg ${simulation.avgConcurrency})`);
    console.log(`Hazards    : ${simulation.hazards.length} (${simulation.selfOverlaps.length} self-overlap, ${simulation.thunderingHerds.length} thundering-herd)`);
    for (const h of simulation.hazards) {
      console.log(`  [${h.severity}] ${h.type}: ${h.message}`);
    }
    if (stagger) {
      console.log(`Stagger    : peak starts ${stagger.before.peakSimultaneousStarts} → ${stagger.after.peakSimultaneousStarts}, peak concurrency ${stagger.before.peakConcurrency} → ${stagger.after.peakConcurrency}`);
      for (const r of stagger.recommendations) {
        console.log(`  - ${r.jobName}: "${r.original}" → "${r.suggested}" (${r.reason})`);
      }
    }
    if (flags.html) {
      console.log(`HTML report: ${path.resolve(flags.html)}`);
    }
  }

  return flags["fail-on-hazard"] && simulation.hazards.length > 0 ? 2 : 0;
}

function main() {
  try {
    const { positionals, flags } = parseArgs(process.argv.slice(2));
    if (flags.version) {
      console.log(VERSION);
      process.exitCode = 0;
      return;
    }
    if (flags.help || positionals.length === 0) {
      printHelp();
      process.exitCode = 0;
      return;
    }

    const [cmd, ...rest] = positionals;
    let code = 0;
    switch (cmd) {
      case "explain":
        code = runExplain(rest, flags);
        break;
      case "dst-audit":
        code = runDstAudit(rest, flags);
        break;
      case "scan":
        code = runScan(rest, flags);
        break;
      case "simulate":
        code = runSimulate(rest, flags);
        break;
      default:
        console.error(`Unknown command "${cmd}". Run "cron-lab --help" for usage.`);
        process.exitCode = 1;
        return;
    }
    process.exitCode = code;
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exitCode = 1;
        return;
  }
}

main();
