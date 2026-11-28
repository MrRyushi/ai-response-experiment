'use strict';

/* ==========================================================================
   CONFIGURATION
   --------------------------------------------------------------------------
   Paste your Google Apps Script Web App URL here (see google-apps-script.js
   or README.md). It looks like:
   https://script.google.com/macros/s/AKfycb.../exec
   ========================================================================== */
const GOOGLE_SHEETS_WEBHOOK_URL = "https://script.google.com/macros/s/AKfycbxxgI68E4PVH2iX0kIadA_lgsPboHj-_eCpJsCZw4o1YbPsUUFegYju_o-cXs2cA7Y94w/exec";

const RESPONSES_URL = "./responses.txt";   // relative path for Vercel static hosting
const THINKING_DELAY_MS = 700;             // simulated "generating" delay on Retry
const SUBMIT_TIMEOUT_MS = 15000;           // abort the webhook request after this long
const EXPECTED_COMBINATIONS = 8;           // 2 x 2 x 2

// Add ?debug=1 to the URL to show each response's combination code on screen.
const DEBUG = new URLSearchParams(window.location.search).has("debug");

const TRAITS = {
  structure:   { paragraph: { letter: "P", label: "Paragraph-based" }, list:    { letter: "L", label: "List-based" } },
  length:      { concise:   { letter: "C", label: "Concise" },         verbose: { letter: "V", label: "Verbose" } },
  orientation: { task:      { letter: "T", label: "Task-oriented" },   social:  { letter: "S", label: "Social-oriented" } },
};

/* ==========================================================================
   STATE
   ========================================================================== */
const state = {
  participantId: null,
  sessionStartedAt: null,
  mode: "single",
  responses: {},   // code -> { code, traits, body, label }
  codes: [],
  single: { order: [], idx: 0, retries: 0, busy: false },
  double: { deck: [], idx: 0, retries: 0, busy: false, preferred: null, preferredSide: null },
  submitting: false,
  submitted: false,
};

/* ==========================================================================
   DOM
   ========================================================================== */
const $ = (id) => document.getElementById(id);
const el = {
  body: document.body,
  modeBtns: document.querySelectorAll(".mode-btn"),
  singlePanel: $("singlePanel"),
  doublePanel: $("doublePanel"),
  singleContent: $("singleContent"),
  singleRetryBtn: $("singleRetryBtn"),
  copyBtn: $("copyBtn"),
  cards: document.querySelectorAll(".compare-card"),
  cardContent: [$("cardContent0"), $("cardContent1")],
  preferBtns: document.querySelectorAll(".prefer-btn"),
  doubleRetryBtn: $("doubleRetryBtn"),
  prefStatus: $("prefStatus"),
  submitBtn: $("submitBtn"),
  downloadBtn: $("downloadBtn"),
  statusLine: $("statusLine"),
  participantLabel: $("participantLabel"),
  startOverlay: $("startOverlay"),
  startForm: $("startForm"),
  pidInput: $("pidInput"),
  startBtn: $("startBtn"),
  loadError: $("loadError"),
  doneOverlay: $("doneOverlay"),
  doneSummary: $("doneSummary"),
  doneDownloadBtn: $("doneDownloadBtn"),
};

/* ==========================================================================
   UTILITIES
   ========================================================================== */
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function generateParticipantId() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return "P-" + Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

function escapeHtml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function plural(n, one, many) { return `${n} ${n === 1 ? one : many}`; }

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

function restartAnimation(node) {
  node.classList.remove("fade-in");
  void node.offsetWidth; // force reflow
  node.classList.add("fade-in");
}

/* ==========================================================================
   RESPONSES.TXT PARSER
   ========================================================================== */
