/* Analysis pipeline.
   Stage 1 — per-row strategic classification (strict JSON schema, one retry
   on parse failure, rows failing twice flagged needs_review, never dropped).
   Stage 2 — gated creative generation with a code-level output filter.
   Hard rules run in code before AND after the LLM call. */

const Pipeline = {

  /* ---------- ingestion ---------- */

  buildRows(records, mapping, framework) {
    const rows = [];
    for (const rec of records) {
      const get = role => (mapping[role] ? String(rec[mapping[role]] ?? "").trim() : "");
      const rawText = get("post_text");
      if (!rawText && !get("summary")) continue; // fully empty row
      const scrubText = PII.scrub(rawText);
      const scrubSummary = PII.scrub(get("summary") || get("comments"));
      const lim = framework.truncation;
      const truncated = scrubText.text.length > lim.postText || scrubSummary.text.length > lim.summary;
      const link = get("link");
      const row = {
        id: rowHash(link + "|" + rawText.slice(0, 400)),
        date: get("date"),
        week: get("week") || this.weekOf(get("date")),
        link,
        category: get("category"),
        tag: get("tag"),
        post_text: scrubText.text.slice(0, lim.postText),
        summary: scrubSummary.text.slice(0, lim.summary),
        n_comments: get("n_comments"),
        truncated,
        pii: PII.totalCount(scrubText.counts) + PII.totalCount(scrubSummary.counts)
      };
      rows.push(row);
    }
    return rows;
  },

  weekOf(dateStr) {
    const d = new Date(dateStr);
    if (isNaN(d)) return "";
    const monday = new Date(d);
    monday.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return monday.toISOString().slice(0, 10);
  },

  /** Validation report before run (brief §3.1): empty rows, duplicate links,
      weekly volume spikes, truncated rows, PII scrub counts. */
  validate(rows) {
    const report = { total: rows.length, empty: 0, dupLinks: [], spikes: [], truncated: 0, piiScrubbed: 0, weeks: {} };
    const seen = new Map();
    for (const r of rows) {
      if (!r.post_text) report.empty++;
      if (r.truncated) report.truncated++;
      report.piiScrubbed += r.pii || 0;
      if (r.link) {
        if (seen.has(r.link)) report.dupLinks.push(r.link);
        else seen.set(r.link, true);
      }
      const wk = r.week || "unknown";
      report.weeks[wk] = (report.weeks[wk] || 0) + 1;
    }
    const counts = Object.entries(report.weeks).filter(([w]) => w !== "unknown").map(([, c]) => c).sort((a, b) => a - b);
    if (counts.length >= 4) {
      const median = counts[Math.floor(counts.length / 2)];
      for (const [w, c] of Object.entries(report.weeks)) {
        if (w !== "unknown" && c > median * 2.5) report.spikes.push({ week: w, count: c, median });
      }
    }
    return report;
  },

  /* ---------- hard rules (code, not prompt) ---------- */

  matchHardRule(row, framework) {
    for (const rule of framework.hardRules) {
      const re = new RegExp(rule.regex, "i");
      for (const f of rule.fields) {
        if (re.test(row[f] || "")) return rule;
      }
    }
    return null;
  },

  enforceHardRules(row, classification, framework) {
    const rule = this.matchHardRule(row, framework);
    if (rule) {
      Object.assign(classification, rule.set);
      classification.hard_rule = rule.id;
      if (!/hard rule/i.test(classification.backfire_note || "")) {
        classification.backfire_note = ((classification.backfire_note || "") + " [Hard rule applied in code: " + rule.description.split("→")[0].trim() + "]").trim();
      }
    }
    // classification content itself can also trip the rule set (e.g. the model
    // says the issue is immigration even though the tags didn't)
    const contentRe = new RegExp(framework.hardRules[0].regex, "i");
    if (contentRe.test(classification.issue_summary || "") && classification.strategic_tier !== "ignore") {
      classification.strategic_tier = "do_not_use";
      classification.hard_rule = classification.hard_rule || framework.hardRules[0].id;
    }
    return classification;
  },

  validClassification(c, framework) {
    if (!c || typeof c !== "object") return false;
    if (!framework.tiers.includes(c.strategic_tier)) return false;
    if (!c.issue_summary) return false;
    return true;
  },

  /* ---------- Stage 1 ---------- */

  fillTemplate(tpl, vars) {
    return tpl.replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ""));
  },

  async classifyRow(row, framework, { apiKey, model, signal }) {
    const user = this.fillTemplate(framework.classificationUserTemplate, {
      date: row.date, category: row.category, tag: row.tag,
      post_text: row.post_text + (row.truncated ? "\n[TRUNCATED]" : ""),
      summary: row.summary, n_comments: row.n_comments
    });
    let usage = { input_tokens: 0, output_tokens: 0 };
    let parsed = null, lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const sys = framework.classificationSystemPrompt +
        (attempt > 0 ? "\n\nIMPORTANT: your previous reply was not valid JSON. Respond with ONLY the JSON object." : "");
      const res = await AnthropicAPI.message({ apiKey, model, system: sys, user, maxTokens: 700, signal });
      usage.input_tokens += res.usage.input_tokens || 0;
      usage.output_tokens += res.usage.output_tokens || 0;
      try {
        parsed = AnthropicAPI.parseJSON(res.text);
        break;
      } catch (e) { lastErr = e; }
    }
    if (!parsed || !this.validClassification(parsed, framework)) {
      return {
        rowId: row.id, status: "needs_review",
        error: "JSON parse/schema failure" + (lastErr ? ": " + lastErr.message : ""),
        classification: parsed || null, model, promptVersion: framework.promptVersion,
        usage, ts: new Date().toISOString()
      };
    }
    if (!Array.isArray(parsed.primary_segments)) parsed.primary_segments = parsed.primary_segments ? [String(parsed.primary_segments)] : [];
    this.enforceHardRules(row, parsed, framework);
    const status = parsed.confidence === "low" ? "needs_review" : "ok";
    return {
      rowId: row.id, status, classification: parsed,
      model, promptVersion: framework.promptVersion, usage, ts: new Date().toISOString()
    };
  },

  /** Idempotent, resumable Stage 1 run over a project.
      Only processes rows with no result, failed results, or force-listed ids. */
  stage1Targets(project, { forceIds = null, rerunFailed = true } = {}) {
    return project.rows.filter(r => {
      if (project.excluded && project.excluded[r.id]) return false;
      if (forceIds) return forceIds.includes(r.id);
      const res = project.results[r.id];
      if (!res) return true;
      if (rerunFailed && res.status === "error") return true;
      return false;
    });
  },

  async runStage1(project, targets, settings, hooks = {}) {
    const framework = project.framework;
    const apiKey = Store.getApiKey();
    const tasks = targets.map(row => async () => {
      // pre-LLM hard rule: record without an API call when skipLLM is set
      const rule = this.matchHardRule(row, framework);
      if (rule && rule.skipLLM) {
        project.results[row.id] = {
          rowId: row.id, status: "ok",
          classification: Object.assign({
            issue_summary: "(hard rule) " + rule.description,
            attribution: "unclear", attribution_note: "", primary_segments: [],
            salience_asymmetry: "low", values_tension: "none", suggested_framing: "",
            backfire_risk: "high", backfire_note: "Hard rule applied in code",
            confidence: "high", hard_rule: rule.id
          }, rule.set),
          model: "(none — hard rule)", promptVersion: framework.promptVersion,
          usage: { input_tokens: 0, output_tokens: 0 }, ts: new Date().toISOString()
        };
        return;
      }
      try {
        project.results[row.id] = await this.classifyRow(row, framework, {
          apiKey, model: settings.model1, signal: hooks.signal
        });
      } catch (e) {
        if (e.name === "AbortError" || e.fatal) throw e;
        project.results[row.id] = {
          rowId: row.id, status: "error", error: e.message,
          model: settings.model1, promptVersion: framework.promptVersion, ts: new Date().toISOString()
        };
      }
      if (hooks.onRow) hooks.onRow(row.id);
    });
    return AnthropicAPI.pool(tasks, settings.concurrency, hooks);
  },

  /* ---------- Stage 2 (gated) ---------- */

  /** Rows eligible for creative generation — gate enforced in code, not prompt. */
  creativeEligible(project, { includeTier3 = false } = {}) {
    const out = [];
    for (const row of project.rows) {
      const res = project.results[row.id];
      if (!res || !res.classification) continue;
      const c = res.classification;
      if (c.hard_rule) continue;                       // hard-rule rows never get creative
      const t = c.strategic_tier;
      const ok = t === "tier1_lead" || t === "tier2_targeted" || (includeTier3 && t === "use_with_care");
      if (ok && !(project.excluded && project.excluded[row.id])) out.push(row);
    }
    return out;
  },

  outputFilterHits(creative, framework) {
    const re = new RegExp(framework.outputFilterRegex, "gi");
    const texts = [];
    (creative.messages || []).forEach(m => texts.push(m.text, m.rationale));
    (creative.digital_content || []).forEach(d => texts.push(d.format, d.idea, d.execution_note));
    texts.push(creative.group_post);
    if (creative.leaflet_copy) texts.push(creative.leaflet_copy.headline, creative.leaflet_copy.body, creative.leaflet_copy.proof_point);
    const hits = new Set();
    for (const t of texts) {
      if (!t) continue;
      const m = String(t).match(re);
      if (m) m.forEach(x => hits.add(x.toLowerCase()));
    }
    return [...hits];
  },

  async generateCreative(row, classification, framework, { apiKey, model, signal }) {
    const user = this.fillTemplate(framework.creativeUserTemplate, {
      post_text: row.post_text,
      issue_summary: classification.issue_summary,
      strategic_tier: classification.strategic_tier,
      attribution: classification.attribution,
      attribution_note: classification.attribution_note,
      primary_segments: (classification.primary_segments || []).join(", "),
      suggested_framing: classification.suggested_framing,
      values_tension: classification.values_tension,
      backfire_note: classification.backfire_note
    });
    let usage = { input_tokens: 0, output_tokens: 0 };
    let parsed = null, lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const sys = framework.creativeSystemPrompt +
        (attempt > 0 ? "\n\nIMPORTANT: your previous reply was not valid JSON. Respond with ONLY the JSON object." : "");
      const res = await AnthropicAPI.message({ apiKey, model, system: sys, user, maxTokens: 1400, signal });
      usage.input_tokens += res.usage.input_tokens || 0;
      usage.output_tokens += res.usage.output_tokens || 0;
      try { parsed = AnthropicAPI.parseJSON(res.text); break; } catch (e) { lastErr = e; }
    }
    if (!parsed) {
      return { rowId: row.id, status: "error", error: "JSON parse failure: " + (lastErr && lastErr.message), model, usage, ts: new Date().toISOString() };
    }
    const flags = this.outputFilterHits(parsed, framework);
    return {
      rowId: row.id,
      status: flags.length ? "flagged" : "ok",
      flags, output: parsed, model, usage, ts: new Date().toISOString(),
      edits: {} // human edits stored as canonical; model draft retained in `output`
    };
  },

  async runStage2(project, targets, settings, hooks = {}) {
    const framework = project.framework;
    const apiKey = Store.getApiKey();
    const tasks = targets.map(row => async () => {
      const res = project.results[row.id];
      try {
        project.creative[row.id] = await this.generateCreative(row, res.classification, framework, {
          apiKey, model: settings.model2, signal: hooks.signal
        });
      } catch (e) {
        if (e.name === "AbortError" || e.fatal) throw e;
        project.creative[row.id] = { rowId: row.id, status: "error", error: e.message, model: settings.model2, ts: new Date().toISOString() };
      }
      if (hooks.onRow) hooks.onRow(row.id);
    });
    return AnthropicAPI.pool(tasks, settings.concurrency, hooks);
  },

  /* ---------- cost estimate ---------- */

  estimate(rows, framework, model, stage) {
    const price = MODEL_PRICING[model] || MODEL_PRICING["claude-haiku-4-5"];
    const sysTokens = Math.ceil((stage === 1 ? framework.classificationSystemPrompt : framework.creativeSystemPrompt).length / 4);
    let inTok = 0;
    for (const r of rows) {
      inTok += sysTokens + Math.ceil(((r.post_text || "").length + (r.summary || "").length + 200) / 4);
    }
    const outTok = rows.length * (stage === 1 ? 250 : 600);
    const usd = (inTok / 1e6) * price.input + (outTok / 1e6) * price.output;
    return { rows: rows.length, inputTokens: inTok, outputTokens: outTok, usd, gbp: usd * USD_TO_GBP };
  }
};
