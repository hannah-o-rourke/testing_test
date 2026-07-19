/* App shell: projects, upload → map → validate → run → results → creative → export.
   Plain DOM rendering, no framework. */

const S = {
  view: "projects",        // projects | project
  project: null,
  step: "upload",          // upload | validate | run | results | creative | export
  resultsTab: "table",     // table | matrix | review | dashboard
  pendingFiles: [],        // [{name, headers, records}]
  mapping: {},
  filters: { tier: "", segment: "", attribution: "", backfire: "", confidence: "", week: "", q: "" },
  sort: { key: "tier", dir: 1 },
  selected: new Set(),
  run: null,               // {stage, done, total, abort, log:[]}
  includeTier3: false,
  detailRowId: null
};

const $ = sel => document.querySelector(sel);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtGBP = n => "£" + (n < 1 ? n.toFixed(2) : n.toFixed(1));
const tierBadge = t => t ? `<span class="badge ${esc(t)}">${esc((S.project?.framework.tierLabels || {})[t] || t)}</span>` : "";

/* ---------------- boot ---------------- */

window.__APP_BOOTED = true;

window.addEventListener("DOMContentLoaded", () => {
  wireSettings();
  // Delegated navigation for links/buttons rendered inside templates
  // (data-goto="step" or data-goto="step:resultsTab").
  document.addEventListener("click", e => {
    const g = e.target.closest("[data-goto]");
    if (!g) return;
    e.preventDefault();
    const [step, tab] = g.dataset.goto.split(":");
    S.step = step;
    if (tab) S.resultsTab = tab;
    render();
  });
  render();
});

async function openProject(id) {
  S.project = await Store.getProject(id);
  S.view = "project";
  S.step = S.project.rows.length ? (Object.keys(S.project.results).length ? "results" : "run") : "upload";
  S.pendingFiles = []; S.selected = new Set(); S.run = null;
  render();
}

async function save() { if (S.project) await Store.saveProject(S.project); }

/* ---------------- settings modal ---------------- */

function wireSettings() {
  const s = Store.getSettings();
  $("#set-apikey").value = Store.getApiKey();
  $("#set-remember").checked = s.rememberKey;
  $("#set-model1").value = s.model1;
  $("#set-model2").value = s.model2;
  $("#set-concurrency").value = s.concurrency;
  $("#set-cap").value = s.capGBP;
  $("#btn-settings").onclick = () => $("#modal-settings").classList.remove("hidden");
  $("#btn-settings-close").onclick = () => $("#modal-settings").classList.add("hidden");
  $("#btn-settings-save").onclick = () => {
    const ns = {
      model1: $("#set-model1").value, model2: $("#set-model2").value,
      concurrency: parseInt($("#set-concurrency").value, 10) || 4,
      capGBP: parseFloat($("#set-cap").value) || 25,
      rememberKey: $("#set-remember").checked
    };
    Store.saveSettings(ns);
    Store.setApiKey($("#set-apikey").value.trim(), ns.rememberKey);
    $("#modal-settings").classList.add("hidden");
    render();
  };
}

/* ---------------- render ---------------- */

async function render() {
  const app = $("#app");
  try {
    if (S.view === "projects") { app.innerHTML = await viewProjects(); wireProjects(); return; }
    app.innerHTML = viewProject();
    wireProject();
  } catch (e) {
    const idbHint = /indexeddb|database|security/i.test(String(e)) ?
      " This browser/window is blocking local storage (common in private-browsing windows) — open the app in a normal window, served over http(s)." : "";
    if (window.__bootBanner) window.__bootBanner("<b>App error:</b> " + esc(e.message) + idbHint);
    console.error(e);
  }
}

/* ---------- projects list ---------- */

async function viewProjects() {
  const list = await Store.listProjects();
  const rows = list.map(p => `
    <tr>
      <td><a href="#" data-open="${p.id}"><b>${esc(p.name)}</b></a><br><small>${esc(p.constituency || "")}</small></td>
      <td>${esc(p.frameworkName || "")}</td>
      <td class="num">${p.rowCount}</td>
      <td class="num">${p.resultCount}</td>
      <td><small>${esc((p.updatedAt || "").slice(0, 16).replace("T", " "))}</small></td>
      <td><button class="btn small danger" data-del="${p.id}">Delete</button></td>
    </tr>`).join("");
  return `
  <h1>Projects</h1>
  <div class="card">
    <span class="kicker">Get started</span>
    <h2 style="margin-top:0">New project</h2>
    <div class="field-row">
      <label class="field"><span>Name</span><input id="np-name" placeholder="e.g. Sheppey weekly analysis"></label>
      <label class="field"><span>Constituency / area</span><input id="np-const" placeholder="e.g. Sittingbourne & Sheppey"></label>
      <label class="field"><span>Framework</span>
        <select id="np-fw"><option value="hnh_reform_v1">${esc(DEFAULT_FRAMEWORK.name)} (v${DEFAULT_FRAMEWORK.version})</option></select>
      </label>
    </div>
    <button id="np-create" class="btn primary">Create project</button>
    <small style="display:block;margin-top:6px">The framework is copied into the project and can be edited per-project (versioned). Results always record the framework version that produced them.</small>
  </div>
  ${list.length ? `
  <div class="card"><div class="tbl-wrap"><table class="tbl">
    <thead><tr><th>Project</th><th>Framework</th><th>Rows</th><th>Classified</th><th>Updated</th><th></th></tr></thead>
    <tbody>${rows}</tbody></table></div></div>` : `<div class="card"><div class="empty"><div class="e-icon">◧</div><b>No projects yet</b><br><small>Create one above, then upload a weekly CSV to start the analysis.</small></div></div>`}
  ${Store.getApiKey() ? "" : `<div class="card warn"><b>No API key set.</b> Open Settings (top right) and paste your Anthropic API key before running an analysis. The key is only ever sent from your browser to api.anthropic.com.</div>`}`;
}

function wireProjects() {
  $("#np-create").onclick = async () => {
    const name = $("#np-name").value.trim();
    if (!name) { alert("Give the project a name."); return; }
    const project = {
      id: "p" + Date.now().toString(36),
      name, constituency: $("#np-const").value.trim(),
      createdAt: new Date().toISOString(),
      framework: JSON.parse(JSON.stringify(DEFAULT_FRAMEWORK)),
      rows: [], results: {}, creative: {}, reviewed: {}, excluded: {}
    };
    await Store.saveProject(project);
    openProject(project.id);
  };
  document.querySelectorAll("[data-open]").forEach(a => a.onclick = e => { e.preventDefault(); openProject(a.dataset.open); });
  document.querySelectorAll("[data-del]").forEach(b => b.onclick = async () => {
    if (confirm("Delete this project and ALL its data (rows, results, creative)? This cannot be undone.")) {
      await Store.deleteProject(b.dataset.del); render();
    }
  });
}

