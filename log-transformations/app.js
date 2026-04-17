/* Log Transformations dashboard
 *
 * Single-file implementation. No bundler, no framework.
 *
 * Layout of this file:
 *   1. PRNG, sampling, and stats helpers
 *   2. Formatting helpers and color palette
 *   3. State object
 *   4. Section 1 renderer (right-skewed distributions)
 *   5. Section 2 renderer (outliers and the mean-median gap)
 *   6. Section 3 renderer (hockey-stick time series)
 *   7. Control wiring and bootstrap
 */
'use strict';

(function () {

/* ------------------------------------------------------------------------- *
 * 1. PRNG, sampling, and stats                                              *
 * ------------------------------------------------------------------------- */

function makeRng(seed) {
  let s = seed >>> 0;
  return function () {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRandn(rng) {
  let cached = null;
  return function () {
    if (cached !== null) { const v = cached; cached = null; return v; }
    let u1, u2;
    do { u1 = rng(); } while (u1 <= 0);
    u2 = rng();
    const r = Math.sqrt(-2 * Math.log(u1));
    const t = 2 * Math.PI * u2;
    cached = r * Math.sin(t);
    return r * Math.cos(t);
  };
}

function rlnorm(randn, n, mu, sigma) {
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.exp(mu + sigma * randn());
  return out;
}

function meanOf(a) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return s / a.length;
}
function sdOf(a, m) {
  if (m === undefined) m = meanOf(a);
  let s = 0;
  for (let i = 0; i < a.length; i++) { const d = a[i] - m; s += d * d; }
  return Math.sqrt(s / a.length);
}
function quantileSorted(sorted, q) {
  const n = sorted.length;
  if (n === 0) return NaN;
  const pos = (n - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] * (hi - pos) + sorted[hi] * (pos - lo);
}
function medianSorted(sorted) {
  const n = sorted.length;
  if (n === 0) return NaN;
  return n % 2 ? sorted[(n - 1) >> 1] : 0.5 * (sorted[n / 2 - 1] + sorted[n / 2]);
}
function skewnessOf(a) {
  const n = a.length;
  if (n < 3) return 0;
  const m = meanOf(a);
  let s2 = 0, s3 = 0;
  for (let i = 0; i < n; i++) {
    const d = a[i] - m;
    s2 += d * d;
    s3 += d * d * d;
  }
  const sd = Math.sqrt(s2 / n);
  if (sd === 0) return 0;
  return (s3 / n) / (sd * sd * sd);
}
function countOutliersTukey(sorted) {
  const q1 = quantileSorted(sorted, 0.25);
  const q3 = quantileSorted(sorted, 0.75);
  const iqr = q3 - q1;
  const lo = q1 - 1.5 * iqr;
  const hi = q3 + 1.5 * iqr;
  let c = 0;
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i] < lo || sorted[i] > hi) c++;
  }
  return c;
}
function sortedCopy(a) {
  return Float64Array.from(a).sort();
}

/* ------------------------------------------------------------------------- *
 * 2. Formatting and palette                                                 *
 * ------------------------------------------------------------------------- */

const fmt$  = v => isFinite(v) ? '$' + Math.round(v).toLocaleString() : '—';
const fmt2  = v => isFinite(v) ? v.toFixed(2) : '—';
const fmt3  = v => isFinite(v) ? v.toFixed(3) : '—';
const fmt0  = v => isFinite(v) ? Math.round(v).toLocaleString() : '—';
const fmtPct = v => isFinite(v) ? (v * 100).toFixed(2) + '%' : '—';
const fmtRatio = v => {
  if (!isFinite(v)) return '—';
  if (v >= 1000) return v.toExponential(1) + '×';
  if (v >= 100) return v.toFixed(0) + '×';
  if (v >= 10) return v.toFixed(1) + '×';
  return v.toFixed(2) + '×';
};

// Okabe-Ito palette
const C = {
  blue:   '#0072B2',
  verm:   '#D55E00',
  green:  '#009E73',
  orange: '#E69F00',
  purple: '#CC79A7',
  sky:    '#56B4E9',
  yellow: '#F0E442',
  ink:    '#1a1a1a',
  grey:   '#9a9a9a',
};
const COUNTRY_COLOR = { USA: C.blue,   Argentina: C.verm, Japan: C.green };
const COUNTRY_DASH  = { USA: 'solid',  Argentina: 'dash', Japan: 'dot'   };

