/**
 * Overlap & Thundering-Herd Collision Simulator + Stagger Optimizer.
 */

import { parseCron } from "./parser.mjs";
import { nextOccurrences } from "./tz-engine.mjs";

function pad2(n) {
  return String(n).padStart(2, "0");
}

function getDefaultWindowStart() {
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0);
}

/**
 * Simulate a set of cron jobs over a UTC window to detect self-overlaps,
 * thundering-herd pileups, and peak concurrency.
 *
 * @param {Array<{ id?: string, name: string, expression: string, tz?: string, durationMin?: number, source?: string }>} jobs
 * @param {{ start?: Date | number | string, hours?: number, herdThreshold?: number, defaultDurationMin?: number }} [options]
 */
export function simulateSchedule(jobs, options = {}) {
  const hours = Math.max(1, options.hours ?? 24);
  const herdThreshold = Math.max(2, options.herdThreshold ?? 3);
  const defaultDurationMin = Math.max(0.1, options.defaultDurationMin ?? 1);
  const startMs = options.start !== undefined
    ? new Date(options.start).getTime()
    : getDefaultWindowStart();
  const totalMinutes = Math.round(hours * 60);
  const endMs = startMs + totalMinutes * 60_000;

  const jobTimelines = [];
  const startsByMinute = new Map();
  const concurrency = new Uint32Array(totalMinutes);
  const selfOverlaps = [];

  for (let idx = 0; idx < jobs.length; idx++) {
    const raw = jobs[idx];
    const id = raw.id ?? `job-${idx + 1}`;
    const name = raw.name ?? id;
    const tz = raw.tz ?? "UTC";
    const durationMin = Math.max(0.1, Number(raw.durationMin ?? defaultDurationMin));

    let parsed;
    try {
      parsed = parseCron(raw.expression);
    } catch {
      continue;
    }

    // Cap per-job runs in the window (at most 1 per minute for 5-field, or 2000 for 6-field)
    const maxRuns = Math.min(2000, totalMinutes + 5);
    const occurrences = nextOccurrences(parsed, {
      tz,
      from: new Date(startMs - 1000),
      count: maxRuns,
      maxYears: 2,
    });

    const runs = [];
    for (const occ of occurrences) {
      if (occ.utcMs >= endMs) break;
      if (occ.utcMs < startMs) continue;

      const startMin = (occ.utcMs - startMs) / 60_000;
      const endMin = Math.min(totalMinutes, startMin + durationMin);
      const minuteBucket = Math.floor(startMin);

      runs.push({
        utcMs: occ.utcMs,
        utcIso: occ.utcIso,
        localIso: occ.localIso,
        startMin,
        endMin,
        durationMin,
        selfOverlap: false,
      });

      if (!startsByMinute.has(minuteBucket)) {
        startsByMinute.set(minuteBucket, []);
      }
      startsByMinute.get(minuteBucket).push({ id, name, expression: raw.expression, tz, utcIso: occ.utcIso });

      // Mark active concurrency minutes
      const activeStart = Math.max(0, Math.floor(startMin));
      const activeEnd = Math.min(totalMinutes, Math.ceil(startMin + durationMin));
      for (let m = activeStart; m < activeEnd; m++) {
        concurrency[m] += 1;
      }
    }

    // Detect self-overlap between consecutive runs of the same job
    let overlapCount = 0;
    let maxOverlapMin = 0;
    let minIntervalMin = Infinity;
    for (let i = 0; i < runs.length - 1; i++) {
      const intervalMin = (runs[i + 1].utcMs - runs[i].utcMs) / 60_000;
      if (intervalMin < minIntervalMin) minIntervalMin = intervalMin;
      const overlap = runs[i].durationMin - intervalMin;
      if (overlap > 0.001) {
        overlapCount += 1;
        runs[i].selfOverlap = true;
        runs[i + 1].selfOverlap = true;
        if (overlap > maxOverlapMin) maxOverlapMin = overlap;
      }
    }

    if (overlapCount > 0) {
      selfOverlaps.push({
        type: "SELF_OVERLAP",
        severity: "HIGH",
        jobId: id,
        jobName: name,
        expression: raw.expression,
        tz,
        durationMin,
        intervalMin: Number(minIntervalMin.toFixed(2)),
        overlapCount,
        maxOverlapMin: Number(maxOverlapMin.toFixed(2)),
        message: `Self-overlap on "${name}" (${raw.expression}): runs take ${durationMin}m but fire every ${Number(minIntervalMin.toFixed(2))}m (${overlapCount} overlapping execution(s), up to ${Number(maxOverlapMin.toFixed(2))}m overlap).`,
      });
    }

    jobTimelines.push({
      id,
      name,
      expression: raw.expression,
      normalized: parsed.normalized,
      tz,
      source: raw.source ?? "custom",
      durationMin,
      runCount: runs.length,
      hasSelfOverlap: overlapCount > 0,
      runs,
    });
  }

  // Detect thundering-herd pileups
  const thunderingHerds = [];
  let peakSimultaneousStarts = 0;
  let peakStartsMinute = 0;

  for (const [minuteOffset, starters] of Array.from(startsByMinute.entries()).sort((a, b) => a[0] - b[0])) {
    if (starters.length > peakSimultaneousStarts) {
      peakSimultaneousStarts = starters.length;
      peakStartsMinute = minuteOffset;
    }
    if (starters.length >= herdThreshold) {
      const utcMs = startMs + minuteOffset * 60_000;
      const hh = Math.floor((minuteOffset % 1440) / 60);
      const mm = minuteOffset % 60;
      thunderingHerds.push({
        type: "THUNDERING_HERD",
        severity: starters.length >= 5 ? "HIGH" : "MEDIUM",
        minuteOffset,
        timeLabel: `${pad2(hh)}:${pad2(mm)} UTC`,
        utcIso: new Date(utcMs).toISOString(),
        count: starters.length,
        jobs: starters.map((s) => s.name),
        message: `Thundering-herd pileup at ${pad2(hh)}:${pad2(mm)} UTC (${new Date(utcMs).toISOString()}): ${starters.length} jobs launch simultaneously (${starters.map((s) => s.name).join(", ")}).`,
      });
    }
  }

  // Concurrency summary
  let peakConcurrency = 0;
  let peakConcurrencyMinute = 0;
  let sumConcurrency = 0;
  for (let m = 0; m < totalMinutes; m++) {
    const c = concurrency[m];
    sumConcurrency += c;
    if (c > peakConcurrency) {
      peakConcurrency = c;
      peakConcurrencyMinute = m;
    }
  }

  const hazards = [...selfOverlaps, ...thunderingHerds];

  return {
    windowStartIso: new Date(startMs).toISOString(),
    windowEndIso: new Date(endMs).toISOString(),
    hours,
    totalMinutes,
    herdThreshold,
    jobCount: jobTimelines.length,
    totalRuns: jobTimelines.reduce((acc, j) => acc + j.runCount, 0),
    peakSimultaneousStarts,
    peakStartsTime: `${pad2(Math.floor((peakStartsMinute % 1440) / 60))}:${pad2(peakStartsMinute % 60)} UTC`,
    peakConcurrency,
    peakConcurrencyTime: `${pad2(Math.floor((peakConcurrencyMinute % 1440) / 60))}:${pad2(peakConcurrencyMinute % 60)} UTC`,
    avgConcurrency: Number((sumConcurrency / totalMinutes).toFixed(2)),
    concurrencySeries: Array.from(concurrency),
    selfOverlaps,
    thunderingHerds,
    hazards,
    jobTimelines,
  };
}