/* ---------- project shell ---------- */

function viewProject() {
  const p = S.project;
  const steps = [
    ["upload", "Upload & map"],
    ["validate", "Validate"],
    ["run", "Run analysis"],
    ["results", "Results"],
    ["creative", "Creative"],
    ["export", "Export"]
  ];
  const done = {
    upload: p.rows.length > 0,
    validate: p.rows.length > 0,
    run: Object.keys(p.results).length > 0,
    results: Object.keys(p.results).length > 0,
    creative: Object.values(p.creative || {}).some(c => c.output),
    export: false
  };
  const stepBtns = steps.map(([k, label], i) =>
    `<button data-step="${k}" class="${S.step === k ? "active" : ""} ${done[k] ? "done" : ""}" ${(!p.rows.length && k !== "upload") ? "disabled" : ""}>
      <span class="step-n">${done[k] && S.step !== k ? "✓" : i + 1}</span><span>${label}</span></button>`
  ).join("");
  let body = "";
  if (S.step === "upload") body = stepUpload();
  else if (S.step === "validate") body = stepValidate();
  else if (S.step === "run") body = stepRun();
  else if (S.step === "results") body = stepResults();
  else if (S.step === "creative") body = stepCreative();
  else if (S.step === "export") body = stepExport();
  return `
  <div class="inline-actions" style="margin-bottom:4px">
    <a href="#" id="back-projects">← Projects</a>
    <span class="spacer"></span>
    <small class="muted">${esc(p.framework.name)} v${esc(p.framework.version)} · prompts ${esc(p.framework.promptVersion)}</small>
  </div>
  <h1>${esc(p.name)} <small class="muted">${esc(p.constituency || "")}</small></h1>
  <details class="card" style="padding:10px 18px">
    <summary><b>Framework config</b> (versioned — edits require a version bump; results record the version that produced them)</summary>
    <textarea id="fw-json" class="edit" style="min-height:220px;font-family:monospace;font-size:.75rem">${esc(JSON.stringify(p.framework, null, 2))}</textarea>
    <div class="inline-actions" style="margin-top:8px">
      <button id="fw-save" class="btn small">Save framework (bump version)</button>
      <small class="muted">Hard-rule gating for immigration/identity content cannot be removed: it is re-applied in code on save.</small>
    </div>
  </details>
  <nav class="steps">${stepBtns}</nav>
  ${body}
  ${detailModal()}`;
}

function wireProject() {
  $("#back-projects").onclick = e => { e.preventDefault(); S.view = "projects"; S.project = null; render(); };
  document.querySelectorAll("[data-step]").forEach(b => b.onclick = () => { S.step = b.dataset.step; render(); });
  $("#fw-save") && ($("#fw-save").onclick = async () => {
    try {
      const fw = JSON.parse($("#fw-json").value);
      // non-negotiable: the immigration/identity hard rule and output filter survive edits
      if (!fw.hardRules || !fw.hardRules.some(r => r.id === "immigration_identity")) {
        fw.hardRules = [...(fw.hardRules || []), DEFAULT_FRAMEWORK.hardRules[0]];
      }
      if (!fw.outputFilterRegex) fw.outputFilterRegex = DEFAULT_FRAMEWORK.outputFilterRegex;
      const [maj, min] = String(S.project.framework.version).split(".").map(Number);
      fw.version = `${maj}.${(min || 0) + 1}`;
      S.project.framework = fw;
      await save(); render();
    } catch (e) { alert("Invalid JSON: " + e.message); }
  });
  if (S.step === "upload") wireUpload();
  if (S.step === "validate") { /* static */ }
  if (S.step === "run") wireRun();
  if (S.step === "results") wireResults();
  if (S.step === "creative") wireCreativeStep();
  if (S.step === "export") wireExport();
  wireDetail();
}

/* ---------- step: upload & map ---------- */

function stepUpload() {
  const p = S.project;
  let mapUI = "";
  if (S.pendingFiles.length) {
    const headers = S.pendingFiles[0].headers;
    const totalRecs = S.pendingFiles.reduce((a, f) => a + f.records.length, 0);
    mapUI = `
    <div class="card">
      <h2 style="margin-top:0">Column mapping</h2>
      <p class="small">${S.pendingFiles.length} file(s), ${totalRecs} rows. Known columns were auto-detected — adjust if needed. Only <b>Post text</b> is required; everything else degrades gracefully.</p>
      <div class="field-row">
      ${KNOWN_COLUMNS.map(col => `
        <label class="field"><span>${esc(col.label)}${col.required ? " *" : ""}</span>
          <select data-map="${col.role}">
            <option value="">— none —</option>
            ${headers.map(h => `<option value="${esc(h)}" ${S.mapping[col.role] === h ? "selected" : ""}>${esc(h)}</option>`).join("")}
          </select>
        </label>`).join("")}
      </div>
      <div class="inline-actions">
        <button id="btn-ingest" class="btn primary">Ingest ${totalRecs} rows (PII scrub + dedupe)</button>
        <button id="btn-cancel-upload" class="btn ghost">Cancel</button>
      </div>
      <small style="display:block;margin-top:6px">Ingestion scrubs personal names, phone numbers, emails, postcodes and house-level addresses <b>before</b> anything is stored or sent to the model. The scrub is irreversible — originals are not kept. Duplicate links (e.g. re-uploaded weeks) are skipped.</small>
    </div>`;
  }
  return `
  <div class="card">
    <span class="kicker">Step 1</span>
    <h2 style="margin-top:0">Upload scraped-post files</h2>
    <label class="dropzone" id="dropzone">
      <input type="file" id="file-input" multiple accept=".csv,.xlsx,.xls" hidden>
      <span class="dz-icon">⇪</span>
      <span><b>Drop CSV or XLSX files here</b> — or click to browse</span>
      <small>Select multiple weekly files at once · a <code>Week starting</code> value is parsed from filenames containing YYYY-MM-DD · re-uploading a week dedupes on post link</small>
    </label>
    <p class="small" style="margin-bottom:0">Expected columns (auto-detected, all remappable): Date posted, Link, <b>Post text</b>, Comment texts, Summary, Category, Tag, Tag description, # comments.
    ${typeof XLSX === "undefined" ? `<br><span class="muted">XLSX support unavailable (CDN blocked) — please convert to CSV first.</span>` : ""}
    ${p.rows.length ? `<br>Current project rows: <b>${p.rows.length}</b> across ${new Set(p.rows.map(r => r.week)).size} week(s).` : ""}</p>
  </div>
  ${mapUI}`;
}

