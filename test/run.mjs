/**
 * Comprehensive zero-dependency test suite for cron-chaos-lab.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

import {
  parseCron,
  CronSyntaxError,
  toEnglish,
  nextOccurrences,
  auditDstAndCalendar,
  findDstTransitions,
  scanRepository,
  simulateSchedule,
  suggestStagger,
  generateHtmlReport,
} from "../src/index.mjs";

const CLI = path.resolve("bin/cron-lab.mjs");
let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.stack || err.message}`);
  }
}

console.log("\ncron-chaos-lab test suite\n");

// 1. Parser: 5-field, 6-field, ranges, steps, lists, named months/days, 0 & 7 Sunday, macros
test("parses 5-field expressions with ranges, steps, lists, named months/days, and Sunday 0/7", () => {
  const p1 = parseCron("*/15 9-17 * JAN,JUL MON,WED,FRI");
  assert.deepEqual(p1.fields.minute.values, [0, 15, 30, 45]);
  assert.deepEqual(p1.fields.hour.values, [9, 10, 11, 12, 13, 14, 15, 16, 17]);
  assert.deepEqual(p1.fields.month.values, [1, 7]);
  assert.deepEqual(p1.fields.dow.values, [1, 3, 5]);
  assert.equal(p1.hasSeconds, false);

  const pSun7 = parseCron("0 12 * * 7");
  assert.deepEqual(pSun7.fields.dow.values, [0]);

  const pRange7 = parseCron("0 12 * * 5-7");
  assert.deepEqual(pRange7.fields.dow.values, [0, 5, 6]);

  const pStepRange = parseCron("1-30/5 * * * *");
  assert.deepEqual(pStepRange.fields.minute.values, [1, 6, 11, 16, 21, 26]);
});

test("parses 6-field seconds expressions and @macros", () => {
  const p6 = parseCron("*/10 0 9 * * 1-5");
  assert.equal(p6.hasSeconds, true);
  assert.deepEqual(p6.fields.second.values, [0, 10, 20, 30, 40, 50]);

  const hourly = parseCron("@hourly");
  assert.equal(hourly.normalized, "0 * * * *");
  assert.equal(hourly.macro, "@hourly");

  const daily = parseCron("@daily");
  assert.equal(daily.normalized, "0 0 * * *");

  const midnight = parseCron("@midnight");
  assert.equal(midnight.normalized, "0 0 * * *");

  const weekly = parseCron("@weekly");
  assert.equal(weekly.normalized, "0 0 * * 0");

  const monthly = parseCron("@monthly");
  assert.equal(monthly.normalized, "0 0 1 * *");

  const yearly = parseCron("@yearly");
  assert.equal(yearly.normalized, "0 0 1 1 *");
});

test("throws diagnostic CronSyntaxError on invalid expressions", () => {
  assert.throws(() => parseCron(""), CronSyntaxError);
  assert.throws(() => parseCron("* * *"), CronSyntaxError);
  assert.throws(() => parseCron("60 * * * *"), CronSyntaxError);
  assert.throws(() => parseCron("0 25 * * *"), CronSyntaxError);
  assert.throws(() => parseCron("0 0 32 * *"), CronSyntaxError);
  assert.throws(() => parseCron("0 0 * 13 *"), CronSyntaxError);
  assert.throws(() => parseCron("0 0 * * 9"), CronSyntaxError);
  assert.throws(() => parseCron("*/0 * * * *"), CronSyntaxError);
  assert.throws(() => parseCron("10-5 * * * *"), CronSyntaxError);
  assert.throws(() => parseCron("@bogus"), CronSyntaxError);
});

// 2. Human-English Translator
test("translates cron expressions into crisp human English", () => {
  assert.equal(
    toEnglish("*/15 9-17 * * 1-5"),
    "Every 15 minutes, between 09:00 and 17:59, Monday through Friday",
  );
  assert.equal(toEnglish("30 2 * * *"), "At 02:30");
  assert.equal(toEnglish("@hourly"), "Every hour, on the hour");
  assert.equal(toEnglish("0 0 1 * *"), "At 00:00, on the 1st of the month");
  assert.equal(toEnglish("*/10 * * * * *"), "Every 10 seconds");
});

