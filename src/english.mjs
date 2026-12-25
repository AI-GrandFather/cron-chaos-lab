/**
 * Crisp human-English translator for 5-field and 6-field cron expressions.
 */

import { parseCron } from "./parser.mjs";

const FULL_MONTHS = [
  "",
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const FULL_DAYS = [
  "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
];

function pad2(n) {
  return String(n).padStart(2, "0");
}

function ordinal(n) {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1: return `${n}st`;
    case 2: return `${n}nd`;
    case 3: return `${n}rd`;
    default: return `${n}th`;
  }
}

function joinList(items) {
  if (items.length === 0) return "";
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

function isContiguous(arr) {
  if (arr.length < 2) return false;
  for (let i = 1; i < arr.length; i++) {
    if (arr[i] !== arr[i - 1] + 1) return false;
  }
  return true;
}

function detectUniformStep(arr, minVal, maxVal) {
  if (arr.length < 2) return null;
  const step = arr[1] - arr[0];
  if (step <= 1) return null;
  for (let i = 2; i < arr.length; i++) {
    if (arr[i] - arr[i - 1] !== step) return null;
  }
  // Must span to near the end of the domain
  if (arr[0] === minVal && arr[arr.length - 1] + step > maxVal) {
    return step;
  }
  return null;
}

function describeHours(hourField) {
  if (hourField.isWildcard) return null;
  const vals = hourField.values;
  const step = detectUniformStep(vals, 0, 23);
  if (step) {
    return `every ${step} hours`;
  }
  if (vals.length === 1) {
    return `at ${pad2(vals[0])}:00`;
  }
  if (isContiguous(vals) && vals.length >= 2) {
    return `between ${pad2(vals[0])}:00 and ${pad2(vals[vals.length - 1])}:59`;
  }
  return `at hours ${joinList(vals.map((h) => `${pad2(h)}:00`))}`;
}

function describeTime(parsed) {
  const { second, minute, hour } = parsed.fields;
  const hasSeconds = parsed.hasSeconds;

  // Special case: exact time(s) like "30 2 * * *" or "0 9,17 * * *"
  if (!hasSeconds && !minute.isWildcard && !hour.isWildcard) {
    const minStep = detectUniformStep(minute.values, 0, 59);
    if (!minStep && minute.values.length === 1 && hour.values.length <= 4 && !isContiguous(hour.values)) {
      const times = hour.values.map((h) => `${pad2(h)}:${pad2(minute.values[0])}`);
      return `At ${joinList(times)}`;
    }
    if (!minStep && hour.values.length === 1 && minute.values.length <= 4) {
      const times = minute.values.map((m) => `${pad2(hour.values[0])}:${pad2(m)}`);
      return `At ${joinList(times)}`;
    }
  }

  const parts = [];

  if (hasSeconds) {
    if (second.isWildcard) {
      parts.push("Every second");
    } else {
      const secStep = detectUniformStep(second.values, 0, 59);
      if (secStep) {
        parts.push(`Every ${secStep} seconds`);
      } else if (!(second.values.length === 1 && second.values[0] === 0)) {
        parts.push(`At second ${joinList(second.values.map(String))}`);
      }
    }
  }

  if (minute.isWildcard) {
    if (!hasSeconds || (second.values.length === 1 && second.values[0] === 0)) {
      parts.push("Every minute");
    }
  } else {
    const minStep = detectUniformStep(minute.values, 0, 59);
    if (minStep) {
      parts.push(`Every ${minStep} minutes`);
    } else if (minute.values.length === 1 && hour.isWildcard) {
      parts.push(
        minute.values[0] === 0
          ? "Every hour, on the hour"
          : `Every hour, at minute :${pad2(minute.values[0])}`,
      );
    } else if (isContiguous(minute.values) && minute.values.length >= 3) {
      parts.push(`Every minute from :${pad2(minute.values[0])} through :${pad2(minute.values[minute.values.length - 1])}`);
    } else {
      parts.push(`At minute ${joinList(minute.values.map((m) => `:${pad2(m)}`))}`);
    }
  }

  const hourDesc = describeHours(hour);
  if (hourDesc) {
    // Avoid awkward "At minute :00, at 09:00"
    if (minute.values.length === 1 && hour.values.length === 1) {
      const base = `At ${pad2(hour.values[0])}:${pad2(minute.values[0])}`;
      if (hasSeconds && !(second.values.length === 1 && second.values[0] === 0)) {
        return `${parts[0]}, ${base.toLowerCase()}`;
      }
      return base;
    }
    if (minute.values.length === 1 && minute.values[0] === 0 && hourDesc.startsWith("every ")) {
      parts.length = 0;
      parts.push(hourDesc.charAt(0).toUpperCase() + hourDesc.slice(1));
    } else {
      parts.push(hourDesc);
    }
  }

  return parts.join(", ");
}

function describeDom(domField) {
  if (domField.isWildcard) return null;
  const vals = domField.values;
  const step = detectUniformStep(vals, 1, 31);
  if (step) return `every ${step} days`;
  if (vals.length === 1) return `on the ${ordinal(vals[0])} of the month`;
  if (isContiguous(vals) && vals.length >= 3) {
    return `on days ${vals[0]} through ${vals[vals.length - 1]} of the month`;
  }
  return `on the ${joinList(vals.map(ordinal))} of the month`;
}

function describeDow(dowField) {
  if (dowField.isWildcard) return null;
  const vals = dowField.values;
  const key = vals.join(",");
  if (key === "1,2,3,4,5") return "Monday through Friday";
  if (key === "0,6") return "on Saturday and Sunday";
  if (vals.length === 1) return `on ${FULL_DAYS[vals[0]]}`;
  if (isContiguous(vals) && vals.length >= 3) {
    return `${FULL_DAYS[vals[0]]} through ${FULL_DAYS[vals[vals.length - 1]]}`;
  }
  return `on ${joinList(vals.map((d) => FULL_DAYS[d]))}`;
}

function describeMonth(monthField) {
  if (monthField.isWildcard) return null;
  const vals = monthField.values;
  const step = detectUniformStep(vals, 1, 12);
  if (step) return `every ${step} months`;
  if (vals.length === 1) return `in ${FULL_MONTHS[vals[0]]}`;
  if (isContiguous(vals) && vals.length >= 3) {
    return `${FULL_MONTHS[vals[0]]} through ${FULL_MONTHS[vals[vals.length - 1]]}`;
  }
  return `in ${joinList(vals.map((m) => FULL_MONTHS[m]))}`;
}

/**
 * Translate a cron expression (string or parsed object) into concise human English.
 * @param {string | ReturnType<typeof parseCron>} exprOrParsed
 * @returns {string}
 */
export function toEnglish(exprOrParsed) {
  const parsed = typeof exprOrParsed === "string" ? parseCron(exprOrParsed) : exprOrParsed;
  const { dom, month, dow } = parsed.fields;

  const segments = [describeTime(parsed)];

  const domDesc = describeDom(dom);
  const dowDesc = describeDow(dow);
  const monthDesc = describeMonth(month);

  if (domDesc && dowDesc) {
    segments.push(`${domDesc}, or ${dowDesc}`);
  } else if (domDesc) {
    segments.push(domDesc);
  } else if (dowDesc) {
    segments.push(dowDesc);
  }

  if (monthDesc) {
    segments.push(monthDesc);
  }

  const sentence = segments.filter(Boolean).join(", ");
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}