function autoDetectMapping(headers) {
  const mapping = {};
  for (const col of KNOWN_COLUMNS) {
    const found = headers.find(h => col.hints.includes(h.trim().toLowerCase()));
    if (found) mapping[col.role] = found;
  }
  return mapping;
}

function wireUpload() {
  const dz = $("#dropzone");
  if (dz) {
    ["dragenter", "dragover"].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add("drag"); }));
    ["dragleave", "drop"].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.remove("drag"); }));
    dz.addEventListener("drop", e => handleFiles([...e.dataTransfer.files]));
  }
  $("#file-input").onchange = e => handleFiles([...e.target.files]);
  async function handleFiles(files) {
    files = files.filter(f => /\.(csv|xlsx?|txt)$/i.test(f.name));
    if (!files.length) return;
    S.pendingFiles = [];
    for (const file of files) {
      let headers = [], records = [];
      if (/\.xlsx?$/i.test(file.name)) {
        if (typeof XLSX === "undefined") { alert("XLSX library not loaded — convert " + file.name + " to CSV."); continue; }
        const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
        const ws = wb.Sheets[wb.SheetNames[0]];
        records = XLSX.utils.sheet_to_json(ws, { defval: "" });
        headers = records.length ? Object.keys(records[0]) : [];
      } else {
        const parsed = CSVUtil.parseObjects(await file.text());
        headers = parsed.headers; records = parsed.records;
      }
      const weekMatch = file.name.match(/(\d{4}-\d{2}-\d{2})/);
      if (weekMatch) records.forEach(r => { if (!r["Week starting"]) r["Week starting"] = weekMatch[1]; });
      if (weekMatch && !headers.includes("Week starting")) headers.push("Week starting");
      S.pendingFiles.push({ name: file.name, headers, records });
    }
    if (S.pendingFiles.length) S.mapping = autoDetectMapping(S.pendingFiles[0].headers);
    render();
  }
  $("#btn-ingest") && ($("#btn-ingest").onclick = async () => {
    document.querySelectorAll("[data-map]").forEach(sel => { S.mapping[sel.dataset.map] = sel.value; });
    if (!S.mapping.post_text) { alert("Map the Post text column — it is required."); return; }
    const allRecords = S.pendingFiles.flatMap(f => f.records);
    const newRows = Pipeline.buildRows(allRecords, S.mapping, S.project.framework);
    const existingLinks = new Set(S.project.rows.map(r => r.link).filter(Boolean));
    const existingIds = new Set(S.project.rows.map(r => r.id));
    let added = 0, skipped = 0;
    for (const r of newRows) {
      if ((r.link && existingLinks.has(r.link)) || existingIds.has(r.id)) { skipped++; continue; }
      S.project.rows.push(r); existingIds.add(r.id); if (r.link) existingLinks.add(r.link);
      added++;
    }
    S.project.mapping = S.mapping;
    S.pendingFiles = [];
    await save();
    alert(`Ingested ${added} rows (${skipped} duplicates skipped).`);
    S.step = "validate"; render();
  });
  $("#btn-cancel-upload") && ($("#btn-cancel-upload").onclick = () => { S.pendingFiles = []; render(); });
}

/* ---------- step: validate ---------- */

function stepValidate() {
  const rep = Pipeline.validate(S.project.rows);
  const weeks = Object.entries(rep.weeks).sort((a, b) => a[0].localeCompare(b[0]));
  return `
  <div class="card">
    <span class="kicker">Step 2</span>
    <h2 style="margin-top:0">Validation report</h2>
    <div class="tiles">
      <div class="tile"><div class="big">${rep.total}</div><div class="cap">rows ingested</div></div>
      <div class="tile"><div class="big">${rep.empty}</div><div class="cap">empty post text (will be skipped)</div></div>
      <div class="tile"><div class="big">${rep.dupLinks.length}</div><div class="cap">duplicate links within data</div></div>
      <div class="tile"><div class="big">${rep.truncated}</div><div class="cap">rows truncated to length limits (flagged)</div></div>
      <div class="tile"><div class="big">${rep.piiScrubbed}</div><div class="cap">PII items scrubbed at ingestion</div></div>
    </div>
    ${rep.spikes.length ? `<div class="card warn" style="margin:10px 0"><b>Weekly volume anomalies</b> — check for duplicate scrapes or genuine events before volume comparisons:<br>
      ${rep.spikes.map(s => `Week of ${esc(s.week)}: <b>${s.count}</b> rows vs a median of ${s.median}`).join("<br>")}</div>` : ""}
    <h3>Rows per week</h3>
    <div class="viz-root chart" style="padding:8px 0">
      ${weeks.map(([w, c]) => {
        const max = Math.max(...weeks.map(x => x[1]));
        return `<div class="bar-row"><span class="lbl">${esc(w)}</span>
          <span class="bar-track"><span class="bar-fill" style="width:${Math.round(c / max * 100)}%;background:var(--series-1)"></span></span>
          <span class="val">${c}</span></div>`;
      }).join("")}
    </div>
    <button class="btn primary" data-goto="run">Continue to run →</button>
  </div>`;
}

/* ---------- step: run (stage 1) ---------- */

function stepRun() {
  const p = S.project;
  const settings = Store.getSettings();
  const targets = Pipeline.stage1Targets(p);
  const est = Pipeline.estimate(targets, p.framework, settings.model1, 1);
  const doneCount = Object.keys(p.results).length;
  const needsReview = Object.values(p.results).filter(r => r.status === "needs_review").length;
  const errors = Object.values(p.results).filter(r => r.status === "error").length;
  const running = S.run && S.run.stage === 1;
  const overCap = est.gbp > settings.capGBP;
  return `
  <div class="card">
    <span class="kicker">Step 3 · Stage 1</span>
    <h2 style="margin-top:0">Strategic classification</h2>
    <div class="tiles">
      <div class="tile"><div class="big">${targets.length}</div><div class="cap">rows to process (new / changed / failed only — re-runs are incremental)</div></div>
      <div class="tile"><div class="big">${doneCount}</div><div class="cap">already classified</div></div>
      <div class="tile"><div class="big">${fmtGBP(est.gbp)}</div><div class="cap">estimated cost (${settings.model1}, ~${Math.round(est.inputTokens / 1000)}k in / ${Math.round(est.outputTokens / 1000)}k out tokens)</div></div>
      <div class="tile"><div class="big">${needsReview + errors}</div><div class="cap">flagged for review / errored</div></div>
    </div>
    ${overCap ? `<div class="card danger"><b>Estimate exceeds your spend cap (${fmtGBP(settings.capGBP)}).</b> Raise the cap in Settings, or reduce the row count.</div>` : ""}
    ${Store.getApiKey() ? "" : `<div class="card danger"><b>No API key.</b> Set it in Settings first.</div>`}
    <p class="small">Model: <b>${esc(settings.model1)}</b> · ${settings.concurrency} parallel requests · one automatic retry on JSON parse failure · rows failing twice are flagged <i>needs_review</i>, never dropped. Hard rules (immigration / identity → do-not-use) are enforced in code before and after every call.</p>
    ${running ? `
      <div class="progress"><div style="width:${Math.round(S.run.done / Math.max(1, S.run.total) * 100)}%"></div></div>
      <p class="mono small">${S.run.done} / ${S.run.total} rows</p>
      <button id="btn-abort" class="btn danger">Stop (resumable)</button>
    ` : `
      <button id="btn-run1" class="btn primary" ${(!targets.length || overCap || !Store.getApiKey()) ? "disabled" : ""}>
        ${targets.length ? `Classify ${targets.length} rows` : "All rows classified"}
      </button>`}
    ${S.run && S.run.log.length ? `<pre class="log">${esc(S.run.log.slice(-30).join("\n"))}</pre>` : ""}
    ${doneCount ? `<p><a href="#" data-goto="results">View results →</a></p>` : ""}
  </div>`;
}

