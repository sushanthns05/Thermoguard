// Thin client for the THERMOGUARD API. Every value shown in the UI comes from these calls.

export const API_BASE = (import.meta.env.VITE_API_BASE || "http://localhost:8000/api/v1").replace(/\/$/, "");

export class ApiError extends Error {
  constructor(message, status, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

// Replay: when set, every request asks the API for the data as it stood at that real reading.
const REPLAY_HEADER = "X-Replay-At";
let replayAt = null;
let onUnauthorized = null;
const getCache = new Map();
const inflight = new Map();
export function setReplayAt(iso) {
  replayAt = iso || null;
}
export function getReplayAt() {
  return replayAt;
}
export function setUnauthorizedHandler(fn) {
  onUnauthorized = fn;
}
export function clearApiCache() {
  getCache.clear();
}

function readAuthToken() {
  try {
    return JSON.parse(localStorage.getItem("tg-auth-session") || "null")?.token || null;
  } catch {
    return null;
  }
}

async function request(method, path, { params, body, replay = true, auth = true, cache = true, force = false, timeoutMs } = {}) {
  const url = new URL(API_BASE + path);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, v);
    }
  }
  const replayKey = replay && replayAt ? replayAt : "latest";
  const cacheKey = `${replayKey}::${url.pathname}${url.search}`;
  if (method === "GET" && cache) {
    if (!force && getCache.has(cacheKey)) return getCache.get(cacheKey);
    if (!force && inflight.has(cacheKey)) return inflight.get(cacheKey);
  }

  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (replay && replayAt) headers[REPLAY_HEADER] = replayAt;
  if (auth) {
    const token = readAuthToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }
  const controller = timeoutMs ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  const run = (async () => {
    let res;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller?.signal,
      });
    } catch (err) {
      throw new ApiError(`Cannot reach the API at ${API_BASE}`, 0, null);
    } finally {
      if (timer) clearTimeout(timer);
    }
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) {
      if (res.status === 401 && path !== "/auth/login") onUnauthorized?.();
      const detail = data && data.detail ? (typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail)) : res.statusText;
      throw new ApiError(detail, res.status, data);
    }
    if (method === "GET" && cache) getCache.set(cacheKey, data);
    else if (method !== "GET") getCache.clear();
    return data;
  })();

  if (method === "GET" && cache) {
    inflight.set(cacheKey, run);
    try {
      return await run;
    } finally {
      if (inflight.get(cacheKey) === run) inflight.delete(cacheKey);
    }
  }
  return run;
}

export const api = {
  clearCache: clearApiCache,
  health: () => request("GET", "/health", { cache: false }),
  meta: () => request("GET", "/meta"),
  overview: (range, replay = true, force = false) => request("GET", "/overview", { params: { range }, replay, force }),
  racks: (params) => request("GET", "/racks", { params }),
  rack: (id, range) => request("GET", `/racks/${encodeURIComponent(id)}`, { params: { range } }),
  // A specific heatmap reading defines its own moment, so it is requested without the replay header.
  heatmap: (timestamp) => request("GET", "/heatmap", { params: { timestamp }, replay: !timestamp }),
  // Predictions are derived from the current replay reading by default; pass
  // replay=false for a static snapshot at the latest reading.
  predictions: (replay = true) => request("GET", "/predictions", { replay }),
  prediction: (id) => request("GET", `/predictions/${encodeURIComponent(id)}`),
  recommendations: (params) => request("GET", "/recommendations", { params }),
  acknowledge: (id) => request("POST", `/recommendations/${encodeURIComponent(id)}/acknowledge`),
  dismiss: (id) => request("POST", `/recommendations/${encodeURIComponent(id)}/dismiss`),
  optimizationSummary: () => request("GET", "/optimization/summary"),
  energy: (range) => request("GET", "/energy", { params: { range }, replay: false }),
  alerts: (params) => request("GET", "/alerts", { params }),
  unreadCount: () => request("GET", "/alerts/unread-count"),
  markRead: (ids) => request("POST", "/alerts/read", { body: ids ? { ids } : {} }),
  timeline: () => request("GET", "/timeline", { replay: false, cache: false }),
  airflowLoop: (rack_id) => request("GET", "/airflow-loop", { params: { rack_id } }),
  settings: () => request("GET", "/settings", { replay: false, cache: false, timeoutMs: 8000 }),
  saveSettings: (body) => request("POST", "/settings", { body, replay: false, timeoutMs: 8000 }),
  me: () => request("GET", "/auth/me", { replay: false, cache: false, timeoutMs: 8000 }),
  login: (email, password) => request("POST", "/auth/login", { body: { email, password }, replay: false, auth: false, timeoutMs: 8000 }),
};

/** Subscribe to SSE; `onIngest` fires only when the backend ingests new real data. */
export function subscribe(onIngest, onState) {
  if (!("EventSource" in window)) return () => {};
  let es;
  let closed = false;
  const open = () => {
    es = new EventSource(API_BASE + "/stream");
    es.onopen = () => onState?.("connected");
    es.onerror = () => onState?.("reconnecting");
    es.addEventListener("data_ingested", (ev) => onIngest(JSON.parse(ev.data)));
  };
  open();
  return () => {
    closed = true;
    es?.close();
  };
}
