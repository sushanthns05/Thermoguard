import { api } from "../api.js";
import { lineChart, updateLineChart, destroyCharts, SERIES, THRESHOLD } from "../charts.js";
import { esc, icon, num, temp, signed, fmtTs, fmtTime, pageHeader, riskChip, heroStat, statStrip } from "../ui.js";

const RISK_ORDER = { high: 0, elevated: 1, watch: 2, low: 3 };
const state = { seq: 0 };

/** For each forecast horizon: the hottest rack's point forecast and how many racks land in each band. */
function horizonPeaks(avail, warning, critical) {
  const horizons = [...new Set(avail.flatMap((r) => r.forecasts.map((f) => f.horizon_hours)))].sort((a, b) => a - b);
  return horizons.map((hours) => {
    const pts = avail.map((r) => ({ rack_id: r.rack_id, ...r.forecasts.find((f) => f.horizon_hours === hours) })).filter((x) => Number.isFinite(x.predicted_c));
    const peak = pts.length ? pts.reduce((a, b) => (b.predicted_c > a.predicted_c ? b : a)) : null;
    return {
      hours, peak,
      crit: pts.filter((x) => x.predicted_c >= critical).length,
      warn: pts.filter((x) => x.predicted_c >= warning && x.predicted_c < critical).length,
      norm: pts.filter((x) => x.predicted_c < warning).length,
    };
  });
}

function rackCard(f, warning) {
  if (!f.available) {
    return `<div class="card card-pad"><div class="flex justify-between"><span class="text-headline-sm">${esc(f.rack_id)}</span>${riskChip(null)}</div><p class="mt-2 muted-note">${esc(f.reason)}</p></div>`;
  }
  return `<div class="card card-pad space-y-3">
    <div class="flex items-center justify-between gap-2"><span class="text-headline-sm">${esc(f.rack_id)}</span>${riskChip(f.risk_level)}</div>
    <div class="grid grid-cols-3 gap-2 text-body-sm">
      <div><div class="text-on-surface-variant">Now</div><div class="font-semibold">${temp(f.current_temperature_c)}</div></div>
      <div><div class="text-on-surface-variant">Trend</div><div class="font-semibold">${signed(f.slope_c_per_h, 2, " °C/h")}</div></div>
      <div><div class="text-on-surface-variant">Fit</div><div class="font-semibold">R² ${num(f.r_squared, 2)} · n=${f.n_points}</div></div>
    </div>
    <table class="tbl"><thead><tr><th>Horizon</th><th>Target</th><th>Forecast</th><th>95% interval</th></tr></thead><tbody>
      ${f.forecasts.map((h) => `<tr><td>+${num(h.horizon_hours, 0)} h</td><td>${fmtTime(h.target_timestamp)}</td><td class="${h.predicted_c >= warning ? "text-crit font-semibold" : ""}">${temp(h.predicted_c, 2)}</td><td>${h.lower_c === null || h.lower_c === undefined ? `<span title="${esc(h.interval_reason)}">n/a</span>` : `${num(h.lower_c, 1)} – ${num(h.upper_c, 1)} °C`}</td></tr>`).join("")}
    </tbody></table>
    <p class="text-body-sm text-on-surface-variant"><b class="text-on-surface">Why:</b> ${esc(f.risk_reason)}</p>
    <ul class="list-disc pl-5 text-body-sm text-on-surface-variant">${f.explanation.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
  </div>`;
}

/** Normalise the API payload once, so the initial render and each replay tick share the same markup builders. */
function derive(p, meta) {
  const warning = meta.thresholds.warning_c;
  const critical = meta.thresholds.critical_c;
  const racks = [...p.racks].sort((a, b) => (RISK_ORDER[a.risk_level] ?? 9) - (RISK_ORDER[b.risk_level] ?? 9) || a.rack_id.localeCompare(b.rack_id));
  const avail = racks.filter((r) => r.available);
  const counts = Object.fromEntries(Object.keys(RISK_ORDER).map((k) => [k, racks.filter((r) => r.risk_level === k).length]));
  return { p, warning, critical, racks, avail, counts };
}