function wireRun() {
  $("#btn-run1") && ($("#btn-run1").onclick = () => startRun(1));
  $("#btn-abort") && ($("#btn-abort").onclick = () => { if (S.run) S.run.abort.abort(); });
}

async function startRun(stage, targetsOverride) {
  const p = S.project;
  const settings = Store.getSettings();
  const targets = targetsOverride ||
    (stage === 1 ? Pipeline.stage1Targets(p) : Pipeline.creativeEligible(p, { includeTier3: S.includeTier3 }).filter(r => !p.creative[r.id] || p.creative[r.id].status === "error"));
  if (!targets.length) return;
  const abort = new AbortController();
  S.run = { stage, done: 0, total: targets.length, abort, log: [] };
  render();
  let saveCounter = 0;
  const hooks = {
    signal: abort.signal,
    onProgress: (done) => { S.run.done = done; if (S.step === (stage === 1 ? "run" : "creative")) renderProgressOnly(); },
    onError: (e) => { S.run.log.push("row error: " + e.message); },
    onRow: async () => { if (++saveCounter % 20 === 0) await save(); } // checkpoint
  };
  try {
    if (stage === 1) await Pipeline.runStage1(p, targets, settings, hooks);
    else await Pipeline.runStage2(p, targets, settings, hooks);
  } catch (e) {
    S.run.log.push("RUN STOPPED: " + e.message);
    alert("Run stopped: " + e.message);
  }
  await save();
  const wasAborted = abort.signal.aborted;
  S.run = wasAborted ? S.run : null;
  if (S.run) S.run.stage = 0; // finished/aborted — show static state
  S.run = null;
  render();
}

function renderProgressOnly() {
  const bar = document.querySelector(".progress > div");
  const counter = document.querySelector(".progress + .mono");
  if (bar && S.run) bar.style.width = Math.round(S.run.done / Math.max(1, S.run.total) * 100) + "%";
  if (counter && S.run) counter.textContent = `${S.run.done} / ${S.run.total} rows`;
}

/* ---------- step: results ---------- */

function stepResults() {
  const tabs = [["table", "Table"], ["matrix", "Matrix"], ["review", "Review queue"], ["dashboard", "Dashboard"]];
  const tabBtns = `<div class="subtabs">` + tabs.map(([k, l]) => `<button data-rtab="${k}" class="${S.resultsTab === k ? "active" : ""}">${l}${k === "review" ? ` (${reviewItems().length})` : ""}</button>`).join("") + `</div>`;
  let body = "";
  if (S.resultsTab === "table") body = resultsTable();
  else if (S.resultsTab === "matrix") body = resultsMatrix();
  else if (S.resultsTab === "review") body = resultsReview();
  else body = resultsDashboard();
  return `${tabBtns}${body}`;
}

function classifiedRows() {
  return S.project.rows
    .map(row => ({ row, res: S.project.results[row.id] }))
    .filter(x => x.res);
}

function filteredRows() {
  const f = S.filters;
  let list = classifiedRows().filter(({ row, res }) => {
    const c = res.classification || {};
    if (f.tier && c.strategic_tier !== f.tier) return false;
    if (f.segment && !(c.primary_segments || []).includes(f.segment)) return false;
    if (f.attribution && c.attribution !== f.attribution) return false;
    if (f.backfire && c.backfire_risk !== f.backfire) return false;
    if (f.confidence && c.confidence !== f.confidence) return false;
    if (f.week && row.week !== f.week) return false;
    if (f.q) {
      const hay = (row.post_text + " " + (c.issue_summary || "") + " " + row.category).toLowerCase();
      if (!hay.includes(f.q.toLowerCase())) return false;
    }
    return true;
  });
  const key = S.sort.key, dir = S.sort.dir;
  const val = ({ row, res }) => {
    const c = res.classification || {};
    if (key === "tier") return Matrix.tierRank[c.strategic_tier] ?? 9;
    if (key === "week") return row.week || "";
    if (key === "backfire") return Matrix.riskVal[c.backfire_risk] || 0;
    if (key === "confidence") return { high: 0, medium: 1, low: 2 }[c.confidence] ?? 3;
    if (key === "attribution") return c.attribution || "";
    return c.issue_summary || "";
  };
  list.sort((a, b) => { const va = val(a), vb = val(b); return (va < vb ? -1 : va > vb ? 1 : 0) * dir; });
  return list;
}

