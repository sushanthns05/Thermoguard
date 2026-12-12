// Chart.js wrappers following the dataviz rules: one y-axis per chart, thin marks, legend for >= 2 series,
// index tooltips on lines, per-bar tooltips on bars, recessive grid. Series colours validated for CVD.
import {
  Chart, LineController, BarController, LineElement, BarElement, PointElement,
  LinearScale, CategoryScale, Filler, Tooltip, Legend,
} from "chart.js";

Chart.register(LineController, BarController, LineElement, BarElement, PointElement, LinearScale, CategoryScale, Filler, Tooltip, Legend);

// Validated (dataviz validator, dark mode, surface #0C0E14): lightness band, chroma, CVD, normal-vision, contrast all PASS.
export const SERIES = { s1: "#3478FF", s2: "#C87A1E", s3: "#8F6BE0" };
export const THRESHOLD = { warning: "#F5A524", critical: "#FF3B30" };
const TEXT = "#A8B0C0";
const GRID = "rgba(255,255,255,0.06)";
const AXIS = "rgba(255,255,255,0.12)";
const MONO = '"JetBrains Mono", ui-monospace, monospace';

Chart.defaults.font.family = "Manrope, system-ui, sans-serif";
Chart.defaults.font.size = 12;
Chart.defaults.color = TEXT;
Chart.defaults.borderColor = GRID;