function modelMarkup(p) {
  const samplingKnown = p.sampling_interval_hours !== null && p.sampling_interval_hours !== undefined;
  const horizonText = samplingKnown
    ? `Horizons are +${p.horizons_intervals.map((h) => num(h * p.sampling_interval_hours, 0)).join(", +")} h (multiples of the ${num(p.sampling_interval_hours, 0)} h sampling interval).`
    : "Horizons require at least two timestamps to infer a sampling interval.";
  return `<b>Model: ${esc(p.model)}.</b> ${esc(p.note)} ${horizonText} A rack needs at least ${p.min_points} readings.`;
}

function heroMarkup({ avail, warning, critical }) {
  return horizonPeaks(avail, warning, critical).map((h) => heroStat({
    label: `Next ${num(h.hours, 0)} hour${h.hours === 1 ? "" : "s"} · peak`,
    value: h.peak === null ? "—" : num(h.peak.predicted_c, 1), unit: h.peak === null ? "" : "°C",
    valueCls: h.peak === null ? "" : h.peak.predicted_c >= critical ? "text-crit" : h.peak.predicted_c >= warning ? "text-warn" : "",
    sub: h.peak === null ? "No forecast available" : `${esc(h.peak.rack_id)} · ${h.crit} critical · ${h.warn} warning · ${h.norm} normal`,
  })).join("");
}

function stripMarkup({ counts }) {
  return statStrip(["high", "elevated", "watch", "low"].map((k) => ({ label: `${k} risk`, value: counts[k], unit: "racks", cls: k === "high" && counts[k] ? "text-crit" : k === "elevated" && counts[k] ? "text-warn" : "" })));
}

function fleetMarkup(p) {
  return `Fleet avg utilization ${num(p.fleet_avg_utilization_pct, 1)}% · airflow ${num(p.fleet_avg_airflow_m_s, 2)} m/s`;
}

function anomalyMarkup({ p }) {
  const m = p.anomaly_model;
  return `<h3 class="card-title">Anomaly detection</h3>
    <div class="font-mono text-label-md">${esc(m.formula)}</div>
    ${m.available ? `<div class="text-body-sm">n = ${m.n_samples} · R² = ${num(m.r_squared, 3)} · residual σ = ${num(m.residual_std, 3)} °C · threshold ${num(m.threshold_c, 2)} °C</div>` : `<div class="muted-note">${esc(m.reason)}</div>`}
    ${p.anomalies_at_latest.length
      ? p.anomalies_at_latest.map((a) => `<div class="p-3 rounded border border-violet-200 bg-violet-50/50 text-body-sm"><b>${esc(a.rack_id)}</b>: ${esc(a.message)}</div>`).join("")
      : `<p class="muted-note">No rack is anomalous at the latest reading. Earlier anomalies are listed under Alerts &amp; Events.</p>`}`;
}

function chartSpec({ avail, warning }) {
  return {
    labels: avail.map((r) => r.rack_id),
    yUnit: " °C",
    series: [
      { label: "Latest reading", data: avail.map((r) => r.current_temperature_c), color: SERIES.s1, line: false },
      { label: "Highest forecast", data: avail.map((r) => Math.max(...r.forecasts.map((x) => x.predicted_c))), color: SERIES.s3, line: false },
      { label: `Warning ${warning} °C`, data: avail.map(() => warning), color: THRESHOLD.warning, dash: [6, 4], points: false },
    ],
  };
}

