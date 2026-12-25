/**
 * Exact IANA Timezone & DST Simulation Engine built solely on Intl.DateTimeFormat.
 * Zero external dependencies.
 */

import { parseCron, matchesCron, matchesDate } from "./parser.mjs";

const WEEKDAY_MAP = Object.freeze({
  Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
});

const FORMATTER_CACHE = new Map();

function pad2(n) {
  return String(n).padStart(2, "0");
}

/**
 * Validate an IANA timezone identifier (e.g. "America/New_York", "Asia/Karachi", "UTC").
 * Throws a descriptive RangeError if invalid.
 */
export function validateTimeZone(timeZone) {
  if (typeof timeZone !== "string" || !timeZone.trim()) {
    throw new RangeError(`Invalid IANA timezone: "${timeZone}"`);
  }
  try {
    getFormatter(timeZone);
    return timeZone;
  } catch {
    throw new RangeError(
      `Unknown IANA timezone "${timeZone}". Use a valid identifier like "UTC", "America/New_York", "Europe/London", or "Asia/Karachi".`,
    );
  }
}

function getFormatter(timeZone) {
  let fmt = FORMATTER_CACHE.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    FORMATTER_CACHE.set(timeZone, fmt);
  }
  return fmt;
}

/**
 * Extract exact local wall-clock parts for a UTC timestamp in the given IANA timezone.
 */
export function getZonedParts(utcMs, timeZone = "UTC") {
  const fmt = getFormatter(timeZone);
  const parts = fmt.formatToParts(new Date(utcMs));
  let year = 0;
  let month = 0;
  let day = 0;
  let weekday = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;

  for (const p of parts) {
    switch (p.type) {
      case "year": year = Number(p.value); break;
      case "month": month = Number(p.value); break;
      case "day": day = Number(p.value); break;
      case "weekday": weekday = WEEKDAY_MAP[p.value] ?? 0; break;
      case "hour": hour = Number(p.value) % 24; break;
      case "minute": minute = Number(p.value); break;
      case "second": second = Number(p.value); break;
    }
  }

  return { year, month, day, weekday, hour, minute, second };
}

/**
 * Exact UTC offset in minutes at utcMs in timeZone (e.g. -300 for EST, +300 for Asia/Karachi).
 */