function parseResponses(text) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const found = [];
  let cur = null;
  let inBody = false;

  lines.forEach((line, i) => {
    const start = line.match(/^===\s*RESPONSE:\s*([A-Z]-[A-Z]-[A-Z])\s*===\s*$/);
    if (start) {
      if (cur) throw new Error(`Line ${i + 1}: new RESPONSE block before previous one was closed with === END ===`);
      cur = { code: start[1], meta: {}, body: [] };
      inBody = false;
      return;
    }
    if (/^===\s*END\s*===\s*$/.test(line)) {
      if (!cur) throw new Error(`Line ${i + 1}: === END === without a matching RESPONSE block`);
      found.push(cur);
      cur = null;
      return;
    }
    if (!cur) return; // comments / blank lines outside blocks
    if (!inBody) {
      if (line.trim() === "---") { inBody = true; return; }
      const m = line.match(/^\s*(\w+)\s*:\s*(.+?)\s*$/);
      if (m) cur.meta[m[1].toLowerCase()] = m[2].toLowerCase();
      return;
    }
    cur.body.push(line);
  });
  if (cur) throw new Error(`RESPONSE ${cur.code} is missing its closing === END ===`);

  const map = {};
  for (const r of found) {
    const traits = {};
    let expectedCode = [];
    for (const dim of Object.keys(TRAITS)) {
      const value = r.meta[dim];
      if (!value || !TRAITS[dim][value]) throw new Error(`RESPONSE ${r.code}: invalid or missing "${dim}" (got "${value}")`);
      traits[dim] = value;
      expectedCode.push(TRAITS[dim][value].letter);
    }
    expectedCode = expectedCode.join("-");
    if (expectedCode !== r.code) throw new Error(`RESPONSE ${r.code}: code does not match its traits (expected ${expectedCode})`);
    if (map[r.code]) throw new Error(`Duplicate RESPONSE ${r.code}`);
    const body = r.body.join("\n").trim();
    if (!body) throw new Error(`RESPONSE ${r.code} has an empty body`);
    map[r.code] = { code: r.code, traits, body, label: labelFor(traits) };
  }
  const count = Object.keys(map).length;
  if (count !== EXPECTED_COMBINATIONS) throw new Error(`Expected ${EXPECTED_COMBINATIONS} combinations, found ${count}`);
  return map;
}

function labelFor(traits) {
  return Object.keys(TRAITS).map((dim) => TRAITS[dim][traits[dim]].label).join(" / ");
}

/* ==========================================================================
   MINI MARKDOWN RENDERER  (**bold**, `code`, ### headings, - bullets, 1. lists)
   ========================================================================== */
function renderInline(s) {
  return escapeHtml(s)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>");
}