function resultsTable() {
  const p = S.project, fw = p.framework, f = S.filters;
  const weeks = [...new Set(p.rows.map(r => r.week).filter(Boolean))].sort();
  const list = filteredRows();
  const opt = (arr, cur, labels) => arr.map(v => `<option value="${esc(v)}" ${cur === v ? "selected" : ""}>${esc(labels ? labels[v] || v : v)}</option>`).join("");
  const rowsHtml = list.slice(0, 500).map(({ row, res }) => {
    const c = res.classification || {};
    const checked = S.selected.has(row.id) ? "checked" : "";
    return `<tr data-row="${row.id}">
      <td><input type="checkbox" data-sel="${row.id}" ${checked}></td>
      <td><small class="mono">${esc(row.week)}</small></td>
      <td><div class="clip" title="${esc(row.post_text)}">${esc(row.post_text.slice(0, 220))}</div>
          <small class="muted">${esc(row.category)}</small></td>
      <td>${esc(c.issue_summary || (res.error ? "⚠ " + res.error : ""))}</td>
      <td>${tierBadge(c.strategic_tier)}${c.hard_rule ? ' <span class="badge flag">hard rule</span>' : ""}</td>
      <td><small>${esc(c.attribution || "")}</small></td>
      <td><small>${esc((c.primary_segments || []).join(", "))}</small></td>
      <td><small>${esc(c.backfire_risk || "")}</small></td>
      <td><small>${esc(c.confidence || "")}${res.status !== "ok" ? ` · <b>${esc(res.status)}</b>` : ""}${p.reviewed[row.id] ? " ✓" : ""}</small></td>
    </tr>`;
  }).join("");
  return `
  <div class="card">
    <div class="filters">
      <label class="field"><span>Tier</span><select data-f="tier"><option value="">all</option>${opt(fw.tiers, f.tier, fw.tierLabels)}</select></label>
      <label class="field"><span>Segment</span><select data-f="segment"><option value="">all</option>${opt(fw.segments.map(s => s.id), f.segment)}</select></label>
      <label class="field"><span>Attribution</span><select data-f="attribution"><option value="">all</option>${opt(fw.attributions, f.attribution)}</select></label>
      <label class="field"><span>Backfire</span><select data-f="backfire"><option value="">all</option>${opt(["low", "medium", "high"], f.backfire)}</select></label>
      <label class="field"><span>Confidence</span><select data-f="confidence"><option value="">all</option>${opt(["high", "medium", "low"], f.confidence)}</select></label>
      <label class="field"><span>Week</span><select data-f="week"><option value="">all</option>${opt(weeks, f.week)}</select></label>
      <label class="field" style="flex:2"><span>Search</span><input data-f="q" value="${esc(f.q)}" placeholder="post text, issue, category…"></label>
    </div>
    <div class="inline-actions" style="margin-bottom:8px">
      <small>${list.length} rows${list.length > 500 ? " (showing first 500)" : ""} · ${S.selected.size} selected</small>
      <span class="spacer"></span>
      <button id="bulk-review" class="btn small" ${S.selected.size ? "" : "disabled"}>Mark reviewed</button>
      <button id="bulk-exclude" class="btn small" ${S.selected.size ? "" : "disabled"}>Exclude</button>
      <button id="bulk-rerun" class="btn small" ${S.selected.size ? "" : "disabled"}>Re-run classification</button>
    </div>
    <div class="tbl-wrap"><table class="tbl">
      <thead><tr>
        <th><input type="checkbox" id="sel-all"></th>
        <th data-sort="week">Week</th><th>Post</th><th data-sort="issue">Issue</th>
        <th data-sort="tier">Tier</th><th data-sort="attribution">Attribution</th>
        <th>Segments</th><th data-sort="backfire">Backfire</th><th data-sort="confidence">Confidence</th>
      </tr></thead>
      <tbody>${rowsHtml || `<tr><td colspan="9"><div class="empty"><div class="e-icon">🔍</div>No classified rows match these filters.</div></td></tr>`}</tbody>
    </table></div>
    <small class="muted">Click a row for full detail, creative output, and edit-and-save.</small>
  </div>`;
}

function resultsMatrix() {
  const rows = Matrix.build(S.project);
  const fw = S.project.framework;
  const segShort = id => (fw.segments.find(s => s.id === id) || { name: id }).name;
  const html = rows.map(r => `
    <tr>
      <td><b>${esc(r.cluster)}</b>${Object.keys(r.subthemes).length ? `<br><small class="muted">${esc(Object.entries(r.subthemes).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([s, n]) => `${s} (${n})`).join(", "))}</small>` : ""}</td>
      <td class="num">${r.volume}</td>
      <td>${tierBadge(r.modalTier)}${r.tierSplit ? `<br><small class="muted">split: ${esc(Object.entries(r.tierSplit).map(([k, v]) => `${k} ${v}`).join(", "))}</small>` : ""}</td>
      <td><small>${esc(r.attribution)} (${Math.round(r.attrAgreement * 100)}%)${r.attrSplit ? `<br><span class="muted">split: ${esc(Object.entries(r.attrSplit).map(([k, v]) => `${k} ${v}`).join(", "))}</span>` : ""}</small></td>
      <td><small><b>${esc(r.primarySegments.map(segShort).join(", ") || "—")}</b>${r.secondarySegments.length ? `<br><span class="muted">${esc(r.secondarySegments.map(segShort).join(", "))}</span>` : ""}</small></td>
      <td><small>${esc(r.backfireLabel)}</small></td>
      <td><small>${esc(r.coreFraming)}</small></td>
    </tr>`).join("");
  return `
  <div class="card">
    <p class="small">Issue-cluster × segment matrix, rolled up from row-level results. Where rows in a cluster diverge on tier or attribution the split is shown — divergence is a research finding, not an error. Colour marks the modal tier; the label always carries the meaning.</p>
    <div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>Issue cluster</th><th>Vol</th><th>Tier (modal)</th><th>Attribution (verify)</th><th>Target segments</th><th>Backfire</th><th>Core framing</th></tr></thead>
      <tbody>${html || `<tr><td colspan="7"><div class="empty"><div class="e-icon">▦</div>Run Stage 1 first — the matrix is rolled up from row-level results.</div></td></tr>`}</tbody>
    </table></div>
  </div>`;
}

function reviewItems() {
  const p = S.project;
  const items = [];
  for (const row of p.rows) {
    const res = p.results[row.id];
    if (res && !p.reviewed[row.id]) {
      if (res.status === "needs_review") items.push({ row, kind: "classification needs review", detail: res.error || "low confidence" });
      else if (res.status === "error") items.push({ row, kind: "classification error", detail: res.error });
      else if (res.classification && res.classification.confidence === "low") items.push({ row, kind: "low confidence", detail: res.classification.issue_summary });
    }
    const cr = p.creative[row.id];
    if (cr && cr.status === "flagged") items.push({ row, kind: "creative output flagged by filter", detail: "matched: " + cr.flags.join(", ") });
    if (cr && cr.status === "error") items.push({ row, kind: "creative error", detail: cr.error });
  }
  return items;
}

function resultsReview() {
  const items = reviewItems();
  const html = items.map(it => `
    <tr data-row="${it.row.id}">
      <td><span class="badge flag">${esc(it.kind)}</span></td>
      <td><div class="clip">${esc(it.row.post_text.slice(0, 180))}</div></td>
      <td><small>${esc(it.detail || "")}</small></td>
      <td class="inline-actions">
        <button class="btn small" data-review-open="${it.row.id}">Open</button>
        <button class="btn small" data-review-done="${it.row.id}">Mark reviewed</button>
      </td>
    </tr>`).join("");
  return `
  <div class="card">
    <p class="small">All <i>needs_review</i>, low-confidence, output-filter-flagged and errored rows in one place. Target workflow: clear this queue before exporting. Flagged creative is never displayed or exported until a human approves it here.</p>
    <div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>Why</th><th>Post</th><th>Detail</th><th></th></tr></thead>
      <tbody>${html || `<tr><td colspan="4"><span class="badge ok">Queue clear</span></td></tr>`}</tbody>
    </table></div>
  </div>`;
}