export function getOffsetMinutes(utcMs, timeZone = "UTC") {
  const p = getZonedParts(utcMs, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const roundedUtc = Math.floor(utcMs / 1000) * 1000;
  return Math.round((asUtc - roundedUtc) / 60_000);
}

/**
 * Format an offset in minutes as "+05:00" or "-04:00".
 */
export function formatOffset(offsetMinutes) {
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `${sign}${pad2(h)}:${pad2(m)}`;
}

/**
 * Format local parts + offset as ISO-8601 string with offset.
 */
export function formatZonedIso(parts, offsetMinutes) {
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}T${pad2(parts.hour)}:${pad2(parts.minute)}:${pad2(parts.second)}${formatOffset(offsetMinutes)}`;
}

/**
 * Format a UTC phantom timestamp (where UTC fields represent local wall-clock fields).
 */
function formatWallClockFromUtc(phantomMs) {
  const d = new Date(phantomMs);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    weekday: d.getUTCDay(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
    dateStr: `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`,
    timeStr: `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`,
    hhmm: `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`,
  };
}

/**
 * Find every UTC-offset (DST) transition in a calendar year for an IANA timezone.
 * Uses 6-hour coarse scan + binary search to exact second.
 */
export function findDstTransitions(year, timeZone = "UTC") {
  validateTimeZone(timeZone);
  const transitions = [];
  const startMs = Date.UTC(year, 0, 1, 0, 0, 0) - 24 * 3600_000;
  const endMs = Date.UTC(year + 1, 0, 1, 0, 0, 0) + 24 * 3600_000;
  const stepMs = 6 * 3600_000;

  let prevMs = startMs;
  let prevOffset = getOffsetMinutes(prevMs, timeZone);

  for (let curMs = startMs + stepMs; curMs <= endMs; curMs += stepMs) {
    const curOffset = getOffsetMinutes(curMs, timeZone);
    if (curOffset !== prevOffset) {
      // Binary search exact transition second in (prevMs, curMs]
      let lo = prevMs;
      let hi = curMs;
      while (hi - lo > 1000) {
        const mid = Math.floor((lo + hi) / 2000) * 1000;
        if (mid === lo) break;
        const midOffset = getOffsetMinutes(mid, timeZone);
        if (midOffset === prevOffset) {
          lo = mid;
        } else {
          hi = mid;
        }
      }

      const transitionUtcMs = hi;
      const beforeOffset = prevOffset;
      const afterOffset = getOffsetMinutes(transitionUtcMs, timeZone);
      const deltaMinutes = afterOffset - beforeOffset;
      const localAfter = getZonedParts(transitionUtcMs, timeZone);

      if (localAfter.year === year) {
        const kind = deltaMinutes > 0 ? "SPRING_FORWARD" : "FALL_BACK";
        const windowStartPhantom =
          kind === "SPRING_FORWARD"
            ? transitionUtcMs + beforeOffset * 60_000
            : transitionUtcMs + afterOffset * 60_000;
        const windowEndPhantom =
          kind === "SPRING_FORWARD"
            ? transitionUtcMs + afterOffset * 60_000
            : transitionUtcMs + beforeOffset * 60_000;

        transitions.push({
          kind,
          transitionUtcMs,
          transitionUtcIso: new Date(transitionUtcMs).toISOString(),
          beforeOffsetMinutes: beforeOffset,
          afterOffsetMinutes: afterOffset,
          beforeOffset: formatOffset(beforeOffset),
          afterOffset: formatOffset(afterOffset),
          deltaMinutes,
          windowStartPhantom,
          windowEndPhantom,
          windowStartLocal: formatWallClockFromUtc(windowStartPhantom),
          windowEndLocal: formatWallClockFromUtc(windowEndPhantom),
        });
      }
    }
    prevMs = curMs;
    prevOffset = curOffset;
  }

  return transitions;
}

/**
 * Compute exact next N occurrences of a cron expression in any IANA timezone.
 * @param {string | ReturnType<typeof parseCron>} exprOrParsed
 * @param {{ tz?: string, count?: number, from?: Date | number | string, maxYears?: number }} [options]
 */
export function nextOccurrences(exprOrParsed, options = {}) {
  const parsed = typeof exprOrParsed === "string" ? parseCron(exprOrParsed) : exprOrParsed;
  const tz = validateTimeZone(options.tz ?? "UTC");
  const count = options.count ?? 10;
  const maxYears = options.maxYears ?? 8;

  const fromDate = options.from ? new Date(options.from) : new Date();
  if (Number.isNaN(fromDate.getTime())) {
    throw new RangeError(`Invalid start date: ${options.from}`);
  }

  // Start strictly after fromDate, aligned to second (6-field) or minute (5-field)
  const unitMs = parsed.hasSeconds ? 1000 : 60_000;
  let cursorMs = Math.floor(fromDate.getTime() / unitMs) * unitMs + unitMs;
  const limitMs = fromDate.getTime() + maxYears * 366 * 24 * 3600_000;

  const results = [];

  while (results.length < count && cursorMs <= limitMs) {
    const p = getZonedParts(cursorMs, tz);

    if (!matchesDate(parsed, p.month, p.day, p.weekday)) {
      // Safe jump towards next local midnight while never skipping over a DST transition
      const secLeftToday = (23 - p.hour) * 3600 + (59 - p.minute) * 60 + (60 - p.second);
      const jumpSec = secLeftToday > 7200 ? secLeftToday - 7200 : Math.max(60, secLeftToday > 3600 ? 1800 : 60);
      cursorMs += Math.floor(jumpSec / (unitMs / 1000)) * unitMs || unitMs;
      continue;
    }

    if (!parsed.fields.hour.set.has(p.hour)) {
      const secLeftHour = (59 - p.minute) * 60 + (60 - p.second);
      // Cap jump at 30 minutes so we never skip half-hour DST shifts
      const jumpSec = Math.min(1800, secLeftHour);
      cursorMs += Math.max(unitMs, Math.floor(jumpSec / (unitMs / 1000)) * unitMs);
      continue;
    }

    if (!parsed.fields.minute.set.has(p.minute)) {
      const secLeftMin = 60 - p.second;
      cursorMs += parsed.hasSeconds ? secLeftMin * 1000 : 60_000;
      continue;
    }

    if (matchesCron(parsed, p)) {
      const offsetMinutes = getOffsetMinutes(cursorMs, tz);
      // Detect if this exact wall-clock minute also occurs an hour earlier or later (fall-back ambiguity)
      const prevHourOffset = getOffsetMinutes(cursorMs - 3600_000, tz);
      const nextHourOffset = getOffsetMinutes(cursorMs + 3600_000, tz);
      let ambiguous = null;
      if (prevHourOffset > offsetMinutes) {
        const earlier = getZonedParts(cursorMs - (prevHourOffset - offsetMinutes) * 60_000, tz);
        if (earlier.hour === p.hour && earlier.minute === p.minute && earlier.day === p.day) {
          ambiguous = "second-pass";
        }
      } else if (nextHourOffset < offsetMinutes) {
        const later = getZonedParts(cursorMs + (offsetMinutes - nextHourOffset) * 60_000, tz);
        if (later.hour === p.hour && later.minute === p.minute && later.day === p.day) {
          ambiguous = "first-pass";
        }
      }

      results.push({
        utcMs: cursorMs,
        utcIso: new Date(cursorMs).toISOString(),
        localIso: formatZonedIso(p, offsetMinutes),
        offset: formatOffset(offsetMinutes),
        offsetMinutes,
        parts: p,
        ambiguous,
      });
    }

    cursorMs += unitMs;
  }

  return results;
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Audit a cron expression across a full calendar year in an IANA timezone for:
 * 1. Skipped / Ghost runs during Spring Forward DST transitions
 * 2. Duplicate / Ambiguous runs during Fall Back DST transitions
 * 3. Day-of-Month calendar traps (day 29/30/31, leap-year Feb 29)
 * 4. Vixie DOM+DOW OR-logic trap
 */
export function auditDstAndCalendar(exprOrParsed, options = {}) {
  const parsed = typeof exprOrParsed === "string" ? parseCron(exprOrParsed) : exprOrParsed;
  const tz = validateTimeZone(options.tz ?? "UTC");
  const year = options.year ?? new Date().getUTCFullYear();

  const transitions = findDstTransitions(year, tz);
  const skippedRuns = [];
  const duplicateRuns = [];
  const calendarTraps = [];
  const hazards = [];

  const stepMs = parsed.hasSeconds ? 1000 : 60_000;

  for (const tr of transitions) {
    if (tr.kind === "SPRING_FORWARD") {
      const matchedWallTimes = [];
      for (let w = tr.windowStartPhantom; w < tr.windowEndPhantom; w += stepMs) {
        const parts = formatWallClockFromUtc(w);
        if (matchesCron(parsed, parts)) {
          matchedWallTimes.push(parts);
        }
      }

      if (matchedWallTimes.length > 0) {
        const entry = {
          type: "SKIPPED_RUN",
          severity: "HIGH",
          date: tr.windowStartLocal.dateStr,
          timeZone: tz,
          gapStart: tr.windowStartLocal.hhmm,
          gapEnd: tr.windowEndLocal.hhmm,
          transitionUtcIso: tr.transitionUtcIso,
          count: matchedWallTimes.length,
          sampleTimes: matchedWallTimes.slice(0, 5).map((t) => (parsed.hasSeconds ? t.timeStr : t.hhmm)),
          message: `Spring Forward in ${tz} on ${tr.windowStartLocal.dateStr} skips ${tr.windowStartLocal.hhmm}–${tr.windowEndLocal.hhmm} (${tr.beforeOffset} → ${tr.afterOffset}): ${matchedWallTimes.length} scheduled run(s) silently ghosted (e.g. ${matchedWallTimes[0].hhmm}).`,
        };
        skippedRuns.push(entry);
        hazards.push(entry);
      }
    } else if (tr.kind === "FALL_BACK") {
      const matchedWallTimes = [];
      for (let w = tr.windowStartPhantom; w < tr.windowEndPhantom; w += stepMs) {
        const parts = formatWallClockFromUtc(w);
        if (matchesCron(parsed, parts)) {
          const firstUtcMs = w - tr.beforeOffsetMinutes * 60_000;
          const secondUtcMs = w - tr.afterOffsetMinutes * 60_000;
          matchedWallTimes.push({
            wallTime: parsed.hasSeconds ? parts.timeStr : parts.hhmm,
            firstUtcIso: new Date(firstUtcMs).toISOString(),
            secondUtcIso: new Date(secondUtcMs).toISOString(),
          });
        }
      }

      if (matchedWallTimes.length > 0) {
        const entry = {
          type: "DUPLICATE_RUN",
          severity: "HIGH",
          date: tr.windowStartLocal.dateStr,
          timeZone: tz,
          overlapStart: tr.windowStartLocal.hhmm,
          overlapEnd: tr.windowEndLocal.hhmm,
          transitionUtcIso: tr.transitionUtcIso,
          count: matchedWallTimes.length,
          samples: matchedWallTimes.slice(0, 5),
          message: `Fall Back in ${tz} on ${tr.windowStartLocal.dateStr} repeats ${tr.windowStartLocal.hhmm}–${tr.windowEndLocal.hhmm} (${tr.beforeOffset} → ${tr.afterOffset}): ${matchedWallTimes.length} run(s) fire TWICE (e.g. ${matchedWallTimes[0].wallTime} at ${matchedWallTimes[0].firstUtcIso} and ${matchedWallTimes[0].secondUtcIso}).`,
        };
        duplicateRuns.push(entry);
        hazards.push(entry);
      }
    }
  }

  // Day-of-Month calendar traps (29, 30, 31)
  if (!parsed.fields.dom.isWildcard) {
    const domVals = parsed.fields.dom.values;
    const monthVals = parsed.fields.month.values;

    // Check Feb 29 leap-year trap specifically
    if (monthVals.length === 1 && monthVals[0] === 2 && domVals.every((d) => d >= 29)) {
      const firesThisYear = domVals.includes(29) && isLeapYear(year);
      const trap = {
        type: "DOM_TRAP",
        severity: "HIGH",
        subtype: "LEAP_YEAR",
        year,
        firesInYear: firesThisYear ? 1 : 0,
        message: domVals.includes(29)
          ? `Leap-year trap: Feb 29 only exists every 4 years (${year} is ${isLeapYear(year) ? "a leap year" : "NOT a leap year — 0 runs in " + year}).`
          : `Impossible date trap: February never has day ${domVals.join(", ")} — this schedule will NEVER fire.`,
      };
      calendarTraps.push(trap);
      hazards.push(trap);
    } else {
      const highDays = domVals.filter((d) => d >= 29);
      if (highDays.length > 0) {
        const skippedMonths = [];
        const firingMonths = [];
        for (const m of monthVals) {
          const maxD = daysInMonth(year, m);
          const anyFits = domVals.some((d) => d <= maxD);
          if (!anyFits) {
            skippedMonths.push(m);
          } else {
            firingMonths.push(m);
          }
        }

        if (skippedMonths.length > 0) {
          const monthNames = ["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
          const trap = {
            type: "DOM_TRAP",
            severity: firingMonths.length === 0 ? "HIGH" : "MEDIUM",
            subtype: "SHORT_MONTHS",
            year,
            days: highDays,
            firingMonthsCount: firingMonths.length,
            skippedMonths: skippedMonths.map((m) => monthNames[m]),
            message: `Day-of-Month trap: day ${highDays.join("/")} only fires in ${firingMonths.length} of ${monthVals.length} selected month(s) in ${year}; skipped in ${skippedMonths.map((m) => monthNames[m]).join(", ")}.`,
          };
          calendarTraps.push(trap);
          hazards.push(trap);
        }
      }
    }
  }

  // Vixie cron DOM + DOW OR-logic trap
  if (parsed.domDowOrSemantics) {
    const trap = {
      type: "DOM_DOW_OR_TRAP",
      severity: "MEDIUM",
      message: `Vixie cron OR-semantics trap: both day-of-month ("${parsed.fields.dom.raw}") and day-of-week ("${parsed.fields.dow.raw}") are restricted — cron fires when EITHER matches, not both.`,
    };
    calendarTraps.push(trap);
    hazards.push(trap);
  }

  return {
    expression: parsed.expression,
    normalized: parsed.normalized,
    timeZone: tz,
    year,
    observesDst: transitions.length > 0,
    transitions: transitions.map((t) => ({
      kind: t.kind,
      date: t.windowStartLocal.dateStr,
      transitionUtcIso: t.transitionUtcIso,
      beforeOffset: t.beforeOffset,
      afterOffset: t.afterOffset,
      deltaMinutes: t.deltaMinutes,
      window: `${t.windowStartLocal.hhmm}–${t.windowEndLocal.hhmm}`,
    })),
    skippedRuns,
    duplicateRuns,
    calendarTraps,
    hazards,
    hasHazards: hazards.length > 0,
  };
}