// 3. IANA Timezone & Next Occurrences
test("computes exact next occurrences across IANA timezones", () => {
  const runsUtc = nextOccurrences("0 9 * * *", {
    tz: "UTC",
    count: 3,
    from: "2026-01-10T08:00:00Z",
  });
  assert.equal(runsUtc.length, 3);
  assert.equal(runsUtc[0].utcIso, "2026-01-10T09:00:00.000Z");
  assert.equal(runsUtc[1].utcIso, "2026-01-11T09:00:00.000Z");

  // Asia/Karachi is UTC+05:00 (no DST)
  const runsKhi = nextOccurrences("0 14 * * *", {
    tz: "Asia/Karachi",
    count: 2,
    from: "2026-06-01T08:00:00Z",
  });
  assert.equal(runsKhi[0].localIso, "2026-06-01T14:00:00+05:00");
  assert.equal(runsKhi[0].utcIso, "2026-06-01T09:00:00.000Z");

  const khiTransitions = findDstTransitions(2026, "Asia/Karachi");
  assert.equal(khiTransitions.length, 0);
});

// 4. DST Spring-Forward Skipped Run Detection (America/New_York, March 8, 2026)
test("detects Spring-Forward skipped ghost run for 30 2 * * * in America/New_York (2026)", () => {
  const audit = auditDstAndCalendar("30 2 * * *", { tz: "America/New_York", year: 2026 });
  assert.equal(audit.observesDst, true);
  assert.equal(audit.skippedRuns.length, 1);
  assert.equal(audit.skippedRuns[0].date, "2026-03-08");
  assert.equal(audit.skippedRuns[0].gapStart, "02:00");
  assert.equal(audit.skippedRuns[0].gapEnd, "03:00");
  assert.deepEqual(audit.skippedRuns[0].sampleTimes, ["02:30"]);
  assert.equal(audit.duplicateRuns.length, 0);
  assert.equal(audit.hasHazards, true);

  // Also verify nextOccurrences actually skips March 8, 2026
  const aroundSpring = nextOccurrences("30 2 * * *", {
    tz: "America/New_York",
    count: 3,
    from: "2026-03-07T00:00:00Z",
  });
  const localDates = aroundSpring.map((o) => o.localIso.slice(0, 10));
  assert.deepEqual(localDates, ["2026-03-07", "2026-03-09", "2026-03-10"]);
});

// 5. DST Fall-Back Duplicate Run Detection (America/New_York, Nov 1, 2026)
test("detects Fall-Back duplicate ambiguous run for 30 1 * * * in America/New_York (2026)", () => {
  const audit = auditDstAndCalendar("30 1 * * *", { tz: "America/New_York", year: 2026 });
  assert.equal(audit.duplicateRuns.length, 1);
  assert.equal(audit.duplicateRuns[0].date, "2026-11-01");
  assert.equal(audit.duplicateRuns[0].samples[0].wallTime, "01:30");
  assert.equal(audit.duplicateRuns[0].samples[0].firstUtcIso, "2026-11-01T05:30:00.000Z");
  assert.equal(audit.duplicateRuns[0].samples[0].secondUtcIso, "2026-11-01T06:30:00.000Z");
  assert.equal(audit.skippedRuns.length, 0);

  // Verify nextOccurrences fires TWICE on Nov 1, 2026 (first-pass and second-pass)
  const aroundFall = nextOccurrences("30 1 * * *", {
    tz: "America/New_York",
    count: 2,
    from: "2026-11-01T04:00:00Z",
  });
  assert.equal(aroundFall[0].utcIso, "2026-11-01T05:30:00.000Z");
  assert.equal(aroundFall[0].ambiguous, "first-pass");
  assert.equal(aroundFall[1].utcIso, "2026-11-01T06:30:00.000Z");
  assert.equal(aroundFall[1].ambiguous, "second-pass");
});

// 6. Calendar Traps: Day 31, Feb 29 Leap Year, Vixie DOM+DOW OR Trap
test("detects Day-31, Feb-29 leap-year, and Vixie DOM+DOW OR traps", () => {
  const day31 = auditDstAndCalendar("0 0 31 * *", { tz: "UTC", year: 2026 });
  assert.equal(day31.calendarTraps.length, 1);
  assert.equal(day31.calendarTraps[0].firingMonthsCount, 7);
  assert.deepEqual(day31.calendarTraps[0].skippedMonths, ["Feb", "Apr", "Jun", "Sep", "Nov"]);

  const feb29NonLeap = auditDstAndCalendar("0 0 29 2 *", { tz: "UTC", year: 2026 });
  assert.equal(feb29NonLeap.calendarTraps[0].subtype, "LEAP_YEAR");
  assert.equal(feb29NonLeap.calendarTraps[0].firesInYear, 0);

  const feb29Leap = auditDstAndCalendar("0 0 29 2 *", { tz: "UTC", year: 2028 });
  assert.equal(feb29Leap.calendarTraps[0].firesInYear, 1);

  const orTrap = auditDstAndCalendar("0 9 15 * MON", { tz: "UTC", year: 2026 });
  assert.ok(orTrap.calendarTraps.some((t) => t.type === "DOM_DOW_OR_TRAP"));
});