function resultsDashboard() {
  const p = S.project;
  const d = Matrix.dashboard(p);
  const fw = p.framework;
  const tierColors = { tier1_lead: "var(--tier-1)", tier2_targeted: "var(--tier-2)", use_with_care: "var(--tier-3)", do_not_use: "var(--tier-4)", ignore: "var(--tier-5)" };
  const segColors = ["var(--series-1)", "var(--series-2)", "var(--series-3)", "var(--series-4)", "var(--series-5)"];
  const tierMax = Math.max(1, ...Object.values(d.tiers));
  const tierBars = fw.tiers.filter(t => d.tiers[t]).map(t => `
    <div class="bar-row"><span class="lbl">${esc(fw.tierLabels[t] || t)}</span>
      <span class="bar-track"><span class="bar-fill" style="width:${Math.round(d.tiers[t] / tierMax * 100)}%;background:${tierColors[t]}"></span></span>
      <span class="val">${d.tiers[t]}</span></div>`).join("");
  const segMax = Math.max(1, ...Object.values(d.segments));
  const segBars = fw.segments.map((s, i) => `
    <div class="bar-row"><span class="lbl">${esc(s.name)}</span>
      <span class="bar-track"><span class="bar-fill" style="width:${Math.round((d.segments[s.id] || 0) / segMax * 100)}%;background:${segColors[i % segColors.length]}"></span></span>
      <span class="val">${d.segments[s.id] || 0}</span></div>`).join("");
  const weeks = Object.entries(d.weekly).filter(([w]) => w !== "unknown").sort((a, b) => a[0].localeCompare(b[0]));
  const wkMax = Math.max(1, ...weeks.map(([, v]) => v.total));
  const trend = weeks.map(([w, v]) => `<div class="tcol" style="height:${Math.max(2, Math.round(v.total / wkMax * 100))}%" data-tip="${esc(w)}: ${v.total} posts, ${v.actionable} tier 1–2"></div>`).join("");
  const actionable = (d.tiers.tier1_lead || 0) + (d.tiers.tier2_targeted || 0);
  return `
  <div class="tiles">
    <div class="tile"><div class="big">${p.rows.length}</div><div class="cap">rows ingested</div></div>
    <div class="tile"><div class="big">${d.classified}</div><div class="cap">classified</div></div>
    <div class="tile"><div class="big">${actionable}</div><div class="cap">tier 1–2 (actionable)</div></div>
    <div class="tile"><div class="big">${reviewItems().length}</div><div class="cap">in review queue</div></div>
  </div>
  <div class="chart-grid viz-root" style="background:transparent">
    <div class="card chart"><h3>Strategic tier distribution</h3>${tierBars || '<p class="muted">No data.</p>'}</div>
    <div class="card chart"><h3>Segment heat (appearances in primary_segments)</h3>${segBars}</div>
    <div class="card chart" style="grid-column:1/-1"><h3>Weekly issue volume <small class="muted">(hover a bar for the week's tier 1–2 count)</small></h3>
      ${weeks.length ? `<div class="trend">${trend}</div><div class="trend-x">${weeks.map(([w], i) => `<span>${(i % Math.ceil(weeks.length / 8) === 0) ? esc(w.slice(5)) : ""}</span>`).join("")}</div>` : '<p class="muted">No week data.</p>'}
    </div>
  </div>
  <p class="small muted"><b>Caveat (always applies):</b> posting salience ≠ population salience; segment prevalence is inferred from national geography, not measured locally.</p>`;
}

function wireResults() {
  document.querySelectorAll("[data-rtab]").forEach(b => b.onclick = () => { S.resultsTab = b.dataset.rtab; render(); });
  document.querySelectorAll("[data-f]").forEach(el => el.onchange = () => { S.filters[el.dataset.f] = el.value; render(); });
  const q = document.querySelector('input[data-f="q"]');
  if (q) q.oninput = () => { S.filters.q = q.value; clearTimeout(q._t); q._t = setTimeout(render, 350); };
  document.querySelectorAll("[data-sort]").forEach(th => th.onclick = () => {
    if (S.sort.key === th.dataset.sort) S.sort.dir *= -1; else { S.sort.key = th.dataset.sort; S.sort.dir = 1; }
    render();
  });
  const selAll = $("#sel-all");
  if (selAll) selAll.onchange = () => {
    const list = filteredRows().slice(0, 500);
    if (selAll.checked) list.forEach(({ row }) => S.selected.add(row.id));
    else S.selected.clear();
    render();
  };
  document.querySelectorAll("[data-sel]").forEach(cb => cb.onclick = e => {
    e.stopPropagation();
    cb.checked ? S.selected.add(cb.dataset.sel) : S.selected.delete(cb.dataset.sel);
  });
  document.querySelectorAll("tr[data-row]").forEach(tr => tr.onclick = e => {
    if (e.target.closest("input,button")) return;
    S.detailRowId = tr.dataset.row; render();
  });
  $("#bulk-review") && ($("#bulk-review").onclick = async () => { S.selected.forEach(id => S.project.reviewed[id] = true); S.selected.clear(); await save(); render(); });
  $("#bulk-exclude") && ($("#bulk-exclude").onclick = async () => { S.selected.forEach(id => S.project.excluded[id] = true); S.selected.clear(); await save(); render(); });
  $("#bulk-rerun") && ($("#bulk-rerun").onclick = () => {
    const rows = S.project.rows.filter(r => S.selected.has(r.id));
    S.selected.clear(); S.step = "run";
    startRun(1, rows);
  });
  document.querySelectorAll("[data-review-open]").forEach(b => b.onclick = () => { S.detailRowId = b.dataset.reviewOpen; render(); });
  document.querySelectorAll("[data-review-done]").forEach(b => b.onclick = async () => {
    const id = b.dataset.reviewDone;
    S.project.reviewed[id] = true;
    const cr = S.project.creative[id];
    if (cr && cr.status === "flagged") { cr.status = "ok"; cr.humanApproved = true; }
    const res = S.project.results[id];
    if (res && res.status === "needs_review") res.status = "ok";
    await save(); render();
  });
}

/* ---------- step: creative (stage 2) ---------- */

