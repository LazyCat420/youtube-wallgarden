// Shared node:vm boot for app.js tests: the browser globals stubbed, state
// reset to a bare profile. Copied from pool_hygiene.test.mjs so new suites do
// not each carry their own drifting copy.
import fs from "node:fs";
import vm from "node:vm";

const qualitySrc = fs.readFileSync(new URL("../app/qualityScoring.js", import.meta.url), "utf8");
const trustSrc = fs.readFileSync(new URL("../app/channelTrust.js", import.meta.url), "utf8");
const musicSeedsSrc = fs.readFileSync(new URL("../app/musicSeeds.js", import.meta.url), "utf8");
const src = fs.readFileSync(new URL("../app/app.js", import.meta.url), "utf8");

const stubEl = new Proxy({}, {
  get: (t, k) => k === "classList" ? { add(){}, remove(){}, toggle(){} }
    : k === "dataset" ? {} : k === "style" ? {}
    : typeof k === "string" && ["appendChild","addEventListener","removeChild","insertBefore","setAttribute","append","remove","click","focus"].includes(k) ? () => {}
    : k === "children" ? [] : k === "innerHTML" ? "" : undefined,
  set: () => true,
});
const doc = {
  addEventListener: () => {}, getElementById: () => null,
  querySelector: () => null, querySelectorAll: () => [],
  createElement: () => stubEl, body: stubEl, documentElement: stubEl,
};

export function boot(overrides = {}) {
  const store = new Map();
  const fetchCalls = [];
  const ctx = {
    console,
    document: overrides.document || doc,
    window: overrides.window || { addEventListener: () => {}, removeEventListener: () => {}, location: { href: "" }, open: () => {} },
    setTimeout: overrides.setTimeout || setTimeout,
    clearTimeout: overrides.clearTimeout || clearTimeout,
    setInterval: overrides.setInterval || (() => 0),
    clearInterval: overrides.clearInterval || clearInterval,
    requestAnimationFrame: overrides.requestAnimationFrame || ((fn) => { fn(); return 1; }),
    cancelAnimationFrame: overrides.cancelAnimationFrame || (() => {}),
    requestIdleCallback: overrides.requestIdleCallback || ((fn) => { fn({ didTimeout: false, timeRemaining: () => 50 }); return 1; }),
    fetch: overrides.fetch || (async (url, opts) => { fetchCalls.push({ url, opts }); return { ok: true, json: async () => ({}) }; }),
    IntersectionObserver: class { observe(){} unobserve(){} disconnect(){} },
    AbortSignal: overrides.AbortSignal || (typeof AbortSignal !== "undefined" ? AbortSignal : { timeout: () => undefined }),
    AbortController: overrides.AbortController || AbortController,
    localStorage: overrides.localStorage || {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k),
    },
    graphUpsertNode: () => "n", graphUpsertEdge: () => "e",
    graphPropagateNegative: () => {}, graphProcessRating: () => {},
    graphProcessWatch: () => {}, graphScoreVideo: () => 0,
    ...(overrides.globals || {}),
  };
  if (overrides.selfWindow) { ctx.window = ctx; ctx.self = ctx; }
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(qualitySrc, ctx);
  vm.runInContext(trustSrc, ctx);
  vm.runInContext(musicSeedsSrc, ctx);
  if (ctx.window && ctx.window !== ctx) {
    if (ctx.window.WGQuality) ctx.WGQuality = ctx.window.WGQuality;
    if (ctx.window.WGChannelTrust) ctx.WGChannelTrust = ctx.window.WGChannelTrust;
    if (ctx.window.WGMusicSeeds) ctx.WGMusicSeeds = ctx.window.WGMusicSeeds;
  }
  vm.runInContext(src, ctx);
  const get = (name) => vm.runInContext(name, ctx);
  const state = get("state");
  for (const k of Object.keys(state)) delete state[k];
  Object.assign(state, {
    topicSignals: {}, agentQueue: [], topics: [], burnedQueries: [],
    dislikedTopics: [], dislikedTopicsMeta: {}, likedTopics: [],
    smartFeedTopicsQueue: [], smartFeedUsedTopics: [], smartFeedVideos: [],
    smartFeedSuggestionPool: [], minedVideos: {}, ratingStates: {},
    groundingVerdicts: {}, searchHistory: [], cache: { videos: {} },
    ontologyGraph: { nodes: {}, edges: {} }, settings: {}, videoRatings: {},
    feedMix: { shown: [] }, blockedChannels: [], watchedHistory: {},
    candidateClassificationCache: {}, topicPolicies: {}, likedVideos: [],
    channels: [], queue: [], playlists: {}, profiles: ["default"], currentProfile: "default",
  });
  return { get, state, store, fetchCalls, ctx };
}

// Copy a VM-realm value into this realm so deepStrictEqual compares shapes,
// not prototypes.
export const plain = (v) => JSON.parse(JSON.stringify(v));

// Grid harness for the first-row paint tests: a booted app whose document
// holds a suggestions grid the batch/paint path writes cards and skeletons into.
export function bootFeedDom() {
  const elements = new Map();
  const makeEl = (tag) => {
    const el = {
      tagName: tag.toUpperCase(), children: [], parentNode: null, className: "",
      style: {}, dataset: {}, _id: "", _attrs: new Map(),
      classList: { _s: new Set(), add(...c){ c.forEach(x => this._s.add(x)); }, remove(...c){ c.forEach(x => this._s.delete(x)); }, contains(c){ return this._s.has(c); } },
      get id() { return this._id; },
      set id(v) { if (this._id) elements.delete(this._id); this._id = v; if (v) elements.set(v, this); },
      get nextSibling() { if (!this.parentNode) return null; const i = this.parentNode.children.indexOf(this); return i >= 0 ? (this.parentNode.children[i + 1] || null) : null; },
      setAttribute(k, v) { this._attrs.set(k, String(v)); if (k === "id") this.id = String(v); },
      getAttribute(k) { return this._attrs.get(k) || null; },
      appendChild(c) {
        if (c && c._frag) { c.children.slice().forEach(x => this.appendChild(x)); c.children = []; return c; }
        c.parentNode = this; this.children.push(c); return c;
      },
      insertBefore(c, ref) {
        if (c && c._frag) { c.children.slice().forEach(x => this.insertBefore(x, ref)); c.children = []; return c; }
        c.parentNode = this;
        const i = this.children.indexOf(ref);
        if (i >= 0) this.children.splice(i, 0, c); else this.children.push(c);
        return c;
      },
      remove() {
        if (this.parentNode) { const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null; }
        if (this._id && elements.get(this._id) === this) elements.delete(this._id);
      },
      querySelectorAll(sel) { return sel === ".skeleton-card" ? this.children.filter(c => /skeleton-card/.test(c.className)) : []; },
      querySelector() { return null; },
      addEventListener() {},
      set innerHTML(v) { this._html = v; },
      get innerHTML() { return this._html || ""; },
    };
    return el;
  };
  const root = makeEl("div");
  const grid = makeEl("div"); grid.id = "suggestions-grid"; root.appendChild(grid);
  const statusEl = makeEl("span"); statusEl.id = "dashboard-status-text"; root.appendChild(statusEl);
  const { get, state, ctx, store } = boot();
  ctx.document = {
    getElementById: id => elements.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: makeEl,
    createDocumentFragment: () => ({ _frag: true, children: [], appendChild(c) { this.children.push(c); return c; } }),
    addEventListener() {},
  };
  return { get, state, ctx, store, makeEl, grid };
}
