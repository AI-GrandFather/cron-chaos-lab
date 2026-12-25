/**
 * Zero-dependency 5-field & 6-field cron expression parser.
 * Supports Vixie cron syntax, named months/weekdays, ranges, steps, lists, and @macros.
 */

export const MACROS = Object.freeze({
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *",
});

export const MONTH_NAMES = Object.freeze([
  "",
  "JAN", "FEB", "MAR", "APR", "MAY", "JUN",
  "JUL", "AUG", "SEP", "OCT", "NOV", "DEC",
]);

export const DOW_NAMES = Object.freeze([
  "SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT",
]);

const MONTH_MAP = Object.freeze({
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
  JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
});

const DOW_MAP = Object.freeze({
  SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6,
});

const FIELD_SPECS = Object.freeze({
  second: { name: "second", min: 0, max: 59, names: null },
  minute: { name: "minute", min: 0, max: 59, names: null },
  hour:   { name: "hour",   min: 0, max: 23, names: null },
  dom:    { name: "day-of-month", min: 1, max: 31, names: null },
  month:  { name: "month",  min: 1, max: 12, names: MONTH_MAP },
  dow:    { name: "day-of-week", min: 0, max: 7, names: DOW_MAP, wrapSevenToZero: true },
});

export class CronSyntaxError extends Error {
  /**
   * @param {string} message
   * @param {{ expression: string, field?: string, token?: string }} details
   */
  constructor(message, details) {
    super(message);
    this.name = "CronSyntaxError";
    this.expression = details.expression;
    this.field = details.field ?? null;
    this.token = details.token ?? null;
  }
}

/**
 * Parse a single scalar value (number or named alias) for a field.
 */
function parseAtom(raw, spec, expression) {
  const upper = raw.toUpperCase();
  if (spec.names && Object.prototype.hasOwnProperty.call(spec.names, upper)) {
    return spec.names[upper];
  }
  if (!/^\d+$/.test(raw)) {
    throw new CronSyntaxError(
      `Invalid ${spec.name} value "${raw}" in expression "${expression}"`,
      { expression, field: spec.name, token: raw },
    );
  }
  const num = Number(raw);
  if (num < spec.min || num > spec.max) {
    throw new CronSyntaxError(
      `${spec.name} value ${num} out of bounds (${spec.min}-${spec.max}) in expression "${expression}"`,
      { expression, field: spec.name, token: raw },
    );
  }
  return num;
}

/**
 * Parse a single cron field into a sorted array of unique integer values and metadata.
 */
function parseField(fieldStr, spec, expression) {
  if (!fieldStr || fieldStr.trim() === "") {
    throw new CronSyntaxError(`Empty ${spec.name} field in expression "${expression}"`, {
      expression,
      field: spec.name,
      token: fieldStr,
    });
  }

  const values = new Set();
  const parts = fieldStr.split(",");

  for (const part of parts) {
    if (part === "") {
      throw new CronSyntaxError(
        `Empty list item in ${spec.name} field "${fieldStr}"`,
        { expression, field: spec.name, token: fieldStr },
      );
    }

    const slashParts = part.split("/");
    if (slashParts.length > 2) {
      throw new CronSyntaxError(
        `Too many "/" step separators in ${spec.name} token "${part}"`,
        { expression, field: spec.name, token: part },
      );
    }

    const base = slashParts[0];
    let step = 1;
    if (slashParts.length === 2) {
      const stepStr = slashParts[1];
      if (!/^\d+$/.test(stepStr)) {
        throw new CronSyntaxError(
          `Invalid step "${stepStr}" in ${spec.name} token "${part}"`,
          { expression, field: spec.name, token: part },
        );
      }
      step = Number(stepStr);
      if (step < 1) {
        throw new CronSyntaxError(
          `Step must be >= 1 in ${spec.name} token "${part}"`,
          { expression, field: spec.name, token: part },
        );
      }
    }

    const effectiveMax = spec.wrapSevenToZero ? 6 : spec.max;
    let start;
    let end;

    if (base === "*") {
      start = spec.min;
      end = effectiveMax;
    } else if (base.includes("-")) {
      const rangeParts = base.split("-");
      if (rangeParts.length !== 2 || rangeParts[0] === "" || rangeParts[1] === "") {
        throw new CronSyntaxError(
          `Invalid range "${base}" in ${spec.name} field`,
          { expression, field: spec.name, token: part },
        );
      }
      start = parseAtom(rangeParts[0], spec, expression);
      end = parseAtom(rangeParts[1], spec, expression);

      // Handle Sunday as 7 on range end (e.g. 5-7 or FRI-7) or wrap-around 7-0
      if (spec.wrapSevenToZero) {
        if (start === 7 && end === 7) {
          start = 0;
          end = 0;
        } else if (start === 7) {
          start = 0;
        }
        // Keep end === 7 as 7 during iteration so 5-7 yields 5, 6, 0 (FRI, SAT, SUN)
      }

      if (start > end) {
        throw new CronSyntaxError(
          `Range start (${start}) exceeds end (${end}) in ${spec.name} token "${part}"`,
          { expression, field: spec.name, token: part },
        );
      }
    } else {
      const val = parseAtom(base, spec, expression);
      if (slashParts.length === 2) {
        // Vixie cron: "5/15" means from 5 through max every 15
        start = spec.wrapSevenToZero && val === 7 ? 0 : val;
        end = effectiveMax;
      } else {
        start = val;
        end = val;
      }
    }

    for (let v = start; v <= end; v += step) {
      const normalized = spec.wrapSevenToZero && v === 7 ? 0 : v;
      values.add(normalized);
    }
  }

  const sorted = Array.from(values).sort((a, b) => a - b);
  return {
    raw: fieldStr,
    values: sorted,
    set: new Set(sorted),
    isWildcard: fieldStr === "*",
  };
}

