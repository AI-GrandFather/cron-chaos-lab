/**
 * Self-contained interactive HTML Timeline & Audit Report Generator.
 * Zero external CDNs, inline SVG 24-hour Gantt timeline & peak-concurrency sparkbar.
 */

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

/**
 * Render an inline SVG 24-hour Gantt timeline for all simulated jobs.
 */
function renderGanttSvg(sim) {
  const jobs = sim.jobTimelines ?? [];
  const labelWidth = 210;
  const chartWidth = 860;
  const rightPad = 20;
  const totalWidth = labelWidth + chartWidth + rightPad;
  const rowHeight = 28;
  const headerHeight = 32;
  const totalHeight = headerHeight + Math.max(1, jobs.length) * rowHeight + 16;
  const totalMinutes = sim.totalMinutes || 1440;
  const herdMinutes = new Set((sim.thunderingHerds ?? []).map((h) => h.minuteOffset));

  const lines = [];
  lines.push(`<svg class="gantt-svg" viewBox="0 0 ${totalWidth} ${totalHeight}" role="img" aria-label="24-hour cron Gantt timeline">`);

  // Hourly vertical gridlines
  const hourStep = sim.hours <= 24 ? 2 : Math.max(2, Math.ceil(sim.hours / 12));
  for (let h = 0; h <= sim.hours; h += hourStep) {
    const x = labelWidth + (h / sim.hours) * chartWidth;
    lines.push(`<line x1="${x.toFixed(1)}" y1="${headerHeight - 6}" x2="${x.toFixed(1)}" y2="${totalHeight - 8}" stroke="#1e293b" stroke-width="1" />`);
    lines.push(`<text x="${x.toFixed(1)}" y="18" fill="#94a3b8" font-size="11" text-anchor="middle" font-family="ui-monospace, monospace">${pad2(h % 24)}:00</text>`);
  }

  // Highlight thundering-herd vertical bands
  for (const h of sim.thunderingHerds ?? []) {
    const x = labelWidth + (h.minuteOffset / totalMinutes) * chartWidth;
    lines.push(`<rect x="${(x - 1.5).toFixed(1)}" y="${headerHeight}" width="3" height="${totalHeight - headerHeight - 8}" fill="rgba(245, 158, 11, 0.25)" />`);
  }

  if (jobs.length === 0) {
    lines.push(`<text x="${totalWidth / 2}" y="${headerHeight + 20}" fill="#64748b" font-size="13" text-anchor="middle">No scheduled runs in this window.</text>`);
  } else {
    jobs.forEach((job, idx) => {
      const y = headerHeight + idx * rowHeight;
      if (idx % 2 === 1) {
        lines.push(`<rect x="0" y="${y}" width="${totalWidth}" height="${rowHeight}" fill="rgba(15, 23, 42, 0.45)" />`);
      }
      const shortName = job.name.length > 26 ? job.name.slice(0, 25) + "…" : job.name;
      lines.push(`<text x="10" y="${y + 18}" fill="#e2e8f0" font-size="12" font-family="ui-monospace, monospace">${escapeHtml(shortName)}</text>`);

      // Draw run bars (downsample visual rects only if > 240 runs for one job)
      const stride = job.runs.length > 240 ? Math.ceil(job.runs.length / 240) : 1;
      for (let r = 0; r < job.runs.length; r += stride) {
        const run = job.runs[r];
        const x = labelWidth + (run.startMin / totalMinutes) * chartWidth;
        const rawW = (run.durationMin / totalMinutes) * chartWidth;
        const w = Math.max(2.5, rawW);
        const isHerd = herdMinutes.has(Math.floor(run.startMin));
        const fill = run.selfOverlap ? "#ef4444" : isHerd ? "#f59e0b" : "#38bdf8";
        const tip = `${job.name} | ${job.expression} (${job.tz}) | ${run.utcIso} | ${job.durationMin}m`;
        lines.push(
          `<rect class="run-bar" x="${x.toFixed(1)}" y="${y + 6}" width="${w.toFixed(1)}" height="${rowHeight - 12}" rx="2" fill="${fill}" data-tip="${escapeHtml(tip)}" />`,
        );
      }
    });
  }

  lines.push("</svg>");
  return lines.join("\n");
}

/**
 * Render an inline SVG peak-concurrency sparkbar over the simulation window.
 */