function renderMarkdown(src) {
  let html = "";
  let list = null;
  let para = [];
  const flushPara = () => { if (para.length) { html += `<p>${renderInline(para.join(" "))}</p>`; para = []; } };
  const closeList = () => { if (list) { html += `</${list}>`; list = null; } };
  const openList = (tag) => { if (list !== tag) { closeList(); html += `<${tag}>`; list = tag; } };

  for (const raw of src.split("\n")) {
    const line = raw.trim();
    let m;
    if (!line) { flushPara(); closeList(); continue; }
    if ((m = line.match(/^#{1,6}\s+(.*)$/))) { flushPara(); closeList(); html += `<h3>${renderInline(m[1])}</h3>`; continue; }
    if ((m = line.match(/^[-*]\s+(.*)$/)))    { flushPara(); openList("ul"); html += `<li>${renderInline(m[1])}</li>`; continue; }
    if ((m = line.match(/^\d+[.)]\s+(.*)$/))) { flushPara(); openList("ol"); html += `<li>${renderInline(m[1])}</li>`; continue; }
    closeList();
    para.push(line);
  }
  flushPara();
  closeList();
  return html;
}

function plainText(src) {
  return src.replace(/\*\*(.+?)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1").replace(/^#{1,6}\s+/gm, "");
}

const THINKING_HTML = '<div class="thinking" aria-label="Generating response"><span></span><span></span><span></span></div>';

/* ==========================================================================
   SINGLE RESPONSE MODE
   Each session starts on a random permutation of all 8 combinations. Retry
   steps through it; when exhausted, a new permutation is drawn whose first
   item is never the response just shown (no immediate repeats).
   ========================================================================== */
function initSingle() {
  state.single.order = shuffle(state.codes);
  state.single.idx = 0;
  renderSingle(false);
}

function currentSingleCode() { return state.single.order[state.single.idx]; }

function advanceSingle() {
  const s = state.single;
  s.idx++;
  if (s.idx >= s.order.length) {
    const last = s.order[s.order.length - 1];
    s.order = shuffle(state.codes);
    if (s.order[0] === last) [s.order[0], s.order[1]] = [s.order[1], s.order[0]];
    s.idx = 0;
  }
}

function renderSingle(animate = true) {
  const r = state.responses[currentSingleCode()];
  const tag = DEBUG ? `<span class="debug-tag single-debug">${r.code} · ${escapeHtml(r.label)}</span>` : "";
  el.singleContent.innerHTML = tag + renderMarkdown(r.body);
  el.singleContent.dataset.code = r.code;
  if (animate) restartAnimation(el.singleContent);
}

async function onSingleRetry() {
  if (state.single.busy || state.submitted) return;
  state.single.busy = true;
  state.single.retries++;
  el.singleRetryBtn.disabled = true;
  el.singleContent.innerHTML = THINKING_HTML;
  advanceSingle();
  await wait(THINKING_DELAY_MS);
  renderSingle();
  state.single.busy = false;
  el.singleRetryBtn.disabled = state.submitted;
}

/* ==========================================================================
   PAIRED RESPONSE MODE
   All C(8,2) = 28 unique pairs of DIFFERENT combinations are shuffled into a
   deck (left/right placement randomised per pair). Retry deals the next pair;
   when the deck runs out it is reshuffled, never repeating the pair just shown.
   ========================================================================== */
function buildPairDeck(previousPair) {
  const pairs = [];
  for (let i = 0; i < state.codes.length; i++) {
    for (let j = i + 1; j < state.codes.length; j++) {
      const p = [state.codes[i], state.codes[j]];
      pairs.push(Math.random() < 0.5 ? p : [p[1], p[0]]);
    }
  }
  const deck = shuffle(pairs);
  if (previousPair && samePair(deck[0], previousPair)) [deck[0], deck[1]] = [deck[1], deck[0]];
  return deck;
}

function samePair(a, b) { return (a[0] === b[0] && a[1] === b[1]) || (a[0] === b[1] && a[1] === b[0]); }

function currentPair() { return state.double.deck[state.double.idx]; }

function initDouble() {
  state.double.deck = buildPairDeck(null);
  state.double.idx = 0;
  renderDouble(false);
}

function advanceDouble() {
  const d = state.double;
  const prev = currentPair();
  d.idx++;
  if (d.idx >= d.deck.length) {
    d.deck = buildPairDeck(prev);
    d.idx = 0;
  }
}

function renderDouble(animate = true) {
  const pair = currentPair();
  if (pair[0] === pair[1]) throw new Error("Invariant violated: identical combinations paired"); // defensive
  pair.forEach((code, side) => {
    const r = state.responses[code];
    const card = el.cards[side];
    card.dataset.code = code;
    card.classList.remove("is-chosen", "is-dimmed");
    el.preferBtns[side].textContent = "I prefer this response";
    el.preferBtns[side].disabled = state.submitted;
    const head = card.querySelector(".card-head");
    head.innerHTML = `<span>Response ${side + 1}</span>` + (DEBUG ? `<span class="debug-tag">${r.code}</span>` : "");
    el.cardContent[side].innerHTML = renderMarkdown(r.body);
    if (animate) restartAnimation(el.cardContent[side]);
  });
}

async function onDoubleRetry() {
  if (state.double.busy || state.submitted) return;
  state.double.busy = true;
  state.double.retries++;
  el.doubleRetryBtn.disabled = true;
  el.preferBtns.forEach((b) => (b.disabled = true));
  el.cards.forEach((c) => c.classList.remove("is-chosen", "is-dimmed"));
  el.cardContent.forEach((c) => (c.innerHTML = THINKING_HTML));
  advanceDouble();
  await wait(THINKING_DELAY_MS);
  renderDouble();
  if (state.double.preferred) {
    el.prefStatus.textContent = "Your earlier choice is saved. Choosing again will replace it.";
  }
  state.double.busy = false;
  el.doubleRetryBtn.disabled = state.submitted;
}

function onPrefer(side) {
  if (state.double.busy || state.submitted) return;
  const code = currentPair()[side];
  state.double.preferred = code;
  state.double.preferredSide = side;
  el.cards.forEach((card, i) => {
    card.classList.toggle("is-chosen", i === side);
    card.classList.toggle("is-dimmed", i !== side);
  });
  el.preferBtns[side].textContent = "✓ Preferred";
  el.prefStatus.textContent = "Preference recorded. Retry to compare more, or submit when you're ready.";
  updateSubmitState();
}

/* ==========================================================================
   MODE SWITCHING
   ========================================================================== */
function setMode(mode) {
  state.mode = mode;
  el.body.classList.toggle("mode-double", mode === "double");
  el.singlePanel.hidden = mode !== "single";
  el.doublePanel.hidden = mode !== "double";
  el.modeBtns.forEach((b) => {
    const active = b.dataset.mode === mode;
    b.classList.toggle("is-active", active);
    b.setAttribute("aria-selected", String(active));
  });
}

/* ==========================================================================
   SUBMISSION + BACKUP LOG
   ========================================================================== */
function isWebhookConfigured() {
  return /^https:\/\//.test(GOOGLE_SHEETS_WEBHOOK_URL) && !GOOGLE_SHEETS_WEBHOOK_URL.includes("YOUR_APPS_SCRIPT");
}

function buildPayload() {
  const now = new Date();
  const pref = state.double.preferred ? state.responses[state.double.preferred] : null;
  return {
    timestamp: now.toISOString(),
    participantId: state.participantId,
    singleRetries: state.single.retries,
    doubleRetries: state.double.retries,
    preferredCombo: pref ? pref.code : "",
    preferredLabel: pref ? pref.label : "",
    sessionStartedAt: state.sessionStartedAt ? state.sessionStartedAt.toISOString() : "",
    durationSec: state.sessionStartedAt ? Math.round((now - state.sessionStartedAt) / 1000) : 0,
    userAgent: navigator.userAgent,
  };
}

function setStatus(msg, kind) {
  el.statusLine.textContent = msg;
  el.statusLine.classList.toggle("is-error", kind === "error");
  el.statusLine.classList.toggle("is-ok", kind === "ok");
}

function updateSubmitState() {
  const ready = !!state.double.preferred && !state.submitted && !state.submitting && !!state.participantId;
  el.submitBtn.disabled = !ready;
  if (!state.submitting && !state.submitted) {
    setStatus(state.double.preferred
      ? "Ready to submit. You can keep exploring both modes first if you like."
      : "Select a preferred response in Paired Response mode to enable submission.");
  }
}

function setSubmitting(on) {
  state.submitting = on;
  el.submitBtn.innerHTML = on
    ? '<span class="spinner" aria-hidden="true"></span><span class="btn-label">Submitting…</span>'
    : '<span class="btn-label">Submit &amp; Finish Experiment</span>';
  el.submitBtn.disabled = on;
  el.singleRetryBtn.disabled = on || state.submitted;
  el.doubleRetryBtn.disabled = on || state.submitted;
  el.preferBtns.forEach((b) => (b.disabled = on || state.submitted));
}

async function onSubmit() {
  if (state.submitting || state.submitted || !state.double.preferred) return;

  if (!isWebhookConfigured()) {
    setStatus("Submission is not configured (missing webhook URL). Please download the backup log and send it to the researcher.", "error");
    return;
  }

  const payload = buildPayload();
  setSubmitting(true);
  setStatus("Submitting your results…");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SUBMIT_TIMEOUT_MS);
  try {
    // Google Apps Script web apps don't return CORS headers, so we send a
    // "simple" request (text/plain body, no-cors). The JSON is read in doPost(e)
    // via e.postData.contents. The response is opaque: a resolved promise means
    // the request was delivered over the network.
    await fetch(GOOGLE_SHEETS_WEBHOOK_URL, {
      method: "POST",
      mode: "no-cors",
      cache: "no-store",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    clearTimeout(timer);
    state.submitted = true;
    state.submittedPayload = payload;
    setSubmitting(false);
    el.submitBtn.disabled = true;
    el.submitBtn.innerHTML = '<span class="btn-label">Submitted ✓</span>';
    setStatus("Submitted successfully. Thank you!", "ok");
    el.doneSummary.textContent =
      `Participant ${payload.participantId} · Single Response retries: ${payload.singleRetries} · Paired Response retries: ${payload.doubleRetries}`;
    el.doneOverlay.hidden = false;
  } catch (err) {
    clearTimeout(timer);
    setSubmitting(false);
    updateSubmitState();
    const reason = err && err.name === "AbortError" ? "The request timed out." : "Network error.";
    setStatus(`${reason} Your results were not sent. Please try again, or download the backup log and send it to the researcher.`, "error");
    console.error("Webhook submission failed:", err);
  }
}

function buildBackupText() {
  const id = state.participantId || "(no ID)";
  const p = state.submittedPayload || buildPayload();
  const pref = p.preferredCombo ? `${p.preferredCombo} (${p.preferredLabel})` : "None selected";
  return [
    `User ${id} Single Response: ${plural(p.singleRetries, "Retry", "Retries")}`,
    `User ${id} Double Response: ${plural(p.doubleRetries, "Retry", "Retries")}`,
    `User ${id} Preferred Response: ${pref}`,
    "",
    `Timestamp: ${p.timestamp}`,
    `Session Started: ${p.sessionStartedAt}`,
    `Duration (sec): ${p.durationSec}`,
    `Submitted to Google Sheets: ${state.submitted ? "Yes" : "No"}`,
    "",
  ].join("\r\n");
}

function onDownload() {
  const text = buildBackupText();
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const safeId = (state.participantId || "participant").replace(/[^A-Za-z0-9_-]+/g, "_");
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
  const a = document.createElement("a");
  a.href = url;
  a.download = `backup-log-${safeId}-${stamp}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ==========================================================================
   COPY BUTTON (cosmetic, mirrors chat UIs)
   ========================================================================== */
async function onCopy() {
  try {
    await navigator.clipboard.writeText(plainText(state.responses[currentSingleCode()].body));
    el.copyBtn.classList.add("copied");
    setTimeout(() => el.copyBtn.classList.remove("copied"), 1200);
  } catch (_) { /* clipboard unavailable - ignore */ }
}

/* ==========================================================================
   BOOT
   ========================================================================== */
async function loadResponses() {
  const res = await fetch(RESPONSES_URL, { cache: "no-store" });
  if (!res.ok) throw new Error(`Could not load ${RESPONSES_URL} (HTTP ${res.status})`);
  return parseResponses(await res.text());
}

function startSession(pid) {
  state.participantId = pid;
  state.sessionStartedAt = new Date();
  el.participantLabel.textContent = pid;
  el.startOverlay.hidden = true;
  setMode("single");
  initSingle();
  initDouble();
  updateSubmitState();
}

async function boot() {
  el.pidInput.value = generateParticipantId();

  el.modeBtns.forEach((b) => b.addEventListener("click", () => setMode(b.dataset.mode)));
  el.singleRetryBtn.addEventListener("click", onSingleRetry);
  el.doubleRetryBtn.addEventListener("click", onDoubleRetry);
  el.preferBtns.forEach((b) => b.addEventListener("click", () => onPrefer(Number(b.dataset.side))));
  el.submitBtn.addEventListener("click", onSubmit);
  el.downloadBtn.addEventListener("click", onDownload);
  el.doneDownloadBtn.addEventListener("click", onDownload);
  el.copyBtn.addEventListener("click", onCopy);

  el.startForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const pid = el.pidInput.value.trim();
    if (!pid || !el.pidInput.checkValidity()) { el.pidInput.reportValidity(); return; }
    startSession(pid);
  });

  window.addEventListener("beforeunload", (e) => {
    if (state.participantId && !state.submitted) { e.preventDefault(); e.returnValue = ""; }
  });

  try {
    state.responses = await loadResponses();
    state.codes = Object.keys(state.responses).sort();
    el.startBtn.disabled = false;
    el.startBtn.textContent = "Start experiment";
  } catch (err) {
    console.error(err);
    el.startBtn.textContent = "Unable to start";
    el.loadError.textContent = `Error loading responses: ${err.message}`;
    el.loadError.hidden = false;
  }

  if (DEBUG) {
    window.__experiment = { state, buildPayload, buildBackupText, currentPair, currentSingleCode };
    console.info("[debug] Experiment state exposed as window.__experiment");
  }
}

boot();
