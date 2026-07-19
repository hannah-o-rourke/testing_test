/* Exports: row-level CSV/XLSX, three-sheet matrix XLSX (CSV fallback when
   SheetJS is unavailable), playbook Markdown. Every export embeds framework
   version, model versions, run date, row counts and review-queue status. */

const Exporter = {
  hasXLSX() { return typeof XLSX !== "undefined"; },

  meta(project, settings) {
    const results = Object.values(project.results || {});
    const pending = results.filter(r => r.status === "needs_review" || r.status === "error").length +
      Object.values(project.creative || {}).filter(c => c.status === "flagged" || c.status === "error").length;
    const reviewedAll = pending === 0 ? "complete" : pending + " item(s) outstanding";
    return {
      "Tool": "Local Issues Strategy Tool (static build)",
      "Project": project.name,
      "Constituency": project.constituency || "",
      "Framework": project.framework.name,
      "Framework version": project.framework.version,
      "Prompt version": project.framework.promptVersion,
      "Classification model": settings.model1,
      "Creative model": settings.model2,
      "Export date": new Date().toISOString(),
      "Rows ingested": project.rows.length,
      "Rows classified": results.length,
      "Review queue": reviewedAll,
      "Caveats": "Posting salience ≠ population salience; segment prevalence inferred, not measured; verify all attributions; persuasion-only scope."
    };
  },

  rowLevelRecords(project) {
    return project.rows.map(row => {
      const res = project.results[row.id] || {};
      const c = res.classification || {};
      const cr = project.creative[row.id];
      const creativeOut = cr && cr.output ? this.effectiveCreative(cr) : null;
      return {
        row_id: row.id, week: row.week, date: row.date, link: row.link,
        category: row.category, tag: row.tag,
        post_text: row.post_text, comment_summary: row.summary, n_comments: row.n_comments,
        issue_summary: c.issue_summary || "", attribution: c.attribution || "",
        attribution_note: c.attribution_note || "",
        primary_segments: (c.primary_segments || []).join("; "),
        salience_asymmetry: c.salience_asymmetry || "", values_tension: c.values_tension || "",
        suggested_framing: c.suggested_framing || "", backfire_risk: c.backfire_risk || "",
        backfire_note: c.backfire_note || "", strategic_tier: c.strategic_tier || "",
        confidence: c.confidence || "", hard_rule: c.hard_rule || "",
        result_status: res.status || "not_run", model: res.model || "",
        prompt_version: res.promptVersion || "",
        creative_status: cr ? cr.status : "",
        creative_flags: cr && cr.flags ? cr.flags.join("; ") : "",
        creative_group_post: creativeOut ? creativeOut.group_post : "",
        creative_messages: creativeOut ? (creativeOut.messages || []).map(m => `[${m.segment}] ${m.text}`).join(" || ") : "",
        creative_leaflet: creativeOut && creativeOut.leaflet_copy ? `${creativeOut.leaflet_copy.headline} — ${creativeOut.leaflet_copy.body}` : "",
        creative_watermark: cr && cr.output ? "DRAFT — verify all facts and attributions before use" : ""
      };
    });
  },

  /** Human edits are canonical; the model draft is retained for audit. */
  effectiveCreative(cr) {
    const out = JSON.parse(JSON.stringify(cr.output));
    for (const [path, val] of Object.entries(cr.edits || {})) {
      if (path === "group_post") out.group_post = val;
      else if (path.startsWith("leaflet.")) out.leaflet_copy[path.slice(8)] = val;
      else if (path.startsWith("message.")) { const i = +path.slice(8); if (out.messages[i]) out.messages[i].text = val; }
    }
    return out;
  },

  exportRowCSV(project, settings) {
    const records = this.rowLevelRecords(project);
    const headers = Object.keys(records[0] || { row_id: "" });
    const metaLines = Object.entries(this.meta(project, settings)).map(([k, v]) => `# ${k}: ${v}`).join("\r\n");
    CSVUtil.download(this.fname(project, "rows", "csv"), metaLines + "\r\n" + CSVUtil.serialize(headers, records));
  },

  matrixSheets(project, settings) {
    const rows = Matrix.build(project);
    const fw = project.framework;
    const sheet1 = rows.map(r => ({
      "Issue cluster": r.cluster,
      "Approx. post volume": r.volume,
      "Attribution (verify)": r.attribution + (r.attrSplit ? " [SPLIT: " + Object.entries(r.attrSplit).map(([k, v]) => `${k} ${v}`).join(", ") + "]" : ""),
      "Primary target segments": r.primarySegments.join(", "),
      "Secondary segments": r.secondarySegments.join(", "),
      "Core framing": r.coreFraming,
      "Backfire risk": r.backfireLabel,
      "Tier": (fw.tierLabels[r.modalTier] || r.modalTier) + (r.tierSplit ? " [SPLIT: " + Object.entries(r.tierSplit).map(([k, v]) => `${k} ${v}`).join(", ") + "]" : "")
    }));
    const sheet2 = fw.segments.map(s => ({
      "Segment": s.name, "Share of coalition (%)": s.share, "Traits": s.traits,
      "Local prevalence": s.prevalence, "Responds to (wedge levers)": s.respondsTo, "Repelled by (avoid)": s.repelledBy
    }));
    const sheet3 = Object.entries(this.meta(project, settings)).map(([k, v]) => ({ "Field": k, "Value": String(v) }));
    return { sheet1, sheet2, sheet3 };
  },

  exportMatrix(project, settings) {
    const { sheet1, sheet2, sheet3 } = this.matrixSheets(project, settings);
    if (this.hasXLSX()) {
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheet1), "Issue-Segment Matrix");
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheet2), "Segment reference");
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheet3), "Method notes");
      XLSX.writeFile(wb, this.fname(project, "matrix", "xlsx"));
    } else {
      const dump = (name, data) => {
        const headers = Object.keys(data[0] || {});
        CSVUtil.download(this.fname(project, name, "csv"), CSVUtil.serialize(headers, data));
      };
      dump("matrix", sheet1); dump("segment-reference", sheet2); dump("method-notes", sheet3);
    }
  },

  exportRowXLSX(project, settings) {
    if (!this.hasXLSX()) return this.exportRowCSV(project, settings);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(this.rowLevelRecords(project)), "Rows");
    const metaSheet = Object.entries(this.meta(project, settings)).map(([k, v]) => ({ Field: k, Value: String(v) }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(metaSheet), "Method notes");
    XLSX.writeFile(wb, this.fname(project, "rows", "xlsx"));
  },

  exportPlaybook(project, settings) {
    const meta = this.meta(project, settings);
    const fw = project.framework;
    const matrix = Matrix.build(project).filter(r => r.modalTier === "tier1_lead" || r.modalTier === "tier2_targeted");
    const lines = [];
    lines.push(`# Message playbook — ${project.name}`);
    lines.push("");
    lines.push(`> **DRAFT — verify all facts and attributions before use.**`);
    lines.push(`> Framework: ${meta["Framework"]} v${meta["Framework version"]} · Models: ${meta["Classification model"]} / ${meta["Creative model"]} · Exported ${meta["Export date"]}`);
    lines.push(`> Rows: ${meta["Rows ingested"]} ingested, ${meta["Rows classified"]} classified · Review queue: ${meta["Review queue"]}`);
    lines.push(`> ${meta["Caveats"]}`);
    lines.push("");
    for (const cl of matrix) {
      lines.push(`## ${cl.cluster}  (${fw.tierLabels[cl.modalTier] || cl.modalTier}, ~${cl.volume} posts)`);
      lines.push(`- **Attribution (verify):** ${cl.attribution}${cl.attrSplit ? " — split across " + Object.keys(cl.attrSplit).join(", ") : ""}`);
      lines.push(`- **Target segments:** ${cl.primarySegments.join(", ") || "—"}`);
      lines.push(`- **Backfire risk:** ${cl.backfireLabel}`);
      if (cl.coreFraming) lines.push(`- **Core framing:** ${cl.coreFraming}`);
      lines.push("");
      // best creative from rows in this cluster
      let added = 0;
      for (const row of project.rows) {
        if (added >= 3) break;
        const res = project.results[row.id];
        if (!res || !res.classification) continue;
        if (Matrix.clusterKey(row, res.classification) !== cl.cluster) continue;
        const cr = project.creative[row.id];
        if (!cr || !cr.output || cr.status === "flagged" || cr.status === "error") continue;
        const out = this.effectiveCreative(cr);
        added++;
        lines.push(`### Example ${added} — ${res.classification.issue_summary}`);
        for (const m of out.messages || []) lines.push(`- **Message (${m.segment}):** ${m.text}`);
        for (const d of out.digital_content || []) lines.push(`- **Content idea:** ${d.format} — ${d.idea}`);
        if (out.group_post) lines.push(`- **Group post draft:** ${out.group_post}`);
        if (out.leaflet_copy) lines.push(`- **Leaflet:** *${out.leaflet_copy.headline}* — ${out.leaflet_copy.body} (proof: ${out.leaflet_copy.proof_point})`);
        if ((out.verify_flags || []).length) lines.push(`- **VERIFY before use:** ${out.verify_flags.join("; ")}`);
        lines.push("");
      }
      if (!added) lines.push("_No approved creative generated yet for this cluster._\n");
    }
    CSVUtil.download(this.fname(project, "playbook", "md"), lines.join("\n"), "text/markdown;charset=utf-8");
  },

  fname(project, kind, ext) {
    const slug = (project.name || "project").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40);
    return `${slug}-${kind}-${new Date().toISOString().slice(0, 10)}.${ext}`;
  }
};