function renderSparkbarSvg(sim) {
  const series = sim.concurrencySeries ?? [];
  const buckets = 96;
  const width = 1090;
  const height = 110;
  const padLeft = 40;
  const padBottom = 22;
  const plotW = width - padLeft - 16;
  const plotH = height - padBottom - 16;

  const bucketMax = new Array(buckets).fill(0);
  if (series.length > 0) {
    const perBucket = series.length / buckets;
    for (let b = 0; b < buckets; b++) {
      const s = Math.floor(b * perBucket);
      const e = Math.max(s + 1, Math.floor((b + 1) * perBucket));
      let m = 0;
      for (let i = s; i < e && i < series.length; i++) {
        if (series[i] > m) m = series[i];
      }
      bucketMax[b] = m;
    }
  }

  const maxVal = Math.max(1, sim.peakConcurrency ?? 1, ...bucketMax);
  const barW = plotW / buckets;

  const lines = [];
  lines.push(`<svg class="sparkbar-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Peak concurrency sparkbar">`);
  lines.push(`<line x1="${padLeft}" y1="${16 + plotH}" x2="${padLeft + plotW}" y2="${16 + plotH}" stroke="#334155" stroke-width="1" />`);
  lines.push(`<text x="${padLeft - 6}" y="22" fill="#94a3b8" font-size="10" text-anchor="end" font-family="ui-monospace, monospace">${maxVal}</text>`);
  lines.push(`<text x="${padLeft - 6}" y="${16 + plotH}" fill="#94a3b8" font-size="10" text-anchor="end" font-family="ui-monospace, monospace">0</text>`);

  for (let b = 0; b < buckets; b++) {
    const v = bucketMax[b];
    const h = (v / maxVal) * plotH;
    const x = padLeft + b * barW;
    const y = 16 + plotH - h;
    const fill = v >= (sim.herdThreshold ?? 3) ? "#f59e0b" : "#38bdf8";
    lines.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(1, barW - 1.5).toFixed(1)}" height="${Math.max(1, h).toFixed(1)}" rx="1" fill="${fill}" />`);
  }

  lines.push(`<text x="${padLeft}" y="${height - 5}" fill="#64748b" font-size="10" font-family="ui-monospace, monospace">00:00 UTC</text>`);
  lines.push(`<text x="${padLeft + plotW / 2}" y="${height - 5}" fill="#64748b" font-size="10" text-anchor="middle" font-family="ui-monospace, monospace">${Math.round((sim.hours ?? 24) / 2)}h</text>`);
  lines.push(`<text x="${padLeft + plotW}" y="${height - 5}" fill="#64748b" font-size="10" text-anchor="end" font-family="ui-monospace, monospace">${sim.hours ?? 24}:00 UTC</text>`);
  lines.push("</svg>");
  return lines.join("\n");
}

/**
 * Generate a complete, self-contained HTML audit & Gantt timeline report.
 * @param {{ title?: string, generatedAt?: string, jobs?: any[], hazards?: any[], simulation: any, stagger?: any }} data
 */
