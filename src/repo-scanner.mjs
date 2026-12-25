/**
 * Zero-dependency recursive repository schedule scanner.
 * Extracts cron jobs from:
 *   - GitHub Actions (.github/workflows/*.yml / *.yaml)
 *   - Kubernetes CronJob manifests (kind: CronJob)
 *   - Standard crontab / *.cron / cron.d/* files (with TZ= / CRON_TZ=)
 *   - vercel.json (crons[])
 */

import fs from "node:fs";
import path from "node:path";
import { parseCron, MACROS } from "./parser.mjs";
import { toEnglish } from "./english.mjs";
import { auditDstAndCalendar } from "./tz-engine.mjs";

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  ".cache",
  "vendor",
  "target",
]);

function stripYamlScalar(val) {
  let s = val.trim();
  // Remove inline comment outside quotes
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
    return s.slice(1, -1).trim();
  }
  const hashIdx = s.indexOf(" #");
  if (hashIdx !== -1) s = s.slice(0, hashIdx).trim();
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

function walkFiles(rootDir) {
  const results = [];
  function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        walk(fullPath);
      } else if (entry.isFile()) {
        results.push(fullPath);
      }
    }
  }
  walk(rootDir);
  return results;
}

/**
 * Parse GitHub Actions workflow YAML for on.schedule[].cron entries.
 */
function parseGithubWorkflow(content, relPath) {
  const jobs = [];
  const lines = content.split(/\r?\n/);
  let workflowName = path.basename(relPath);
  let inSchedule = false;
  let scheduleIndent = -1;
  let hasConcurrency = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const indent = line.length - line.trimStart().length;

    if (indent === 0 && /^name\s*:/.test(trimmed)) {
      workflowName = stripYamlScalar(trimmed.replace(/^name\s*:/, ""));
    }
    if (/^concurrency\s*:/.test(trimmed)) {
      hasConcurrency = true;
    }

    if (/^schedule\s*:/.test(trimmed)) {
      inSchedule = true;
      scheduleIndent = indent;
      continue;
    }

    if (inSchedule) {
      if (indent <= scheduleIndent && !trimmed.startsWith("-")) {
        inSchedule = false;
        continue;
      }
      const cronMatch = trimmed.match(/^-?\s*cron\s*:\s*(.+)$/);
      if (cronMatch) {
        const expr = stripYamlScalar(cronMatch[1]);
        jobs.push({
          id: `gha:${relPath}:${i + 1}`,
          name: workflowName,
          source: "github-actions",
          file: relPath,
          line: i + 1,
          expression: expr,
          tz: "UTC",
          durationMin: 2,
          metadata: {
            hasConcurrency,
          },
        });
      }
    }
  }

  return jobs;
}

/**
 * Parse Kubernetes CronJob manifests (supports multi-document YAML separated by ---).
 */