/** Vertical gradient fill under a line (reference-style area). */
export function areaFill(hex, top = 0.32) {
  if (typeof hex !== "string" || !hex.startsWith("#")) return hex;
  return (ctx) => {
    const { chart } = ctx;
    const area = chart.chartArea;
    if (!area) return "transparent";
    const g = chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
    const n = parseInt(hex.slice(1), 16);
    const rgb = `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
    g.addColorStop(0, `rgba(${rgb},${top})`);
    g.addColorStop(1, `rgba(${rgb},0)`);
    return g;
  };
}

// Right-aligned mono labels on threshold lines (datasets carrying `tag`).
const thresholdTags = {
  id: "tgThresholdTags",
  afterDatasetsDraw(chart) {
    const ctx = chart.ctx;
    chart.data.datasets.forEach((ds, i) => {
      if (!ds.tag || !chart.isDatasetVisible(i)) return;
      const meta = chart.getDatasetMeta(i);
      const last = meta.data[meta.data.length - 1];
      if (!last) return;
      ctx.save();
      ctx.font = `500 9px ${MONO}`;
      ctx.fillStyle = ds.borderColor;
      ctx.textAlign = "right";
      ctx.fillText(ds.tag.toUpperCase(), chart.chartArea.right - 2, last.y - 5);
      ctx.restore();
    });
  },
};
Chart.register(thresholdTags);

// Vertical crosshair at the hovered index (as on the reference site's charts).
const crosshair = {
  id: "tgCrosshair",
  afterDatasetsDraw(chart) {
    const active = chart.tooltip?.getActiveElements?.() || [];
    if (!active.length || chart.config.type !== "line") return;
    const x = active[0].element.x;
    const { top, bottom } = chart.chartArea;
    const ctx = chart.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, bottom);
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(255,255,255,0.35)";
    ctx.setLineDash([3, 3]);
    ctx.stroke();
    ctx.restore();
  },
};
Chart.register(crosshair);

const reducedPref = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
// Entrance motion is off while the replay refreshes a page in place, so charts don't redraw-in every tick.
let motion = true;
export function setChartMotion(on) {
  motion = on;
}
const reduced = () => reducedPref() || !motion;

// Left-to-right draw-in for line/area series (the reference's Recharts Line/Area entrance, 700 ms).
// Threshold lines (datasets with `tag`) and "_" helpers stay static, like Recharts ReferenceLines.
const DRAW_MS = 700;
const drawIn = {
  id: "tgDrawIn",
  beforeDatasetDraw(chart, args) {
    const st = chart.$tgDrawIn;
    if (!st || st.done) return;
    const ds = chart.data.datasets[args.index];
    if (ds.tag || ds.label?.startsWith("_")) return;
    const p = Math.min(1, (performance.now() - st.start) / DRAW_MS);
    const eased = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2; // Recharts' default "ease"-like curve
    const { left, right } = chart.chartArea;
    chart.ctx.save();
    chart.ctx.beginPath();
    chart.ctx.rect(0, 0, left + (right - left) * eased, chart.height);
    chart.ctx.clip();
    st.clipped = true;
  },
  afterDatasetDraw(chart) {
    const st = chart.$tgDrawIn;
    if (st?.clipped) { chart.ctx.restore(); st.clipped = false; }
  },
  afterDraw(chart) {
    const st = chart.$tgDrawIn;
    if (!st || st.done) return;
    if (performance.now() - st.start >= DRAW_MS) { st.done = true; return; }
    requestAnimationFrame(() => { if (chart.canvas) chart.draw(); });
  },
};
Chart.register(drawIn);

const live = new Set();
function pruneLive() {
  for (const c of [...live]) {
    if (!c.canvas || !c.canvas.isConnected) live.delete(c);
  }
}

export function destroyCharts(root = null) {
  for (const c of [...live]) {
    if (!c.canvas) {
      live.delete(c);
    } else if (!root || root.contains(c.canvas)) {
      c.destroy();
      live.delete(c);
    }
  }
}

function baseOptions({ yTitle, yUnit = "", legend = true, suggestedMin, suggestedMax, beginAtZero = false }) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: reduced() ? false : { duration: 700, easing: "easeOutQuart" },
    interaction: { mode: "index", intersect: false },
    plugins: {
      legend: {
        display: legend,
        position: "top",
        align: "end",
        labels: {
          usePointStyle: true, boxWidth: 8, boxHeight: 8, padding: 14, font: { family: MONO, size: 10 },
          filter: (item) => !item.text.startsWith("_"),
          // Swatch takes the series' line colour, never its translucent area fill.
          generateLabels: (chart) => Chart.defaults.plugins.legend.labels.generateLabels(chart).map((l) => {
            const ds = chart.data.datasets[l.datasetIndex];
            return ds?.borderColor ? { ...l, fillStyle: ds.borderColor, strokeStyle: ds.borderColor } : l;
          }),
        },
      },
      tooltip: {
        backgroundColor: "#0B0D13", borderColor: "rgba(255,255,255,0.12)", borderWidth: 1, titleFont: { family: MONO, size: 11 }, bodyFont: { family: "Manrope", size: 12 },
        padding: 10,
        filter: (item) => !item.dataset.label.startsWith("_") && item.raw !== null,
        callbacks: {
          label: (ctx) => {
            const v = ctx.parsed.y ?? ctx.parsed.x;
            return ` ${ctx.dataset.label}: ${v === null || v === undefined ? "—" : v.toLocaleString("en-GB", { maximumFractionDigits: 3 })}${yUnit}`;
          },
        },
      },
    },
    scales: {
      x: { grid: { display: false }, border: { color: AXIS }, ticks: { maxRotation: 0, autoSkipPadding: 12, font: { family: MONO, size: 10 } } },
      y: {
        beginAtZero,
        suggestedMin,
        suggestedMax,
        grid: { color: GRID },
        border: { display: false },
        ticks: { font: { family: MONO, size: 10 } },
        title: { display: !!yTitle, text: yTitle, color: TEXT },
      },
    },
  };
}

/** Lines over a category axis. series: [{label, data, color, dash?, points?}] ; labels starting with "_" are hidden helpers. */
export function lineChart(canvas, { labels, series, yTitle, yUnit, suggestedMin, suggestedMax }) {
  pruneLive();
  if (canvas) Chart.getChart(canvas)?.destroy();
  const chart = new Chart(canvas, {
    type: "line",
    data: {
      labels,
      datasets: series.map((s) => ({
        label: s.label,
        data: s.data,
        borderColor: s.color,
        backgroundColor: s.fillColor || (s.fill ? areaFill(s.color) : s.color),
        pointBackgroundColor: s.color,
        tag: s.tag,
        borderWidth: s.dash ? 1.5 : 2,
        borderDash: s.dash || [],
        pointRadius: s.points === false ? 0 : 4,
        pointHoverRadius: s.points === false ? 0 : 6,
        pointBorderColor: "#0C0E14",
        pointBorderWidth: 2,
        showLine: s.line !== false,
        fill: s.fill ?? false,
        spanGaps: false,
        tension: 0,
        order: s.order ?? 0,
      })),
    },
    options: { ...baseOptions({ yTitle, yUnit, legend: series.filter((s) => !s.label.startsWith("_")).length >= 2, suggestedMin, suggestedMax }), animation: false },
    plugins: [{ id: "tgDrawInStart", beforeInit: (c) => { if (!reduced()) c.$tgDrawIn = { start: performance.now(), done: false }; } }],
  });
  live.add(chart);
  return chart;
}

/** Re-point an existing line chart at new labels/data without destroying the canvas, so replay ticks never blank. */
export function updateLineChart(canvas, { labels, series, yTitle, yUnit, suggestedMin, suggestedMax }) {
  const chart = canvas && Chart.getChart(canvas);
  if (!chart) return lineChart(canvas, { labels, series, yTitle, yUnit, suggestedMin, suggestedMax });
  chart.data.labels = labels;
  series.forEach((s, i) => {
    const ds = chart.data.datasets[i];
    if (!ds) return;
    ds.label = s.label;
    ds.data = s.data;
  });
  chart.update("none");
  return chart;
}

/** Grouped bars (vertical) or ranked bars (horizontal). */
export function barChart(canvas, { labels, series, yTitle, yUnit, horizontal = false, beginAtZero = true }) {
  pruneLive();
  if (canvas) Chart.getChart(canvas)?.destroy();
  const opts = baseOptions({ yTitle, yUnit, legend: series.length >= 2, beginAtZero });
  opts.interaction = { mode: "nearest", intersect: true, axis: horizontal ? "y" : "x" };
  if (horizontal) {
    opts.indexAxis = "y";
    opts.scales = {
      x: { beginAtZero, grid: { color: GRID }, border: { display: false }, title: { display: !!yTitle, text: yTitle, color: TEXT } },
      y: { grid: { display: false }, border: { color: AXIS } },
    };
    opts.plugins.tooltip.callbacks.label = (ctx) => ` ${ctx.dataset.label}: ${ctx.parsed.x.toLocaleString("en-GB", { maximumFractionDigits: 4 })}${yUnit || ""}`;
  }
  const chart = new Chart(canvas, {
    type: "bar",
    data: {
      labels,
      datasets: series.map((s) => ({
        label: s.label,
        data: s.data,
        backgroundColor: s.colors || s.color,
        borderRadius: 2,
        borderSkipped: "start",
        borderColor: "#0C0E14",
        borderWidth: { top: 0, right: 2, bottom: 0, left: 2 },
        maxBarThickness: 36,
        categoryPercentage: 0.7,
        barPercentage: 0.9,
      })),
    },
    options: opts,
  });
  live.add(chart);
  return chart;
}