export function generateHtmlReport(data) {
  const title = data.title ?? "cron-chaos-lab — Schedule Audit & Gantt Timeline";
  const generatedAt = data.generatedAt ?? new Date().toISOString();
  const sim = data.simulation;
  const stagger = data.stagger ?? null;
  const hazards = data.hazards ?? [];
  const jobs = data.jobs ?? [];

  const ganttSvg = renderGanttSvg(sim);
  const sparkbarSvg = renderSparkbarSvg(sim);

  const hazardRows = hazards.length === 0
    ? `<tr><td colspan="4" class="empty">No DST, calendar, overlap, or thundering-herd hazards detected.</td></tr>`
    : hazards.map((h) => `
      <tr class="hazard-row" data-severity="${escapeHtml(h.severity ?? "MEDIUM")}" data-type="${escapeHtml(h.type ?? "HAZARD")}">
        <td><span class="badge badge-${escapeHtml((h.severity ?? "MEDIUM").toLowerCase())}">${escapeHtml(h.severity ?? "MEDIUM")}</span></td>
        <td><code>${escapeHtml(h.type ?? "HAZARD")}</code></td>
        <td>${escapeHtml(h.jobName ?? h.source ?? "schedule")}</td>
        <td>${escapeHtml(h.message ?? "")}</td>
      </tr>`).join("\n");

  const staggerRows = !stagger || stagger.recommendations.length === 0
    ? `<tr><td colspan="5" class="empty">No stagger adjustments required — launch times are already well distributed.</td></tr>`
    : stagger.recommendations.map((r) => `
      <tr>
        <td>${escapeHtml(r.jobName)}</td>
        <td><code>${escapeHtml(r.original)}</code></td>
        <td><code class="suggested">${escapeHtml(r.suggested)}</code></td>
        <td>${escapeHtml(r.reason)}</td>
        <td><button type="button" class="copy-btn" data-copy="${escapeHtml(r.suggested)}">Copy</button></td>
      </tr>`).join("\n");

  const inlineScript = `
(function() {
  var tip = document.getElementById("gantt-tooltip");
  var bars = document.querySelectorAll(".run-bar");
  for (var i = 0; i < bars.length; i++) {
    bars[i].addEventListener("mouseenter", function(ev) {
      if (!tip) return;
      tip.textContent = ev.target.getAttribute("data-tip") || "";
      tip.style.display = "block";
    });
    bars[i].addEventListener("mousemove", function(ev) {
      if (!tip) return;
      tip.style.left = (ev.clientX + 12) + "px";
      tip.style.top = (ev.clientY + 12) + "px";
    });
    bars[i].addEventListener("mouseleave", function() {
      if (!tip) return;
      tip.style.display = "none";
    });
  }

  var filterBtns = document.querySelectorAll(".filter-btn");
  var rows = document.querySelectorAll(".hazard-row");
  for (var j = 0; j < filterBtns.length; j++) {
    filterBtns[j].addEventListener("click", function(ev) {
      var sev = ev.target.getAttribute("data-filter");
      for (var k = 0; k < filterBtns.length; k++) {
        filterBtns[k].classList.remove("active");
      }
      ev.target.classList.add("active");
      for (var r = 0; r < rows.length; r++) {
        var rowSev = rows[r].getAttribute("data-severity");
        rows[r].style.display = (sev === "ALL" || rowSev === sev) ? "" : "none";
      }
    });
  }

  var copyBtns = document.querySelectorAll(".copy-btn");
  for (var c = 0; c < copyBtns.length; c++) {
    copyBtns[c].addEventListener("click", function(ev) {
      var val = ev.target.getAttribute("data-copy") || "";
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(val);
      }
      ev.target.textContent = "Copied";
      setTimeout(function() { ev.target.textContent = "Copy"; }, 1200);
    });
  }
})();
`.trim();

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0b1120; color: #e2e8f0; line-height: 1.5; }
  .wrap { max-width: 1160px; margin: 0 auto; padding: 28px 20px 64px; }
  header { display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: 12px; border-bottom: 1px solid #1e293b; padding-bottom: 16px; margin-bottom: 24px; }
  h1 { margin: 0; font-size: 1.45rem; letter-spacing: -0.02em; }
  .meta { color: #94a3b8; font-size: 0.85rem; font-family: ui-monospace, monospace; }
  .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 14px; margin-bottom: 26px; }
  .kpi { background: #111827; border: 1px solid #1e293b; border-radius: 10px; padding: 14px 16px; }
  .kpi-label { color: #94a3b8; font-size: 0.78rem; text-transform: uppercase; letter-spacing: 0.05em; }
  .kpi-value { font-size: 1.65rem; font-weight: 700; margin-top: 4px; font-family: ui-monospace, monospace; }
  .kpi-sub { color: #64748b; font-size: 0.78rem; margin-top: 2px; }
  .card { background: #111827; border: 1px solid #1e293b; border-radius: 12px; padding: 18px 20px; margin-bottom: 22px; overflow-x: auto; }
  .card h2 { margin: 0 0 12px; font-size: 1.05rem; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; }
  .legend { display: flex; gap: 14px; font-size: 0.78rem; color: #94a3b8; font-weight: 400; }
  .dot { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 5px; vertical-align: middle; }
  svg { width: 100%; height: auto; display: block; }
  .run-bar { cursor: pointer; }
  .run-bar:hover { opacity: 0.85; stroke: #f8fafc; stroke-width: 1; }
  table { width: 100%; border-collapse: collapse; font-size: 0.88rem; }
  th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid #1e293b; vertical-align: top; }
  th { color: #94a3b8; font-size: 0.76rem; text-transform: uppercase; letter-spacing: 0.05em; }
  code { background: #0f172a; border: 1px solid #1e293b; padding: 2px 6px; border-radius: 4px; font-family: ui-monospace, monospace; font-size: 0.84rem; }
  code.suggested { border-color: #0ea5e9; color: #38bdf8; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 0.72rem; font-weight: 700; letter-spacing: 0.04em; }
  .badge-high { background: rgba(239, 68, 68, 0.18); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.35); }
  .badge-medium { background: rgba(245, 158, 11, 0.18); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.35); }
  .badge-low { background: rgba(56, 189, 248, 0.15); color: #38bdf8; border: 1px solid rgba(56, 189, 248, 0.3); }
  .filters { display: flex; gap: 6px; }
  .filter-btn, .copy-btn { background: #0f172a; color: #cbd5e1; border: 1px solid #334155; border-radius: 6px; padding: 4px 10px; font-size: 0.76rem; cursor: pointer; }
  .filter-btn.active { background: #0ea5e9; color: #0b1120; border-color: #0ea5e9; font-weight: 600; }
  .empty { color: #64748b; text-align: center; padding: 20px; }
  #gantt-tooltip { position: fixed; display: none; pointer-events: none; background: #020617; color: #f8fafc; border: 1px solid #334155; padding: 6px 10px; border-radius: 6px; font-size: 0.78rem; font-family: ui-monospace, monospace; z-index: 999; box-shadow: 0 8px 24px rgba(0,0,0,0.5); }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>${escapeHtml(title)}</h1>
    <div class="meta">Generated ${escapeHtml(generatedAt)} · Window: ${escapeHtml(sim.hours)}h UTC</div>
  </header>

  <section class="kpis">
    <div class="kpi">
      <div class="kpi-label">Scheduled Jobs</div>
      <div class="kpi-value">${jobs.length || sim.jobCount}</div>
      <div class="kpi-sub">${sim.totalRuns} total runs in ${sim.hours}h</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Hazards Detected</div>
      <div class="kpi-value" style="color:${hazards.length > 0 ? "#f87171" : "#34d399"}">${hazards.length}</div>
      <div class="kpi-sub">DST, calendar, overlap &amp; herds</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Peak Simultaneous Starts</div>
      <div class="kpi-value" style="color:${sim.peakSimultaneousStarts >= sim.herdThreshold ? "#fbbf24" : "#38bdf8"}">${sim.peakSimultaneousStarts}</div>
      <div class="kpi-sub">Peak at ${escapeHtml(sim.peakStartsTime)}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Peak Concurrency</div>
      <div class="kpi-value">${sim.peakConcurrency}</div>
      <div class="kpi-sub">Avg ${sim.avgConcurrency} · Peak ${escapeHtml(sim.peakConcurrencyTime)}</div>
    </div>
  </section>

  <section class="card">
    <h2>
      <span>${sim.hours}-Hour SVG Gantt Timeline (UTC)</span>
      <span class="legend">
        <span><span class="dot" style="background:#38bdf8"></span>Normal</span>
        <span><span class="dot" style="background:#f59e0b"></span>Thundering Herd</span>
        <span><span class="dot" style="background:#ef4444"></span>Self-Overlap</span>
      </span>
    </h2>
    ${ganttSvg}
  </section>

  <section class="card">
    <h2><span>Peak Concurrency Sparkbar</span></h2>
    ${sparkbarSvg}
  </section>

  <section class="card">
    <h2>
      <span>DST, Calendar &amp; Collision Hazards (${hazards.length})</span>
      <span class="filters">
        <button type="button" class="filter-btn active" data-filter="ALL">All</button>
        <button type="button" class="filter-btn" data-filter="HIGH">High</button>
        <button type="button" class="filter-btn" data-filter="MEDIUM">Medium</button>
        <button type="button" class="filter-btn" data-filter="LOW">Low</button>
      </span>
    </h2>
    <table>
      <thead>
        <tr><th>Severity</th><th>Type</th><th>Job</th><th>Details</th></tr>
      </thead>
      <tbody>
        ${hazardRows}
      </tbody>
    </table>
  </section>

  <section class="card">
    <h2>
      <span>Suggested Staggered Schedules</span>
      ${stagger ? `<span class="meta">Peak starts: ${stagger.before.peakSimultaneousStarts} → ${stagger.after.peakSimultaneousStarts} · Peak concurrency: ${stagger.before.peakConcurrency} → ${stagger.after.peakConcurrency}</span>` : ""}
    </h2>
    <table>
      <thead>
        <tr><th>Job</th><th>Original</th><th>Suggested</th><th>Rationale</th><th></th></tr>
      </thead>
      <tbody>
        ${staggerRows}
      </tbody>
    </table>
  </section>
</div>
<div id="gantt-tooltip"></div>
<script>
${inlineScript}
</script>
</body>
</html>`;
}