async function render(el, ctx) {
  const mySeq = ++state.seq;
  const [p, meta] = await Promise.all([api.predictions(), api.meta()]);
  if (!ctx.isCurrent() || mySeq !== state.seq) return;
  const v = derive(p, meta);

  destroyCharts(el);
  el.innerHTML = `
    ${pageHeader("AI Predictions", `Short-horizon temperature forecasts and thermal anomaly detection, as of <span id="pred-asof">${fmtTs(p.as_of)}</span>.`)}
    <div class="card card-pad !border-electric/30 !bg-cobalt/10 text-body-md flex gap-3">${icon("info", "text-primary")}<div id="pred-model">${modelMarkup(p)}</div></div>
    <div class="grid grid-cols-1 md:grid-cols-3 gap-8" id="pred-hero">${heroMarkup(v)}</div>
    <div id="pred-strip">${stripMarkup(v)}</div>
    <div class="card card-pad">
      <div class="flex items-center justify-between flex-wrap gap-2 mb-2"><h3 class="card-title">Highest point forecast per rack</h3><span class="muted-note" id="pred-fleet">${fleetMarkup(p)}</span></div>
      <div class="chart-box h-64">
        <canvas id="p-max" role="img" aria-label="Current and forecast temperature per rack"></canvas>
        <div id="pred-chart-empty" class="${v.avail.length ? "hidden" : ""} absolute inset-0 grid place-items-center px-6 text-center pointer-events-none bg-ink/75 rounded">
          <div><div class="text-headline-sm">No forecasts at this reading</div>
          <p class="muted-note mt-1">Every rack here has fewer than ${p.min_points} readings so far, so no trend can be fitted yet.</p></div>
        </div>
      </div>
    </div>
    <div class="grid grid-cols-1 lg:grid-cols-2 gap-6" data-reveal>
      <div class="card card-pad space-y-2" id="pred-anomaly">${anomalyMarkup(v)}</div>
      <div class="card card-pad space-y-2 text-body-sm">
        <h3 class="card-title">How to read these forecasts</h3>
        <ul class="list-disc pl-5 space-y-1 text-on-surface-variant">
          <li>Risk is <b>high</b> if any forecast reaches ${v.critical} °C, <b>elevated</b> if it reaches ${v.warning} °C, <b>watch</b> if the trend rises or utilization is above the fleet average, otherwise <b>low</b>.</li>
          <li>R² near 0 means temperature changes are not linear in time for that rack. Treat the forecast as indicative.</li>
          <li>The 95% prediction interval widens with the horizon and reflects the scatter of the observed readings.</li>
        </ul>
      </div>
    </div>
    <div class="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-6" data-reveal id="pred-racks">${v.racks.map((f) => rackCard(f, v.warning)).join("")}</div>`;

  if (v.avail.length) lineChart(el.querySelector("#p-max"), chartSpec(v));
}

/** Replay step: refresh the forecasts in place, keeping the old figures visible until the new ones arrive. */
async function tick(el, ctx) {
  if (!el.querySelector("#p-max")) return render(el, ctx);
  const mySeq = state.seq;
  const [p, meta] = await Promise.all([api.predictions(), api.meta()]);
  if (!ctx.isCurrent() || mySeq !== state.seq) return;
  const v = derive(p, meta);

  const set = (sel, html) => { const node = el.querySelector(sel); if (node) node.innerHTML = html; };
  const asOf = el.querySelector("#pred-asof");
  if (asOf) asOf.textContent = fmtTs(p.as_of);
  set("#pred-model", modelMarkup(p));
  set("#pred-hero", heroMarkup(v));
  set("#pred-strip", stripMarkup(v));
  set("#pred-fleet", fleetMarkup(p));
  set("#pred-anomaly", anomalyMarkup(v));
  set("#pred-racks", v.racks.map((f) => rackCard(f, v.warning)).join(""));
  el.querySelector("#pred-chart-empty")?.classList.toggle("hidden", v.avail.length > 0);
  if (v.avail.length) updateLineChart(el.querySelector("#p-max"), chartSpec(v));
}

// Forecasts depend on the current telemetry reading, so refresh this page in place
// whenever the configured replay advance moves to the next reading.
export default { render, tick, destroy() {} };