/**
 * Detect uniform step in a minute array (e.g. [0, 15, 30, 45] -> step 15).
 */
function detectMinuteStep(values) {
  if (values.length < 2) return null;
  const step = values[1] - values[0];
  if (step <= 1 || 60 % step !== 0) return null;
  for (let i = 2; i < values.length; i++) {
    if (values[i] - values[i - 1] !== step) return null;
  }
  return values.length === 60 / step ? step : null;
}

/**
 * Recommend staggered minute offsets to break up thundering-herd collisions
 * while preserving each job's execution frequency.
 *
 * @param {Array<{ id?: string, name: string, expression: string, tz?: string, durationMin?: number }>} jobs
 * @param {{ start?: Date | number | string, hours?: number, herdThreshold?: number, defaultDurationMin?: number }} [options]
 */
export function suggestStagger(jobs, options = {}) {
  const before = simulateSchedule(jobs, options);

  // Track minute load (0..59) to greedily pick quietest offsets
  const minuteLoad = new Array(60).fill(0);
  const hotMinutes = new Set([0, 15, 30, 45]);

  // First pass: count fixed jobs that cannot be staggered cleanly
  const staggeredJobs = [];
  const recommendations = [];

  // Prefer spreading across non-boundary prime-spaced offsets
  const preferredOrder = [];
  for (let m = 1; m < 60; m++) {
    if (!hotMinutes.has(m)) preferredOrder.push(m);
  }
  for (const m of [15, 30, 45, 0]) preferredOrder.push(m);

  // Identify which jobs are involved in herds or firing at hot boundary minutes
  const herdJobNames = new Set();
  for (const h of before.thunderingHerds) {
    for (const jn of h.jobs) herdJobNames.add(jn);
  }

  let keptFirstHot = false;

  for (let idx = 0; idx < jobs.length; idx++) {
    const job = jobs[idx];
    const name = job.name ?? job.id ?? `job-${idx + 1}`;

    let parsed;
    try {
      parsed = parseCron(job.expression);
    } catch {
      staggeredJobs.push({ ...job });
      continue;
    }

    // Only stagger 5-field jobs
    if (parsed.hasSeconds) {
      staggeredJobs.push({ ...job });
      continue;
    }

    const tokens = parsed.normalized.split(" ");
    const minVals = parsed.fields.minute.values;
    const isHerdMember = herdJobNames.has(name);
    const firesOnHotMinute = minVals.some((m) => hotMinutes.has(m));

    if (!isHerdMember && !firesOnHotMinute) {
      for (const m of minVals) minuteLoad[m] += 1;
      staggeredJobs.push({ ...job });
      continue;
    }

    // Keep the very first job on its original schedule if it's a single-minute job and load is 0
    if (!keptFirstHot && minVals.length === 1 && minuteLoad[minVals[0]] === 0) {
      keptFirstHot = true;
      minuteLoad[minVals[0]] += 1;
      staggeredJobs.push({ ...job });
      continue;
    }

    let suggestedExpr = job.expression;
    let reason = null;

    if (minVals.length === 1) {
      // Single minute (hourly/daily/weekly): pick least-loaded minute in preferredOrder
      let bestMin = preferredOrder[0];
      let bestScore = Infinity;
      for (const candidate of preferredOrder) {
        // Penalize adjacent minutes too so runs spread evenly
        const prev = minuteLoad[(candidate + 59) % 60];
        const next = minuteLoad[(candidate + 1) % 60];
        const score = minuteLoad[candidate] * 10 + prev + next;
        if (score < bestScore) {
          bestScore = score;
          bestMin = candidate;
        }
      }
      minuteLoad[bestMin] += 1;
      if (bestMin !== minVals[0]) {
        const nextTokens = [String(bestMin), ...tokens.slice(1)];
        suggestedExpr = nextTokens.join(" ");
        reason = `Shifted minute :${pad2(minVals[0])} → :${pad2(bestMin)} to avoid simultaneous launches`;
      }
    } else {
      const step = detectMinuteStep(minVals);
      if (step && step >= 3) {
        // Pick phase offset in [1..step-1] with lowest combined load across all phase slots
        let bestPhase = 0;
        let bestLoad = Infinity;
        for (let phase = 0; phase < step; phase++) {
          let load = 0;
          for (let m = phase; m < 60; m += step) {
            load += minuteLoad[m] * 10 + (hotMinutes.has(m) ? 2 : 0);
          }
          if (load < bestLoad) {
            bestLoad = load;
            bestPhase = phase;
          }
        }
        const shiftedMins = [];
        for (let m = bestPhase; m < 60; m += step) {
          shiftedMins.push(m);
          minuteLoad[m] += 1;
        }
        if (bestPhase !== minVals[0]) {
          const minField = shiftedMins.length <= 6
            ? shiftedMins.join(",")
            : `${bestPhase}-59/${step}`;
          const nextTokens = [minField, ...tokens.slice(1)];
          suggestedExpr = nextTokens.join(" ");
          reason = `Phase-shifted every-${step}m cadence by +${bestPhase}m (${minField})`;
        }
      } else {
        for (const m of minVals) minuteLoad[m] += 1;
      }
    }

    staggeredJobs.push({ ...job, expression: suggestedExpr });
    if (suggestedExpr !== job.expression && reason) {
      recommendations.push({
        jobId: job.id ?? `job-${idx + 1}`,
        jobName: name,
        original: job.expression,
        suggested: suggestedExpr,
        tz: job.tz ?? "UTC",
        reason,
      });
    }
  }

  const after = simulateSchedule(staggeredJobs, options);

  return {
    recommendations,
    before: {
      peakSimultaneousStarts: before.peakSimultaneousStarts,
      peakConcurrency: before.peakConcurrency,
      thunderingHerdCount: before.thunderingHerds.length,
    },
    after: {
      peakSimultaneousStarts: after.peakSimultaneousStarts,
      peakConcurrency: after.peakConcurrency,
      thunderingHerdCount: after.thunderingHerds.length,
    },
    peakStartsReduction: before.peakSimultaneousStarts - after.peakSimultaneousStarts,
    peakConcurrencyReduction: before.peakConcurrency - after.peakConcurrency,
    staggeredJobs,
  };
}