const PLOTLY_CONFIG = {
  responsive: true,
  displaylogo: false,
  modeBarButtonsToRemove: ['lasso2d', 'select2d', 'autoScale2d'],
};
const FONT = { family: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif', size: 12, color: '#1a1a1a' };

function baseInfo(base) {
  if (base === '10') return { div: Math.LN10, label: 'log\u2081\u2080' };
  if (base === '2')  return { div: Math.LN2,  label: 'log\u2082' };
  return { div: 1, label: 'ln' };
}

/* Build display data for a strip plot (one dot per observation, with a
   small uniform vertical jitter so dots don't pile up).

   - Subsamples to at most STRIP_MAX dots for rendering performance, while
     ALWAYS including the last `keepTail` items intact (used in Section 2 to
     guarantee the injected outlier values appear on screen).
   - Uses a fixed jitter seed so the cloud doesn't visually re-shuffle every
     time the user nudges an unrelated control.
*/
const STRIP_MAX = 4000;
function stripData(arr, keepTail) {
  keepTail = keepTail || 0;
  const tail = keepTail > 0 ? arr.slice(arr.length - keepTail) : [];
  const bulk = keepTail > 0 ? arr.slice(0, arr.length - keepTail) : arr;
  const bulkBudget = Math.max(0, STRIP_MAX - tail.length);
  const stride = bulk.length > bulkBudget ? bulk.length / bulkBudget : 1;
  const bulkCount = Math.min(bulk.length, bulkBudget);
  const xs = new Array(bulkCount + tail.length);
  for (let i = 0; i < bulkCount; i++) xs[i] = bulk[Math.floor(i * stride)];
  for (let i = 0; i < tail.length; i++) xs[bulkCount + i] = tail[i];
  const jr = makeRng(0xC0FFEE);
  const ys = new Array(xs.length);
  for (let i = 0; i < xs.length; i++) ys[i] = (jr() * 2 - 1) * 0.45;
  return { x: xs, y: ys };
}

/* ------------------------------------------------------------------------- *
 * 3. State                                                                  *
 * ------------------------------------------------------------------------- */

const state = {
  s1: { mu: 10, sigma: 0.7, n: 100, base: 'e', seed: 1 },
  s2: { mu: 10, sigma: 0.3, n: 100, nout: 0, mag: 100, side: 'right', seed: 1 },
  s3: { axis: 'linear', countries: { USA: true, Argentina: false, Japan: false },
        trend: false, rolling: false, window: 10 },
};

/* Marker size that scales with sample size: with a small sample, give each
   household a visibly fat dot; with a big sample, shrink so the canvas
   doesn't saturate. Used by every dot trace in Sections 1 and 2. */
function dotSize(n) {
  if (n <= 200)  return 7;
  if (n <= 800)  return 5;
  if (n <= 3000) return 4;
  return 3;
}
function dotOpacity(n) {
  if (n <= 200)  return 0.75;
  if (n <= 800)  return 0.55;
  return 0.4;
}

/* ------------------------------------------------------------------------- *
 * 4. Section 1: right-skewed distributions                                  *
 * ------------------------------------------------------------------------- */

function renderS1() {
  if (!window.Plotly) return;
  const s = state.s1;
  const rng = makeRng(s.seed);
  const randn = makeRandn(rng);
  const raw = rlnorm(randn, s.n, s.mu, s.sigma);

  const { div, label } = baseInfo(s.base);
  const logged = new Float64Array(s.n);
  for (let i = 0; i < s.n; i++) logged[i] = Math.log(raw[i]) / div;

  const sortedRaw = sortedCopy(raw);
  const sortedLog = sortedCopy(logged);
  const meanRaw = meanOf(raw);
  const medRaw  = medianSorted(sortedRaw);
  const meanLog = meanOf(logged);
  const medLog  = medianSorted(sortedLog);
  const skewRaw = skewnessOf(raw);
  const skewLog = skewnessOf(logged);

  /* ---- Raw strip plot: one dot per household ---- */
  // Visible window covers the bulk of the distribution; the cluster density
  // of dots replaces bar height as the visual cue for "many households here."
  const x99 = Math.exp(s.mu + 2.33 * s.sigma);
  const rawXMax = Math.max(quantileSorted(sortedRaw, 0.995), x99 * 1.2);
  const rawDots = stripData(Array.from(raw));

  Plotly.react('s1-plot-raw',
    [{
      type: 'scatter', mode: 'markers',
      x: rawDots.x, y: rawDots.y,
      marker: { color: C.blue, size: dotSize(s.n), opacity: dotOpacity(s.n),
                line: { width: 0 } },
      hovertemplate: 'one household earns about %{x:$,.0f}<extra></extra>',
    }],
    {
      margin: { t: 40, r: 20, b: 55, l: 30 },
      font: FONT,
      xaxis: { title: 'income ($)', range: [0, rawXMax], tickformat: '$,.0s' },
      yaxis: { showticklabels: false, range: [-1, 1], fixedrange: true,
               zeroline: false, showgrid: false },
      showlegend: false,
      shapes: [
        { type: 'line', x0: meanRaw, x1: meanRaw, y0: 0, y1: 1, yref: 'paper',
          line: { color: C.verm, width: 2.5 } },
        { type: 'line', x0: medRaw, x1: medRaw, y0: 0, y1: 1, yref: 'paper',
          line: { color: C.green, width: 2.5, dash: 'dash' } },
      ],
      annotations: [
        { x: meanRaw, y: 1.06, yref: 'paper', text: 'mean ' + fmt$(meanRaw),
          showarrow: false, font: { color: C.verm, size: 11 } },
        { x: medRaw,  y: 1.14, yref: 'paper', text: 'median ' + fmt$(medRaw),
          showarrow: false, font: { color: C.green, size: 11 } },
      ],
    },
    PLOTLY_CONFIG
  );

  /* ---- Log strip plot ---- */
  const logMin = (s.mu - 4 * s.sigma) / div;
  const logMax = (s.mu + 4 * s.sigma) / div;
  const logDots = stripData(Array.from(logged));

  Plotly.react('s1-plot-log',
    [{
      type: 'scatter', mode: 'markers',
      x: logDots.x, y: logDots.y,
      marker: { color: C.sky, size: dotSize(s.n), opacity: dotOpacity(s.n),
                line: { width: 0 } },
      hovertemplate: 'one household: ' + label + '(income) ≈ %{x:.2f}<extra></extra>',
    }],
    {
      margin: { t: 40, r: 20, b: 55, l: 30 },
      font: FONT,
      xaxis: { title: label + '(income)', range: [logMin, logMax] },
      yaxis: { showticklabels: false, range: [-1, 1], fixedrange: true,
               zeroline: false, showgrid: false },
      showlegend: false,
      shapes: [
        { type: 'line', x0: meanLog, x1: meanLog, y0: 0, y1: 1, yref: 'paper',
          line: { color: C.verm, width: 2.5 } },
        { type: 'line', x0: medLog, x1: medLog, y0: 0, y1: 1, yref: 'paper',
          line: { color: C.green, width: 2.5, dash: 'dash' } },
      ],
      annotations: [
        { x: meanLog, y: 1.06, yref: 'paper', text: 'mean ' + fmt2(meanLog),
          showarrow: false, font: { color: C.verm, size: 11 } },
        { x: medLog,  y: 1.14, yref: 'paper', text: 'median ' + fmt2(medLog),
          showarrow: false, font: { color: C.green, size: 11 } },
      ],
    },
    PLOTLY_CONFIG
  );

  /* ---- Box plot row ----------------------------------------------------
     Classic horizontal box plot per scale. Strip plot above already shows
     every household, so this trace uses boxpoints='outliers' for a clean
     summary. Vermilion outlier dots match the Section 2 outlier-rule row.
     X-range matches the strip plot above so the views align vertically.
  ---------------------------------------------------------------------- */
  // y0 anchors all values at y=0; width controls the box's vertical
  // thickness in y-units; yaxis.range gives the box room to be visually fat.
  Plotly.react('s1-box-raw',
    [{
      type: 'box',
      x: Array.from(raw),
      y0: 0,
      orientation: 'h',
      width: 0.7,
      boxpoints: 'outliers',
      marker: { color: C.verm, size: 8, opacity: 0.95,
                line: { color: 'white', width: 1 } },
      line: { color: C.blue, width: 2.5 },
      fillcolor: 'rgba(0, 114, 178, 0.30)',
      hovertemplate: 'one household: %{x:$,.0f}<extra></extra>',
      name: '',
    }],
    {
      margin: { t: 10, r: 20, b: 50, l: 10 },
      font: FONT,
      xaxis: { title: 'income ($)', range: [0, rawXMax], tickformat: '$,.0s' },
      yaxis: { visible: false, fixedrange: true, range: [-1, 1] },
      showlegend: false,
    },
    PLOTLY_CONFIG
  );
  Plotly.react('s1-box-log',
    [{
      type: 'box',
      x: Array.from(logged),
      y0: 0,
      orientation: 'h',
      width: 0.7,
      boxpoints: 'outliers',
      marker: { color: C.verm, size: 8, opacity: 0.95,
                line: { color: 'white', width: 1 } },
      line: { color: C.sky, width: 2.5 },
      fillcolor: 'rgba(86, 180, 233, 0.30)',
      hovertemplate: 'one household: ' + label + '(income) = %{x:.2f}<extra></extra>',
      name: '',
    }],
    {
      margin: { t: 10, r: 20, b: 50, l: 10 },
      font: FONT,
      xaxis: { title: label + '(income)', range: [logMin, logMax] },
      yaxis: { visible: false, fixedrange: true, range: [-1, 1] },
      showlegend: false,
    },
    PLOTLY_CONFIG
  );

  /* ---- Readouts ---- */
  document.getElementById('s1-mean-raw').textContent   = fmt$(meanRaw);
  document.getElementById('s1-mean-log').textContent   = fmt2(meanLog);
  document.getElementById('s1-median-raw').textContent = fmt$(medRaw);
  document.getElementById('s1-median-log').textContent = fmt2(medLog);
  document.getElementById('s1-gap-raw').textContent    = fmt$(meanRaw - medRaw);
  document.getElementById('s1-gap-log').textContent    = fmt2(meanLog - medLog);
  document.getElementById('s1-skew-raw').textContent   = fmt2(skewRaw);
  document.getElementById('s1-skew-log').textContent   = fmt2(skewLog);
}

/* ------------------------------------------------------------------------- *
 * 5. Section 2: outliers and the mean-median gap                            *
 * ------------------------------------------------------------------------- */

function buildSampleS2() {
  const s = state.s2;
  const rng = makeRng(s.seed);
  const randn = makeRandn(rng);
  const arr = Array.from(rlnorm(randn, s.n, s.mu, s.sigma));
  const medianBulk = Math.exp(s.mu); // theoretical median of bulk
  const nout = Math.min(s.nout, s.n);
  for (let i = 0; i < nout; i++) {
    let v;
    if (s.side === 'right')      v = medianBulk * s.mag;
    else if (s.side === 'left')  v = medianBulk / s.mag;
    else                         v = (i % 2 === 0) ? medianBulk * s.mag : medianBulk / s.mag;
    // Replace from the end so the first slot stays as a "pure bulk" anchor.
    arr[s.n - 1 - i] = v;
  }
  return arr;
}

function renderS2() {
  if (!window.Plotly) return;
  const s = state.s2;
  const raw = buildSampleS2();
  // Use natural log throughout Section 2 (no base toggle here).
  const logged = raw.map(v => Math.log(Math.max(v, Number.EPSILON)));

  const sortedRaw = sortedCopy(raw);
  const sortedLog = sortedCopy(logged);
  const meanRaw = meanOf(raw);
  const medRaw  = medianSorted(sortedRaw);
  const meanLog = meanOf(logged);
  const medLog  = medianSorted(sortedLog);
  const skewRaw = skewnessOf(raw);
  const skewLog = skewnessOf(logged);
  const outRaw  = countOutliersTukey(sortedRaw);
  const outLog  = countOutliersTukey(sortedLog);
  const minRaw  = sortedRaw[0];
  const maxRaw  = sortedRaw[sortedRaw.length - 1];
  const ratioRaw = minRaw > 0 ? maxRaw / minRaw : Infinity;
  const minLog  = sortedLog[0];
  const maxLog  = sortedLog[sortedLog.length - 1];
  const ratioLog = (maxLog - minLog); // additive on log scale; report as "log-units"

  /* ---- Raw strip plot: one dot per household ---- */
  // Visible window covers the bulk and the mean line. Outliers above the
  // window remain visible in the boxplot row below.
  const x99 = Math.exp(s.mu + 2.33 * s.sigma);
  const rawXMax = Math.max(x99 * 1.5, meanRaw * 1.5);
  const rawDots = stripData(raw, s.nout);

  Plotly.react('s2-hist-raw',
    [{
      type: 'scatter', mode: 'markers',
      x: rawDots.x, y: rawDots.y,
      marker: { color: C.blue, size: dotSize(s.n), opacity: dotOpacity(s.n),
                line: { width: 0 } },
      hovertemplate: 'one household ≈ %{x:$,.0f}<extra></extra>',
    }],
    {
      margin: { t: 40, r: 20, b: 55, l: 30 },
      font: FONT,
      xaxis: { title: 'value ($)', range: [0, rawXMax], tickformat: '$,.0s' },
      yaxis: { showticklabels: false, range: [-1, 1], fixedrange: true,
               zeroline: false, showgrid: false },
      showlegend: false,
      shapes: [
        { type: 'line', x0: meanRaw, x1: meanRaw, y0: 0, y1: 1, yref: 'paper',
          line: { color: C.verm, width: 2.5 } },
        { type: 'line', x0: medRaw, x1: medRaw, y0: 0, y1: 1, yref: 'paper',
          line: { color: C.green, width: 2.5, dash: 'dash' } },
      ],
      annotations: [
        { x: meanRaw, y: 1.06, yref: 'paper', text: 'mean ' + fmt$(meanRaw),
          showarrow: false, font: { color: C.verm, size: 11 } },
        { x: medRaw,  y: 1.14, yref: 'paper', text: 'median ' + fmt$(medRaw),
          showarrow: false, font: { color: C.green, size: 11 } },
      ],
    },
    PLOTLY_CONFIG
  );

  /* ---- Log strip plot ---- */
  // Window focused on the bulk; even with extreme injected outliers the
  // LOG-mean barely moves (log compression is the whole point) so the mean
  // line stays well inside this range.
  const logMin = s.mu - 4 * s.sigma;
  const logMax = s.mu + 4 * s.sigma;
  const logDots = stripData(logged, s.nout);

  Plotly.react('s2-hist-log',
    [{
      type: 'scatter', mode: 'markers',
      x: logDots.x, y: logDots.y,
      marker: { color: C.sky, size: dotSize(s.n), opacity: dotOpacity(s.n),
                line: { width: 0 } },
      hovertemplate: 'one household: ln(value) ≈ %{x:.2f}<extra></extra>',
    }],
    {
      margin: { t: 40, r: 20, b: 55, l: 30 },
      font: FONT,
      xaxis: { title: 'ln(value)', range: [logMin, logMax] },
      yaxis: { showticklabels: false, range: [-1, 1], fixedrange: true,
               zeroline: false, showgrid: false },
      showlegend: false,
      shapes: [
        { type: 'line', x0: meanLog, x1: meanLog, y0: 0, y1: 1, yref: 'paper',
          line: { color: C.verm, width: 2.5 } },
        { type: 'line', x0: medLog, x1: medLog, y0: 0, y1: 1, yref: 'paper',
          line: { color: C.green, width: 2.5, dash: 'dash' } },
      ],
      annotations: [
        { x: meanLog, y: 1.06, yref: 'paper', text: 'mean ' + fmt2(meanLog),
          showarrow: false, font: { color: C.verm, size: 11 } },
        { x: medLog,  y: 1.14, yref: 'paper', text: 'median ' + fmt2(medLog),
          showarrow: false, font: { color: C.green, size: 11 } },
      ],
    },
    PLOTLY_CONFIG
  );

  /* ---- Outlier-rule visualization (bottom row) -----------------------
     Same dots as the strip plots above, but recolored: blue if the
     household sits inside Tukey's "typical range" (Q1 − 1.5·IQR to
     Q3 + 1.5·IQR), red if outside. A faint shaded rectangle marks the
     typical range and two dashed gray lines mark its edges, so the rule
     becomes visual rather than verbal. The x-range is widened relative
     to the strip-plot row so the most extreme injected outliers are
     always visible.
  ---------------------------------------------------------------------- */
  const q1Raw = quantileSorted(sortedRaw, 0.25);
  const q3Raw = quantileSorted(sortedRaw, 0.75);
  const iqrRaw_ = q3Raw - q1Raw;
  const loRaw = q1Raw - 1.5 * iqrRaw_;
  const hiRaw = q3Raw + 1.5 * iqrRaw_;
  const q1Log = quantileSorted(sortedLog, 0.25);
  const q3Log = quantileSorted(sortedLog, 0.75);
  const iqrLog_ = q3Log - q1Log;
  const loLog = q1Log - 1.5 * iqrLog_;
  const hiLog = q3Log + 1.5 * iqrLog_;

  function bucket(values, ys, lo, hi) {
    const inX = [], inY = [], outX = [], outY = [];
    for (let i = 0; i < values.length; i++) {
      if (values[i] < lo || values[i] > hi) { outX.push(values[i]); outY.push(ys[i]); }
      else                                  { inX.push(values[i]);  inY.push(ys[i]);  }
    }
    return { inX, inY, outX, outY };
  }

  // Full-range strip data so red dots include the most extreme outliers,
  // not just the subsample shown in the top row.
  const rawDotsFull = stripData(raw, s.nout);
  const logDotsFull = stripData(logged, s.nout);
  const rawSplit = bucket(rawDotsFull.x, rawDotsFull.y, loRaw, hiRaw);
  const logSplit = bucket(logDotsFull.x, logDotsFull.y, loLog, hiLog);

  const rawXMaxBottom = Math.max(rawXMax, maxRaw * 1.05);
  const logXMaxBottom = Math.max(logMax, maxLog + 0.5);
  const logXMinBottom = Math.min(logMin, minLog - 0.5);

  Plotly.react('s2-box-raw',
    [
      {
        type: 'scatter', mode: 'markers',
        x: rawSplit.inX, y: rawSplit.inY,
        marker: { color: C.blue, size: dotSize(s.n), opacity: dotOpacity(s.n),
                  line: { width: 0 } },
        hovertemplate: 'household value: %{x:$,.0f}<extra>typical</extra>',
        name: 'typical',
      },
      {
        type: 'scatter', mode: 'markers',
        x: rawSplit.outX, y: rawSplit.outY,
        marker: { color: C.verm, size: dotSize(s.n) + 3, opacity: 0.95,
                  line: { color: 'white', width: 1 } },
        hovertemplate: 'household value: %{x:$,.0f}<extra>outlier</extra>',
        name: 'outlier',
      },
    ],
    {
      margin: { t: 40, r: 20, b: 55, l: 30 },
      font: FONT,
      xaxis: { title: 'value ($)', range: [0, rawXMaxBottom], tickformat: '$,.0s' },
      yaxis: { showticklabels: false, range: [-1, 1], fixedrange: true,
               zeroline: false, showgrid: false },
      showlegend: false,
      shapes: [
        { type: 'rect', xref: 'x', yref: 'paper',
          x0: Math.max(loRaw, 0), x1: hiRaw, y0: 0, y1: 1,
          fillcolor: 'rgba(0, 114, 178, 0.06)', line: { width: 0 } },
        { type: 'line', xref: 'x', yref: 'paper',
          x0: Math.max(loRaw, 0), x1: Math.max(loRaw, 0), y0: 0, y1: 1,
          line: { color: C.grey, width: 1.5, dash: 'dash' } },
        { type: 'line', xref: 'x', yref: 'paper',
          x0: hiRaw, x1: hiRaw, y0: 0, y1: 1,
          line: { color: C.grey, width: 1.5, dash: 'dash' } },
      ],
      annotations: [
        { x: hiRaw, y: 1.06, yref: 'paper',
          text: 'typical range ends ' + fmt$(hiRaw),
          showarrow: false, font: { color: C.grey, size: 11 },
          xanchor: 'right' },
      ],
    },
    PLOTLY_CONFIG
  );

  Plotly.react('s2-box-log',
    [
      {
        type: 'scatter', mode: 'markers',
        x: logSplit.inX, y: logSplit.inY,
        marker: { color: C.sky, size: dotSize(s.n), opacity: dotOpacity(s.n),
                  line: { width: 0 } },
        hovertemplate: 'household ln(value): %{x:.2f}<extra>typical</extra>',
        name: 'typical',
      },
      {
        type: 'scatter', mode: 'markers',
        x: logSplit.outX, y: logSplit.outY,
        marker: { color: C.verm, size: dotSize(s.n) + 3, opacity: 0.95,
                  line: { color: 'white', width: 1 } },
        hovertemplate: 'household ln(value): %{x:.2f}<extra>outlier</extra>',
        name: 'outlier',
      },
    ],
    {
      margin: { t: 40, r: 20, b: 55, l: 30 },
      font: FONT,
      xaxis: { title: 'ln(value)', range: [logXMinBottom, logXMaxBottom] },
      yaxis: { showticklabels: false, range: [-1, 1], fixedrange: true,
               zeroline: false, showgrid: false },
      showlegend: false,
      shapes: [
        { type: 'rect', xref: 'x', yref: 'paper',
          x0: loLog, x1: hiLog, y0: 0, y1: 1,
          fillcolor: 'rgba(86, 180, 233, 0.10)', line: { width: 0 } },
        { type: 'line', xref: 'x', yref: 'paper',
          x0: loLog, x1: loLog, y0: 0, y1: 1,
          line: { color: C.grey, width: 1.5, dash: 'dash' } },
        { type: 'line', xref: 'x', yref: 'paper',
          x0: hiLog, x1: hiLog, y0: 0, y1: 1,
          line: { color: C.grey, width: 1.5, dash: 'dash' } },
      ],
      annotations: [
        { x: hiLog, y: 1.06, yref: 'paper',
          text: 'typical range ends ' + hiLog.toFixed(2),
          showarrow: false, font: { color: C.grey, size: 11 },
          xanchor: 'right' },
      ],
    },
    PLOTLY_CONFIG
  );

  /* ---- Box plot row (third row) ---------------------------------------
     Same convention as Section 1 box plots. X-range matches the dot-rule
     row above so the box stays aligned with the colored dots, and the
     vermilion outlier dots beyond the whiskers are visible even at
     extreme injected magnitudes.
  ---------------------------------------------------------------------- */
  Plotly.react('s2-bp-raw',
    [{
      type: 'box',
      x: raw,
      y0: 0,
      orientation: 'h',
      width: 0.7,
      boxpoints: 'outliers',
      marker: { color: C.verm, size: 8, opacity: 0.95,
                line: { color: 'white', width: 1 } },
      line: { color: C.blue, width: 2.5 },
      fillcolor: 'rgba(0, 114, 178, 0.30)',
      hovertemplate: 'one household: %{x:$,.0f}<extra></extra>',
      name: '',
    }],
    {
      margin: { t: 10, r: 20, b: 50, l: 10 },
      font: FONT,
      xaxis: { title: 'value ($)', range: [0, rawXMaxBottom], tickformat: '$,.0s' },
      yaxis: { visible: false, fixedrange: true, range: [-1, 1] },
      showlegend: false,
    },
    PLOTLY_CONFIG
  );
  Plotly.react('s2-bp-log',
    [{
      type: 'box',
      x: logged,
      y0: 0,
      orientation: 'h',
      width: 0.7,
      boxpoints: 'outliers',
      marker: { color: C.verm, size: 8, opacity: 0.95,
                line: { color: 'white', width: 1 } },
      line: { color: C.sky, width: 2.5 },
      fillcolor: 'rgba(86, 180, 233, 0.30)',
      hovertemplate: 'one household: ln(value) = %{x:.2f}<extra></extra>',
      name: '',
    }],
    {
      margin: { t: 10, r: 20, b: 50, l: 10 },
      font: FONT,
      xaxis: { title: 'ln(value)', range: [logXMinBottom, logXMaxBottom] },
      yaxis: { visible: false, fixedrange: true, range: [-1, 1] },
      showlegend: false,
    },
    PLOTLY_CONFIG
  );

  /* ---- Readouts ---- */
  document.getElementById('s2-mean-raw').textContent   = fmt$(meanRaw);
  document.getElementById('s2-mean-log').textContent   = fmt2(meanLog);
  document.getElementById('s2-median-raw').textContent = fmt$(medRaw);
  document.getElementById('s2-median-log').textContent = fmt2(medLog);
  document.getElementById('s2-gap-raw').textContent    = fmt$(meanRaw - medRaw);
  document.getElementById('s2-gap-log').textContent    = fmt2(meanLog - medLog);
  document.getElementById('s2-skew-raw').textContent   = fmt2(skewRaw);
  document.getElementById('s2-skew-log').textContent   = fmt2(skewLog);
  document.getElementById('s2-out-raw').textContent    = fmt0(outRaw);
  document.getElementById('s2-out-log').textContent    = fmt0(outLog);
  document.getElementById('s2-ratio-raw').textContent  = fmtRatio(ratioRaw);
  document.getElementById('s2-ratio-log').textContent  = ratioLog.toFixed(2) + ' log-units';
}

/* ------------------------------------------------------------------------- *
 * 6. Section 3: hockey-stick time series                                    *
 * ------------------------------------------------------------------------- */

function olsLogLinear(years, values) {
  // Fit ln(y) = a + b * year.
  const n = years.length;
  if (n < 2) return null;
  const ly = values.map(v => Math.log(v));
  const xMean = years.reduce((s, x) => s + x, 0) / n;
  const yMean = ly.reduce((s, y) => s + y, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = years[i] - xMean;
    const dy = ly[i] - yMean;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  const b = sxy / sxx;
  const a = yMean - b * xMean;
  // R^2 in log-space
  let ssRes = 0;
  for (let i = 0; i < n; i++) {
    const yhat = a + b * years[i];
    const e = ly[i] - yhat;
    ssRes += e * e;
  }
  const r2 = syy > 0 ? 1 - ssRes / syy : 1;
  const annualRate = Math.exp(b) - 1; // continuous slope -> annual growth rate
  return { a, b, r2, annualRate };
}

function rollingGrowth(years, values, window) {
  // For each year y at index i, find the index j such that years[j] is the
  // closest year >= years[i] - window. Compute (P[i] / P[j])^(1/(years[i]-years[j])) - 1.
  const out = { years: [], rates: [] };
  for (let i = 0; i < years.length; i++) {
    const targetYear = years[i] - window;
    let j = -1;
    for (let k = i - 1; k >= 0; k--) {
      if (years[k] <= targetYear) { j = k; break; }
    }
    if (j < 0) continue;
    const dt = years[i] - years[j];
    if (dt <= 0) continue;
    const rate = Math.pow(values[i] / values[j], 1 / dt) - 1;
    out.years.push(years[i]);
    out.rates.push(rate);
  }
  return out;
}

function renderS3() {
  if (!window.Plotly || !window.GDP_DATA) return;
  const s = state.s3;
  const data = window.GDP_DATA;
  const selected = Object.keys(s.countries).filter(c => s.countries[c]);

  /* ---- Main time series ---- */
  const traces = [];
  selected.forEach(country => {
    const series = data.series[country];
    if (!series) return;
    traces.push({
      type: 'scatter', mode: 'lines+markers',
      x: data.years, y: series,
      name: country,
      line: { color: COUNTRY_COLOR[country], width: 2.4, dash: COUNTRY_DASH[country] },
      marker: { size: 5, color: COUNTRY_COLOR[country] },
      hovertemplate: country + '<br>%{x}: %{y:$,.0f}<extra></extra>',
    });
    if (s.trend) {
      const fit = olsLogLinear(data.years, series);
      if (fit) {
        const yHat = data.years.map(y => Math.exp(fit.a + fit.b * y));
        traces.push({
          type: 'scatter', mode: 'lines',
          x: data.years, y: yHat,
          name: country + ' trend',
          line: { color: COUNTRY_COLOR[country], width: 1.5, dash: 'longdash' },
          opacity: 0.55,
          hoverinfo: 'skip',
          showlegend: false,
        });
      }
    }
  });

  const isLog = s.axis === 'log';
  const layoutMain = {
    margin: { t: 20, r: 20, b: 50, l: 70 },
    font: FONT,
    xaxis: { title: 'year', dtick: 20 },
    yaxis: isLog ? {
      title: 'GDP per capita (log scale)',
      type: 'log',
      tickvals: [500, 1000, 2000, 5000, 10000, 20000, 50000, 100000],
      ticktext: ['$500', '$1k', '$2k', '$5k', '$10k', '$20k', '$50k', '$100k'],
    } : {
      title: 'GDP per capita',
      type: 'linear',
      tickformat: '$,.0s',
    },
    legend: { orientation: 'h', y: -0.2 },
    hovermode: 'x unified',
  };
  Plotly.react('s3-plot-main', traces.length ? traces : [{ type: 'scatter', x: [], y: [] }],
               layoutMain, PLOTLY_CONFIG);

  /* ---- Optional rolling-rate panel ---- */
  const rollingFig = document.getElementById('s3-rolling-fig');
  if (s.rolling) {
    rollingFig.hidden = false;
    const rollTraces = [];
    selected.forEach(country => {
      const series = data.series[country];
      if (!series) return;
      const r = rollingGrowth(data.years, series, s.window);
      rollTraces.push({
        type: 'scatter', mode: 'lines+markers',
        x: r.years, y: r.rates.map(v => v * 100),
        name: country,
        line: { color: COUNTRY_COLOR[country], width: 2, dash: COUNTRY_DASH[country] },
        marker: { size: 4, color: COUNTRY_COLOR[country] },
        hovertemplate: country + '<br>%{x}: %{y:.2f}%<extra></extra>',
      });
    });
    Plotly.react('s3-plot-rolling', rollTraces.length ? rollTraces : [{ type: 'scatter', x: [], y: [] }],
      {
        margin: { t: 20, r: 20, b: 40, l: 60 },
        font: FONT,
        xaxis: { title: 'year', dtick: 20 },
        yaxis: { title: 'annualized rate (%)', zeroline: true, zerolinecolor: '#bbb', zerolinewidth: 1, ticksuffix: '%' },
        legend: { orientation: 'h', y: -0.25 },
        shapes: [{
          type: 'line', xref: 'paper', x0: 0, x1: 1, y0: 0, y1: 0,
          line: { color: '#bbb', width: 1 },
        }],
      },
      PLOTLY_CONFIG
    );
  } else {
    rollingFig.hidden = true;
  }

  /* ---- Stats table & summary sentence ---- */
  const tbody = document.getElementById('s3-stats-body');
  tbody.innerHTML = '';
  const fits = {};
  selected.forEach(country => {
    const series = data.series[country];
    if (!series) return;
    const fit = olsLogLinear(data.years, series);
    fits[country] = fit;
    const tr = document.createElement('tr');
    tr.innerHTML = '<td>' + country + '</td>'
                 + '<td class="num">' + (fit ? fmtPct(fit.annualRate) : '—') + '</td>'
                 + '<td class="num">' + (fit ? fmt3(fit.r2) : '—') + '</td>';
    tbody.appendChild(tr);
  });

  const summary = document.getElementById('s3-summary');
  if (selected.length === 0) {
    summary.textContent = 'Pick at least one country.';
  } else {
    const parts = selected.map(c => {
      const f = fits[c];
      if (!f) return '';
      const rateTxt = fmtPct(f.annualRate);
      const r2Txt = f.r2.toFixed(2);
      const stability = f.r2 > 0.97 ? 'a remarkably stable rate'
                      : f.r2 > 0.90 ? 'a roughly stable rate'
                                    : 'a visibly bending growth path';
      return c + ' grew at ' + rateTxt + '/yr (R² = ' + r2Txt + ') — ' + stability;
    }).filter(Boolean);
    summary.innerHTML = '<strong>1820–2020 fit.</strong> ' + parts.join('. ') + '.';
  }
}

/* ------------------------------------------------------------------------- *
 * 7. Wiring & bootstrap                                                     *
 * ------------------------------------------------------------------------- */

function $(id) { return document.getElementById(id); }

function wireSection1() {
  const muIn  = $('s1-mu');
  const muOut = $('s1-mu-out');
  const sgIn  = $('s1-sigma');
  const sgOut = $('s1-sigma-out');
  const nIn   = $('s1-n');
  const nOut  = $('s1-n-out');

  function syncReadouts() {
    muOut.value = (+muIn.value).toFixed(2);
    sgOut.value = (+sgIn.value).toFixed(2);
    nOut.value  = (+nIn.value).toLocaleString();
  }
  function pull() {
    state.s1.mu    = +muIn.value;
    state.s1.sigma = +sgIn.value;
    state.s1.n     = +nIn.value;
    state.s1.base  = document.querySelector('input[name="s1-base"]:checked').value;
    syncReadouts();
    renderS1();
  }
  [muIn, sgIn, nIn].forEach(el => el.addEventListener('input', pull));
  document.querySelectorAll('input[name="s1-base"]').forEach(el => el.addEventListener('change', pull));

  $('s1-reseed').addEventListener('click', () => {
    state.s1.seed = (Math.random() * 2 ** 31) >>> 0;
    renderS1();
  });

  document.querySelectorAll('[data-s1-preset]').forEach(btn => {
    btn.addEventListener('click', () => {
      const preset = btn.getAttribute('data-s1-preset');
      const cfg = preset === 'low'    ? { mu: 10, sigma: 0.30, n: 100 }
                : preset === 'high'   ? { mu: 10, sigma: 1.00, n: 100 }
                : preset === 'pareto' ? { mu: 10, sigma: 1.40, n: 100 }
                : null;
      if (!cfg) return;
      muIn.value = cfg.mu;
      sgIn.value = cfg.sigma;
      nIn.value  = cfg.n;
      pull();
    });
  });

  syncReadouts();
}

function wireSection2() {
  const muIn  = $('s2-mu');
  const muOut = $('s2-mu-out');
  const sgIn  = $('s2-sigma');
  const sgOut = $('s2-sigma-out');
  const nIn   = $('s2-n');
  const nOut  = $('s2-n-out');
  const noIn  = $('s2-nout');
  const noOut = $('s2-nout-out');
  const mgIn  = $('s2-mag');
  const mgOut = $('s2-mag-out');

  function syncReadouts() {
    muOut.value = (+muIn.value).toFixed(2);
    sgOut.value = (+sgIn.value).toFixed(2);
    nOut.value  = (+nIn.value).toLocaleString();
    noOut.value = noIn.value;
    mgOut.value = mgIn.value + '×';
  }
  function pull() {
    state.s2.mu    = +muIn.value;
    state.s2.sigma = +sgIn.value;
    state.s2.n     = +nIn.value;
    state.s2.nout  = +noIn.value;
    state.s2.mag   = +mgIn.value;
    state.s2.side  = document.querySelector('input[name="s2-side"]:checked').value;
    syncReadouts();
    renderS2();
  }
  [muIn, sgIn, nIn, noIn, mgIn].forEach(el => el.addEventListener('input', pull));
  document.querySelectorAll('input[name="s2-side"]').forEach(el => el.addEventListener('change', pull));

  $('s2-reseed').addEventListener('click', () => {
    state.s2.seed = (Math.random() * 2 ** 31) >>> 0;
    renderS2();
  });

  syncReadouts();
}

function wireSection3() {
  document.querySelectorAll('input[name="s3-axis"]').forEach(el => {
    el.addEventListener('change', () => { state.s3.axis = el.value; renderS3(); });
  });
  document.querySelectorAll('[data-s3-country]').forEach(el => {
    const c = el.getAttribute('data-s3-country');
    el.addEventListener('change', () => { state.s3.countries[c] = el.checked; renderS3(); });
  });
  $('s3-trend').addEventListener('change', e => { state.s3.trend = e.target.checked; renderS3(); });
  $('s3-rolling').addEventListener('change', e => { state.s3.rolling = e.target.checked; renderS3(); });

  const win = $('s3-window');
  const winOut = $('s3-window-out');
  win.addEventListener('input', () => {
    state.s3.window = +win.value;
    winOut.value = win.value;
    if (state.s3.rolling) renderS3();
  });
  winOut.value = win.value;
}

function plotlyMissing() {
  const msg = 'Plotly failed to load. Please check your network connection and refresh.';
  document.querySelectorAll('.plot').forEach(el => {
    el.innerHTML = '<p style="padding:1rem;color:#D55E00;font-weight:600">' + msg + '</p>';
  });
}

function init() {
  if (!window.Plotly) {
    plotlyMissing();
    return;
  }
  wireSection1();
  wireSection2();
  wireSection3();
  renderS1();
  renderS2();
  renderS3();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

})();