function parseK8sCronJobs(content, relPath) {
  const jobs = [];
  if (!/kind\s*:\s*['"]?CronJob['"]?/.test(content)) return jobs;

  const lines = content.split(/\r?\n/);
  // Split into documents while preserving starting line numbers
  const docs = [];
  let current = { startLine: 1, lines: [] };
  for (let i = 0; i < lines.length; i++) {
    if (/^---\s*$/.test(lines[i])) {
      if (current.lines.length > 0) docs.push(current);
      current = { startLine: i + 2, lines: [] };
    } else {
      current.lines.push(lines[i]);
    }
  }
  if (current.lines.length > 0) docs.push(current);

  for (const doc of docs) {
    const text = doc.lines.join("\n");
    if (!/kind\s*:\s*['"]?CronJob['"]?/.test(text)) continue;

    let name = path.basename(relPath);
    let namespace = "default";
    let schedule = null;
    let scheduleLine = doc.startLine;
    let timeZone = "UTC";
    let explicitTimeZone = false;
    let concurrencyPolicy = "Allow";
    let suspend = false;
    let section = null;

    for (let i = 0; i < doc.lines.length; i++) {
      const line = doc.lines[i];
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const indent = line.length - line.trimStart().length;

      if (indent === 0) {
        if (/^metadata\s*:/.test(trimmed)) section = "metadata";
        else if (/^spec\s*:/.test(trimmed)) section = "spec";
        else section = null;
        continue;
      }

      if (section === "metadata" && indent <= 4) {
        const nameMatch = trimmed.match(/^name\s*:\s*(.+)$/);
        if (nameMatch) name = stripYamlScalar(nameMatch[1]);
        const nsMatch = trimmed.match(/^namespace\s*:\s*(.+)$/);
        if (nsMatch) namespace = stripYamlScalar(nsMatch[1]);
      }

      if (section === "spec" && indent <= 4) {
        const schedMatch = trimmed.match(/^schedule\s*:\s*(.+)$/);
        if (schedMatch) {
          schedule = stripYamlScalar(schedMatch[1]);
          scheduleLine = doc.startLine + i;
        }
        const tzMatch = trimmed.match(/^timeZone\s*:\s*(.+)$/);
        if (tzMatch) {
          timeZone = stripYamlScalar(tzMatch[1]);
          explicitTimeZone = true;
        }
        const concMatch = trimmed.match(/^concurrencyPolicy\s*:\s*(.+)$/);
        if (concMatch) {
          concurrencyPolicy = stripYamlScalar(concMatch[1]);
        }
        const suspMatch = trimmed.match(/^suspend\s*:\s*(.+)$/);
        if (suspMatch) {
          suspend = stripYamlScalar(suspMatch[1]).toLowerCase() === "true";
        }
      }
    }

    if (schedule) {
      jobs.push({
        id: `k8s:${namespace}/${name}`,
        name: `${namespace}/${name}`,
        source: "kubernetes-cronjob",
        file: relPath,
        line: scheduleLine,
        expression: schedule,
        tz: timeZone,
        durationMin: 3,
        metadata: {
          namespace,
          explicitTimeZone,
          concurrencyPolicy,
          suspend,
        },
      });
    }
  }

  return jobs;
}

/**
 * Parse standard crontab / *.cron files including TZ= and CRON_TZ= directives.
 */
function parseCrontabFile(content, relPath) {
  const jobs = [];
  const lines = content.split(/\r?\n/);
  let currentTz = "UTC";

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    // Environment variable assignment (e.g. TZ=America/New_York or CRON_TZ="Europe/London")
    const envMatch = trimmed.match(/^([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/);
    if (envMatch) {
      const [, key, rawVal] = envMatch;
      if (key === "TZ" || key === "CRON_TZ") {
        const cleaned = stripYamlScalar(rawVal);
        if (cleaned) currentTz = cleaned;
      }
      continue;
    }

    const tokens = trimmed.split(/\s+/);
    let expr = null;
    let command = "";

    if (tokens[0].startsWith("@") && Object.prototype.hasOwnProperty.call(MACROS, tokens[0].toLowerCase())) {
      expr = tokens[0];
      command = tokens.slice(1).join(" ");
    } else if (tokens.length >= 6) {
      expr = tokens.slice(0, 5).join(" ");
      command = tokens.slice(5).join(" ");
    } else {
      continue;
    }

    jobs.push({
      id: `crontab:${relPath}:${i + 1}`,
      name: command ? command.slice(0, 48) : `${path.basename(relPath)}:${i + 1}`,
      source: "crontab",
      file: relPath,
      line: i + 1,
      expression: expr,
      tz: currentTz,
      durationMin: 2,
      metadata: {
        command,
      },
    });
  }

  return jobs;
}

/**
 * Parse vercel.json crons[] array.
 */
function parseVercelJson(content, relPath) {
  const jobs = [];
  let data;
  try {
    data = JSON.parse(content);
  } catch {
    return jobs;
  }
  if (!data || !Array.isArray(data.crons)) return jobs;

  for (let i = 0; i < data.crons.length; i++) {
    const entry = data.crons[i];
    if (!entry || typeof entry.schedule !== "string") continue;
    jobs.push({
      id: `vercel:${entry.path ?? i}`,
      name: entry.path ?? `vercel-cron-${i + 1}`,
      source: "vercel-json",
      file: relPath,
      line: 1,
      expression: entry.schedule.trim(),
      tz: "UTC",
      durationMin: 1,
      metadata: {
        path: entry.path ?? null,
      },
    });
  }

  return jobs;
}

function isCrontabFile(relPath) {
  const base = path.basename(relPath).toLowerCase();
  const normalized = relPath.replace(/\\/g, "/").toLowerCase();
  return (
    base === "crontab" ||
    base.startsWith("crontab.") ||
    base.endsWith(".cron") ||
    base.endsWith(".crontab") ||
    normalized.includes("/cron.d/")
  );
}

/**
 * Recursively scan a directory for scheduled cron jobs and audit each one.
 * @param {string} targetDir
 * @param {{ year?: number }} [options]
 */
export function scanRepository(targetDir, options = {}) {
  const rootDir = path.resolve(targetDir);
  const year = options.year ?? new Date().getUTCFullYear();
  const files = walkFiles(rootDir);
  const rawJobs = [];
  const scannedFiles = new Set();

  for (const fullPath of files) {
    const relPath = path.relative(rootDir, fullPath).replace(/\\/g, "/");
    const lower = relPath.toLowerCase();
    const base = path.basename(lower);

    let extracted = [];
    if (lower.startsWith(".github/workflows/") && (lower.endsWith(".yml") || lower.endsWith(".yaml"))) {
      const content = fs.readFileSync(fullPath, "utf8");
      extracted = parseGithubWorkflow(content, relPath);
      if (extracted.length > 0) scannedFiles.add(relPath);
    } else if (base === "vercel.json") {
      const content = fs.readFileSync(fullPath, "utf8");
      extracted = parseVercelJson(content, relPath);
      if (extracted.length > 0) scannedFiles.add(relPath);
    } else if (isCrontabFile(relPath)) {
      const content = fs.readFileSync(fullPath, "utf8");
      extracted = parseCrontabFile(content, relPath);
      if (extracted.length > 0) scannedFiles.add(relPath);
    } else if (lower.endsWith(".yml") || lower.endsWith(".yaml")) {
      const content = fs.readFileSync(fullPath, "utf8");
      if (content.includes("CronJob")) {
        extracted = parseK8sCronJobs(content, relPath);
        if (extracted.length > 0) scannedFiles.add(relPath);
      }
    }

    for (const job of extracted) {
      rawJobs.push(job);
    }
  }

  // Enrich every discovered job with parsed cron, English translation, and DST/calendar audit
  const jobs = rawJobs.map((job) => {
    try {
      const parsed = parseCron(job.expression);
      const english = toEnglish(parsed);
      const audit = auditDstAndCalendar(parsed, { tz: job.tz, year });
      const extraHazards = [];

      if (job.source === "kubernetes-cronjob" && job.metadata?.concurrencyPolicy === "Allow") {
        extraHazards.push({
          type: "K8S_CONCURRENCY_ALLOW",
          severity: "LOW",
          message: `Kubernetes CronJob "${job.name}" uses concurrencyPolicy: Allow — overlapping pods can pile up if runs exceed interval.`,
        });
      }

      return {
        ...job,
        valid: true,
        error: null,
        normalized: parsed.normalized,
        english,
        audit,
        hazards: [...audit.hazards, ...extraHazards],
      };
    } catch (err) {
      return {
        ...job,
        valid: false,
        error: err.message,
        normalized: null,
        english: null,
        audit: null,
        hazards: [
          {
            type: "SYNTAX_ERROR",
            severity: "HIGH",
            message: err.message,
          },
        ],
      };
    }
  });

  const totalHazards = jobs.reduce((acc, j) => acc + j.hazards.length, 0);

  return {
    rootDir,
    year,
    filesScanned: files.length,
    scheduleFilesMatched: Array.from(scannedFiles).sort(),
    jobCount: jobs.length,
    totalHazards,
    jobs,
  };
}