function stepCreative() {
  const p = S.project;
  const settings = Store.getSettings();
  const eligible = Pipeline.creativeEligible(p, { includeTier3: S.includeTier3 });
  const pending = eligible.filter(r => !p.creative[r.id] || p.creative[r.id].status === "error");
  const est = Pipeline.estimate(pending, p.framework, settings.model2, 2);
  const done = Object.values(p.creative).filter(c => c.output).length;
  const flagged = Object.values(p.creative).filter(c => c.status === "flagged").length;
  const running = S.run && S.run.stage === 2;
  const overCap = est.gbp > settings.capGBP;
  const outputs = eligible
    .filter(r => p.creative[r.id] && p.creative[r.id].output)
    .slice(0, 100);
  return `
  <div class="card">
    <span class="kicker">Step 5 · Stage 2</span>
    <h2 style="margin-top:0">Campaign creative (gated)</h2>
    <p class="small">Generation runs only on Tier 1 and Tier 2 rows. <i>do_not_use</i> and <i>ignore</i> rows are excluded <b>in code</b>, not just by prompt; hard-rule rows can never receive creative. Every output carries the draft watermark and factual placeholders are [BRACKETED], never invented.</p>
    <label class="check"><input type="checkbox" id="tier3-toggle" ${S.includeTier3 ? "checked" : ""}>
      Include "use with care" (Tier 3) rows — <b style="color:var(--status-serious)">caution:</b> these issues carry elevated backfire risk; review every output before use.</label>
    <div class="tiles">
      <div class="tile"><div class="big">${eligible.length}</div><div class="cap">eligible rows (${S.includeTier3 ? "tiers 1–3" : "tiers 1–2"})</div></div>
      <div class="tile"><div class="big">${pending.length}</div><div class="cap">not yet generated</div></div>
      <div class="tile"><div class="big">${fmtGBP(est.gbp)}</div><div class="cap">estimated cost (${settings.model2})</div></div>
      <div class="tile"><div class="big">${flagged}</div><div class="cap">held by output filter (review queue)</div></div>
    </div>
    ${overCap ? `<div class="card danger"><b>Estimate exceeds spend cap.</b></div>` : ""}
    ${running ? `
      <div class="progress"><div style="width:${Math.round(S.run.done / Math.max(1, S.run.total) * 100)}%"></div></div>
      <p class="mono small">${S.run.done} / ${S.run.total} rows</p>
      <button id="btn-abort" class="btn danger">Stop (resumable)</button>
    ` : `<button id="btn-run2" class="btn primary" ${(!pending.length || overCap || !Store.getApiKey()) ? "disabled" : ""}>Generate creative for ${pending.length} rows</button>`}
  </div>
  ${done ? `
  <div class="card">
    <h2 style="margin-top:0">Generated creative (${done})</h2>
    <div class="watermark">⚠ <b>Draft — verify all facts and attributions before use.</b> Facts in [BRACKETS] must be filled in and checked by the campaigner.</div>
    ${outputs.map(r => creativeCard(r)).join("") || '<p class="muted">Nothing yet.</p>'}
  </div>` : ""}`;
}

function creativeCard(row) {
  const p = S.project;
  const cr = p.creative[row.id];
  const res = p.results[row.id];
  const c = res.classification;
  if (cr.status === "flagged") {
    return `<div class="flagged-box">
      <b>Held by output filter</b> — matched: ${esc(cr.flags.join(", "))}. This output is not displayed. Approve or discard it in the <a href="#" data-goto="results:review">review queue</a>.
      <br><small class="muted">${esc(c.issue_summary)}</small></div>`;
  }
  const out = Exporter.effectiveCreative(cr);
  return `<div class="card" data-row="${row.id}" style="cursor:pointer">
    <div class="inline-actions">${tierBadge(c.strategic_tier)}<b>${esc(c.issue_summary)}</b><span class="spacer"></span><small class="muted">${esc(row.week)}</small></div>
    ${(out.messages || []).map(m => `<div class="kv"><b>Message → ${esc(m.segment)}:</b> ${esc(m.text)}</div>`).join("")}
    ${out.group_post ? `<div class="kv"><b>Group post:</b> ${esc(out.group_post)}</div>` : ""}
    ${out.leaflet_copy ? `<div class="kv"><b>Leaflet:</b> <i>${esc(out.leaflet_copy.headline)}</i> — ${esc(out.leaflet_copy.body)} <small class="muted">(proof: ${esc(out.leaflet_copy.proof_point)})</small></div>` : ""}
    ${(out.verify_flags || []).length ? `<div class="kv"><b style="color:var(--status-serious)">VERIFY:</b> <small>${esc(out.verify_flags.join("; "))}</small></div>` : ""}
    <small class="muted">Click to open, edit and save (your edits become canonical; the model draft is kept for audit).</small>
  </div>`;
}

function wireCreativeStep() {
  $("#tier3-toggle") && ($("#tier3-toggle").onchange = e => { S.includeTier3 = e.target.checked; render(); });
  $("#btn-run2") && ($("#btn-run2").onclick = () => startRun(2));
  $("#btn-abort") && ($("#btn-abort").onclick = () => { if (S.run) S.run.abort.abort(); });
  document.querySelectorAll(".card[data-row]").forEach(el => el.onclick = () => { S.detailRowId = el.dataset.row; render(); });
}

/* ---------- step: export ---------- */

function stepExport() {
  const queue = reviewItems().length;
  return `
  <div class="card">
    <span class="kicker">Step 6</span>
    <h2 style="margin-top:0">Export</h2>
    ${queue ? `<div class="card warn"><b>${queue} item(s) still in the review queue.</b> Exports are allowed but will record the queue as incomplete in the method notes.</div>` : `<p><span class="badge ok">Review queue clear</span></p>`}
    <div class="inline-actions" style="margin:12px 0">
      <button id="ex-rows-csv" class="btn">Row-level CSV</button>
      <button id="ex-rows-xlsx" class="btn">Row-level XLSX</button>
      <button id="ex-matrix" class="btn primary">Matrix ${Exporter.hasXLSX() ? "XLSX (3 sheets)" : "CSVs (3 files)"}</button>
      <button id="ex-playbook" class="btn">Playbook (Markdown)</button>
    </div>
    <p class="small">Every export embeds: framework version, model versions, run date, row counts and review-queue completion status. The matrix export reproduces the three-sheet format (Issue-Segment Matrix · Segment reference · Method notes). Flagged, unapproved creative is never exported.</p>
  </div>`;
}

function wireExport() {
  const s = Store.getSettings();
  $("#ex-rows-csv").onclick = () => Exporter.exportRowCSV(S.project, s);
  $("#ex-rows-xlsx").onclick = () => Exporter.exportRowXLSX(S.project, s);
  $("#ex-matrix").onclick = () => Exporter.exportMatrix(S.project, s);
  $("#ex-playbook").onclick = () => Exporter.exportPlaybook(S.project, s);
}

/* ---------- row detail modal ---------- */