// 7. Repo Scanner across GitHub Actions, K8s CronJob, Crontab, vercel.json
test("scans repo containing GitHub Actions, K8s CronJob, crontab, and vercel.json", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cron-chaos-scan-"));
  try {
    fs.mkdirSync(path.join(tmpDir, ".github", "workflows"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "k8s"), { recursive: true });

    fs.writeFileSync(
      path.join(tmpDir, ".github", "workflows", "nightly.yml"),
      `name: Nightly Smoke
on:
  schedule:
    - cron: '0 0 * * *'
    - cron: '0 0 31 * *'
jobs:
  run:
    runs-on: ubuntu-latest
    steps: []
`,
    );

    fs.writeFileSync(
      path.join(tmpDir, "k8s", "billing-cronjob.yaml"),
      `apiVersion: batch/v1
kind: CronJob
metadata:
  name: billing-close
  namespace: prod
spec:
  schedule: "30 2 * * *"
  timeZone: "America/New_York"
  concurrencyPolicy: Allow
  jobTemplate: {}
`,
    );

    fs.writeFileSync(
      path.join(tmpDir, "crontab"),
      `# Production cron
TZ=America/New_York
30 1 * * * /usr/local/bin/reconcile.sh
@hourly /usr/local/bin/healthcheck.sh
`,
    );

    fs.writeFileSync(
      path.join(tmpDir, "vercel.json"),
      JSON.stringify({
        crons: [{ path: "/api/cron/digest", schedule: "0 0 * * *" }],
      }),
    );

    const report = scanRepository(tmpDir, { year: 2026 });
    assert.equal(report.jobCount, 6);
    assert.equal(report.scheduleFilesMatched.length, 4);

    const sources = new Set(report.jobs.map((j) => j.source));
    assert.ok(sources.has("github-actions"));
    assert.ok(sources.has("kubernetes-cronjob"));
    assert.ok(sources.has("crontab"));
    assert.ok(sources.has("vercel-json"));

    const k8sJob = report.jobs.find((j) => j.source === "kubernetes-cronjob");
    assert.equal(k8sJob.tz, "America/New_York");
    assert.ok(k8sJob.hazards.some((h) => h.type === "SKIPPED_RUN"));
    assert.ok(k8sJob.hazards.some((h) => h.type === "K8S_CONCURRENCY_ALLOW"));

    const cronDstJob = report.jobs.find((j) => j.source === "crontab" && j.expression === "30 1 * * *");
    assert.equal(cronDstJob.tz, "America/New_York");
    assert.ok(cronDstJob.hazards.some((h) => h.type === "DUPLICATE_RUN"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// 8. Self-Overlap & Thundering-Herd Simulator + Stagger Recommendation
test("detects self-overlap and thundering-herd pileups and suggests staggered offsets", () => {
  const jobs = [
    { name: "slow-poller", expression: "*/5 * * * *", tz: "UTC", durationMin: 8 },
    { name: "midnight-1", expression: "0 0 * * *", tz: "UTC", durationMin: 5 },
    { name: "midnight-2", expression: "0 0 * * *", tz: "UTC", durationMin: 5 },
    { name: "midnight-3", expression: "0 0 * * *", tz: "UTC", durationMin: 5 },
    { name: "midnight-4", expression: "0 0 * * *", tz: "UTC", durationMin: 5 },
    { name: "midnight-5", expression: "0 0 * * *", tz: "UTC", durationMin: 5 },
    { name: "midnight-6", expression: "0 0 * * *", tz: "UTC", durationMin: 5 },
  ];

  const sim = simulateSchedule(jobs, { start: "2026-01-15T00:00:00Z", hours: 24, herdThreshold: 3 });
  assert.equal(sim.selfOverlaps.length, 1);
  assert.equal(sim.selfOverlaps[0].jobName, "slow-poller");
  assert.equal(sim.selfOverlaps[0].maxOverlapMin, 3);

  assert.ok(sim.thunderingHerds.length >= 1);
  assert.equal(sim.peakSimultaneousStarts, 7); // 6 midnight jobs + slow-poller at 00:00

  const stagger = suggestStagger(jobs, { start: "2026-01-15T00:00:00Z", hours: 24, herdThreshold: 3 });
  assert.ok(stagger.recommendations.length >= 5);
  assert.ok(stagger.after.peakSimultaneousStarts < stagger.before.peakSimultaneousStarts);
  assert.equal(stagger.after.thunderingHerdCount, 0);
});

// 9. HTML Timeline Report + inline <script> JS syntax verification via new Function
test("generates self-contained HTML report with SVG Gantt, sparkbar, and syntax-valid inline JS", () => {
  const jobs = [
    { name: "job-a", expression: "0 * * * *", tz: "UTC", durationMin: 10 },
    { name: "job-b", expression: "0 * * * *", tz: "UTC", durationMin: 10 },
    { name: "job-c", expression: "0 * * * *", tz: "UTC", durationMin: 10 },
    { name: "self-ov", expression: "*/10 * * * *", tz: "UTC", durationMin: 15 },
  ];
  const sim = simulateSchedule(jobs, { start: "2026-01-15T00:00:00Z", hours: 24 });
  const stagger = suggestStagger(jobs, { start: "2026-01-15T00:00:00Z", hours: 24 });
  const html = generateHtmlReport({
    title: "Test Audit",
    jobs,
    hazards: sim.hazards,
    simulation: sim,
    stagger,
  });

  assert.ok(html.includes("<!doctype html>"));
  assert.ok(html.includes('class="gantt-svg"'));
  assert.ok(html.includes('class="sparkbar-svg"'));
  assert.ok(!html.includes("https://cdn"), "Report must not depend on external CDNs");

  // Extract inline <script> and verify strict JS syntax via new Function
  const scriptMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(scriptMatches.length >= 1, "Expected inline <script> tag");
  for (const m of scriptMatches) {
    assert.doesNotThrow(() => new Function(m[1]), "Inline HTML script must be valid JS");
  }
});

// 10. CLI commands & exit codes
test("CLI explain, dst-audit, simulate, and scan work with expected exit codes", () => {
  const explainOut = execFileSync(process.execPath, [CLI, "explain", "*/15 9-17 * * 1-5", "--tz", "UTC", "--next", "3", "--json"], {
    encoding: "utf8",
  });
  const explainJson = JSON.parse(explainOut);
  assert.equal(explainJson.english, "Every 15 minutes, between 09:00 and 17:59, Monday through Friday");
  assert.equal(explainJson.next.length, 3);

  // dst-audit with --fail-on-hazard must exit with code 2 on DST ghost run
  let exitCode = 0;
  try {
    execFileSync(process.execPath, [CLI, "dst-audit", "30 2 * * *", "--tz", "America/New_York", "--year", "2026", "--fail-on-hazard"], {
      encoding: "utf8",
    });
  } catch (err) {
    exitCode = err.status;
  }
  assert.equal(exitCode, 2);

  // dst-audit on clean UTC expression exits 0 even with --fail-on-hazard
  const cleanOut = execFileSync(process.execPath, [CLI, "dst-audit", "15 4 * * *", "--tz", "UTC", "--year", "2026", "--fail-on-hazard", "--json"], {
    encoding: "utf8",
  });
  assert.equal(JSON.parse(cleanOut).hasHazards, false);

  // simulate with --stagger and --html
  const tmpHtml = path.join(os.tmpdir(), `cron-chaos-report-${Date.now()}.html`);
  try {
    const simOut = execFileSync(process.execPath, [CLI, "simulate", "examples/jobs.json", "--hours", "24", "--stagger", "--html", tmpHtml, "--json"], {
      encoding: "utf8",
    });
    const simJson = JSON.parse(simOut);
    assert.ok(simJson.stagger.peakStartsReduction > 0);
    assert.ok(fs.existsSync(tmpHtml));
  } finally {
    if (fs.existsSync(tmpHtml)) fs.unlinkSync(tmpHtml);
  }
});

console.log(`\nResults: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