/**
 * Normalize macro or whitespace in a cron expression.
 * @param {string} expression
 * @returns {{ normalized: string, macro: string | null }}
 */
export function normalizeCron(expression) {
  if (typeof expression !== "string") {
    throw new CronSyntaxError("Cron expression must be a string", {
      expression: String(expression),
    });
  }
  const trimmed = expression.trim().replace(/\s+/g, " ");
  if (!trimmed) {
    throw new CronSyntaxError("Cron expression cannot be empty", {
      expression,
    });
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("@")) {
    if (!Object.prototype.hasOwnProperty.call(MACROS, lower)) {
      const supported = Object.keys(MACROS).join(", ");
      throw new CronSyntaxError(
        `Unknown cron macro "${trimmed}". Supported macros: ${supported}`,
        { expression, token: trimmed },
      );
    }
    return { normalized: MACROS[lower], macro: lower };
  }
  return { normalized: trimmed, macro: null };
}

/**
 * Parse a 5-field or 6-field (seconds) cron expression.
 * @param {string} expression
 */
export function parseCron(expression) {
  const { normalized, macro } = normalizeCron(expression);
  const tokens = normalized.split(" ");

  if (tokens.length !== 5 && tokens.length !== 6) {
    throw new CronSyntaxError(
      `Expected 5 fields (min hour dom month dow) or 6 fields (sec min hour dom month dow), got ${tokens.length} in "${expression}"`,
      { expression, token: normalized },
    );
  }

  const hasSeconds = tokens.length === 6;
  const [secTok, minTok, hourTok, domTok, monthTok, dowTok] = hasSeconds
    ? tokens
    : ["0", ...tokens];

  const second = parseField(secTok, FIELD_SPECS.second, expression);
  const minute = parseField(minTok, FIELD_SPECS.minute, expression);
  const hour = parseField(hourTok, FIELD_SPECS.hour, expression);
  const dom = parseField(domTok, FIELD_SPECS.dom, expression);
  const month = parseField(monthTok, FIELD_SPECS.month, expression);
  const dow = parseField(dowTok, FIELD_SPECS.dow, expression);

  return {
    expression: expression.trim(),
    normalized,
    macro,
    hasSeconds,
    fields: { second, minute, hour, dom, month, dow },
    // Standard Vixie cron: if both dom and dow are non-wildcard, EITHER matching triggers a run.
    domDowOrSemantics: !dom.isWildcard && !dow.isWildcard,
  };
}

/**
 * Check if wall-clock components match a parsed cron expression.
 * @param {ReturnType<typeof parseCron>} parsed
 * @param {{ second?: number, minute: number, hour: number, day: number, month: number, weekday: number }} parts
 */
export function matchesCron(parsed, parts) {
  const { second, minute, hour, dom, month, dow } = parsed.fields;
  const sec = parts.second ?? 0;
  if (!second.set.has(sec)) return false;
  if (!minute.set.has(parts.minute)) return false;
  if (!hour.set.has(parts.hour)) return false;
  if (!month.set.has(parts.month)) return false;

  if (parsed.domDowOrSemantics) {
    return dom.set.has(parts.day) || dow.set.has(parts.weekday);
  }
  return dom.set.has(parts.day) && dow.set.has(parts.weekday);
}

/**
 * Check if a date (month, day, weekday) matches a parsed cron's date fields.
 */
export function matchesDate(parsed, monthVal, dayVal, weekdayVal) {
  const { dom, month, dow } = parsed.fields;
  if (!month.set.has(monthVal)) return false;
  if (parsed.domDowOrSemantics) {
    return dom.set.has(dayVal) || dow.set.has(weekdayVal);
  }
  return dom.set.has(dayVal) && dow.set.has(weekdayVal);
}