function detailModal() {
  if (!S.detailRowId) return "";
  const p = S.project;
  const row = p.rows.find(r => r.id === S.detailRowId);
  if (!row) return "";
  const res = p.results[row.id];
  const c = res && res.classification;
  const cr = p.creative[row.id];
  const kv = (k, v) => v ? `<div class="kv"><b>${k}</b> ${esc(v)}</div>` : "";
  const creativeEdit = cr && cr.output && cr.status !== "flagged" ? (() => {
    const out = Exporter.effectiveCreative(cr);
    return `
    <h3>Creative output</h3>
    <div class="watermark">⚠ Draft — verify all facts and attributions before use.</div>
    ${(out.messages || []).map((m, i) => `
      <label class="field"><span>Message ${i + 1} → ${esc(m.segment)} <small class="muted">(${esc(m.rationale || "")})</small></span>
      <textarea class="edit" data-edit="message.${i}">${esc(m.text)}</textarea></label>`).join("")}
    <label class="field"><span>Group post</span><textarea class="edit" data-edit="group_post">${esc(out.group_post || "")}</textarea></label>
    ${out.leaflet_copy ? `
      <label class="field"><span>Leaflet headline</span><textarea class="edit" data-edit="leaflet.headline" style="min-height:36px">${esc(out.leaflet_copy.headline)}</textarea></label>
      <label class="field"><span>Leaflet body</span><textarea class="edit" data-edit="leaflet.body">${esc(out.leaflet_copy.body)}</textarea></label>
      <label class="field"><span>Leaflet proof point</span><textarea class="edit" data-edit="leaflet.proof_point" style="min-height:36px">${esc(out.leaflet_copy.proof_point)}</textarea></label>` : ""}
    ${(out.digital_content || []).map(d => `<div class="kv"><b>Content idea:</b> ${esc(d.format)} — ${esc(d.idea)} <small class="muted">(${esc(d.execution_note || "")})</small></div>`).join("")}
    ${(out.verify_flags || []).length ? `<div class="kv"><b style="color:var(--status-serious)">VERIFY:</b> ${esc(out.verify_flags.join("; "))}</div>` : ""}
    <button id="detail-save-edits" class="btn primary">Save edits (human version becomes canonical)</button>`;
  })() : (cr && cr.status === "flagged" ? `
    <h3>Creative output — held by filter</h3>
    <div class="flagged-box">Matched: <b>${esc(cr.flags.join(", "))}</b>. Review the hidden draft below and approve only if it does not violate the red lines (no immigration/identity content in any direction).
      <details><summary>Show hidden draft</summary><pre class="log">${esc(JSON.stringify(cr.output, null, 2))}</pre></details>
      <div class="inline-actions" style="margin-top:8px">
        <button id="detail-approve-flagged" class="btn small">Approve (human override)</button>
        <button id="detail-discard-flagged" class="btn small danger">Discard output</button>
      </div>
    </div>` : "");
  return `
  <div class="modal" id="modal-detail">
    <div class="modal-box" style="max-width:860px">
      <div class="inline-actions"><h2 style="margin:0">Row detail</h2><span class="spacer"></span><button id="detail-close" class="btn ghost">✕ Close</button></div>
      <div class="detail-grid" style="margin-top:10px">
        <div>
          <h3>Original post (scrubbed)</h3>
          <p style="white-space:pre-wrap;font-size:.85rem">${esc(row.post_text)}</p>
          ${row.summary ? `<h3>Comment summary (scrubbed)</h3><p style="white-space:pre-wrap;font-size:.85rem">${esc(row.summary)}</p>` : ""}
          ${kv("Week:", row.week)}${kv("Date:", row.date)}${kv("Category:", row.category)}${kv("Tag:", row.tag)}${kv("Comments:", row.n_comments)}
          ${row.link ? `<div class="kv"><b>Link:</b> <a href="${esc(row.link)}" target="_blank" rel="noopener">source ↗</a></div>` : ""}
          ${row.truncated ? `<div class="kv"><b>⚠</b> Truncated to length limit before analysis.</div>` : ""}
        </div>
        <div>
          <h3>Classification ${c ? tierBadge(c.strategic_tier) : ""}</h3>
          ${c ? `
            ${kv("Issue:", c.issue_summary)}
            ${kv("Attribution:", c.attribution + (c.attribution_note ? " — " + c.attribution_note : ""))}
            ${kv("Segments:", (c.primary_segments || []).join(", "))}
            ${kv("Salience asymmetry:", c.salience_asymmetry)}
            ${kv("Values tension:", c.values_tension)}
            ${kv("Suggested framing:", c.suggested_framing)}
            ${kv("Backfire:", c.backfire_risk + (c.backfire_note ? " — " + c.backfire_note : ""))}
            ${kv("Confidence:", c.confidence)}
            ${c.hard_rule ? `<div class="kv"><b style="color:var(--status-critical)">Hard rule enforced in code:</b> ${esc(c.hard_rule)}</div>` : ""}
            <div class="kv"><b>Model:</b> ${esc(res.model)} · <b>Prompts:</b> ${esc(res.promptVersion || "")} · <b>Status:</b> ${esc(res.status)}</div>
            <div class="inline-actions"><button id="detail-rerun" class="btn small">Re-run this row</button>
            <button id="detail-reviewed" class="btn small">${p.reviewed[row.id] ? "Reviewed ✓" : "Mark reviewed"}</button></div>
          ` : `<p class="muted">Not classified yet${res && res.error ? " — " + esc(res.error) : ""}.</p>`}
        </div>
      </div>
      ${creativeEdit}
    </div>
  </div>`;
}

function wireDetail() {
  if (!S.detailRowId) return;
  const id = S.detailRowId;
  $("#detail-close").onclick = () => { S.detailRowId = null; render(); };
  $("#modal-detail").onclick = e => { if (e.target.id === "modal-detail") { S.detailRowId = null; render(); } };
  $("#detail-rerun") && ($("#detail-rerun").onclick = () => {
    const row = S.project.rows.find(r => r.id === id);
    S.detailRowId = null; S.step = "run";
    startRun(1, [row]);
  });
  $("#detail-reviewed") && ($("#detail-reviewed").onclick = async () => { S.project.reviewed[id] = true; await save(); render(); });
  $("#detail-save-edits") && ($("#detail-save-edits").onclick = async () => {
    const cr = S.project.creative[id];
    document.querySelectorAll("[data-edit]").forEach(ta => { cr.edits[ta.dataset.edit] = ta.value; });
    cr.editedAt = new Date().toISOString();
    await save(); alert("Edits saved. Your version is now canonical; the model draft is retained for audit.");
  });
  $("#detail-approve-flagged") && ($("#detail-approve-flagged").onclick = async () => {
    const cr = S.project.creative[id];
    cr.status = "ok"; cr.humanApproved = true; S.project.reviewed[id] = true;
    await save(); render();
  });
  $("#detail-discard-flagged") && ($("#detail-discard-flagged").onclick = async () => {
    delete S.project.creative[id]; S.project.reviewed[id] = true;
    await save(); render();
  });
}
