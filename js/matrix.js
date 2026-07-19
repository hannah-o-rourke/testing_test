/* Aggregation — the issue-cluster × segment matrix rolled up from row results.
   Groups by category Theme (text before the first "."), falling back to the
   LLM issue_summary's first words when no category exists.
   Divergence (tier / attribution splits within a cluster) is surfaced, not
   hidden — divergence is a research finding. */

const Matrix = {
  clusterKey(row, classification) {
    if (row.category) return row.category.split(".")[0].trim();
    if (classification && classification.issue_summary) {
      return classification.issue_summary.split(/[,:—-]/)[0].trim().slice(0, 40);
    }
    return "Uncategorised";
  },

  tierRank: { tier1_lead: 0, tier2_targeted: 1, use_with_care: 2, do_not_use: 3, ignore: 4 },
  riskVal: { low: 1, medium: 2, high: 3 },

  build(project) {
    const clusters = new Map();
    for (const row of project.rows) {
      if (project.excluded && project.excluded[row.id]) continue;
      const res = project.results[row.id];
      if (!res || !res.classification) continue;
      const c = res.classification;
      const key = this.clusterKey(row, c);
      if (!clusters.has(key)) {
        clusters.set(key, {
          cluster: key, volume: 0,
          tiers: {}, attributions: {}, segments: {}, risks: [],
          subthemes: {}, framings: []
        });
      }
      const cl = clusters.get(key);
      cl.volume++;
      cl.tiers[c.strategic_tier] = (cl.tiers[c.strategic_tier] || 0) + 1;
      cl.attributions[c.attribution || "unclear"] = (cl.attributions[c.attribution || "unclear"] || 0) + 1;
      for (const s of c.primary_segments || []) cl.segments[s] = (cl.segments[s] || 0) + 1;
      if (this.riskVal[c.backfire_risk]) cl.risks.push(this.riskVal[c.backfire_risk]);
      const sub = (row.category.split(".")[1] || "").trim();
      if (sub) cl.subthemes[sub] = (cl.subthemes[sub] || 0) + 1;
      if (c.suggested_framing && cl.framings.length < 3 && (c.strategic_tier === "tier1_lead" || c.strategic_tier === "tier2_targeted")) {
        cl.framings.push(c.suggested_framing);
      }
    }

    const rows = [...clusters.values()].map(cl => {
      const modal = obj => Object.entries(obj).sort((a, b) => b[1] - a[1])[0];
      const [modalTier, modalTierN] = modal(cl.tiers) || ["", 0];
      const [modalAttr, modalAttrN] = modal(cl.attributions) || ["unclear", 0];
      const tierSplit = Object.keys(cl.tiers).length > 1;
      const attrSplit = Object.keys(cl.attributions).length > 1;
      const segSorted = Object.entries(cl.segments).sort((a, b) => b[1] - a[1]);
      const meanRisk = cl.risks.length ? cl.risks.reduce((a, b) => a + b, 0) / cl.risks.length : 0;
      return {
        cluster: cl.cluster,
        volume: cl.volume,
        modalTier, tierAgreement: cl.volume ? modalTierN / cl.volume : 0,
        tierSplit: tierSplit ? cl.tiers : null,
        attribution: modalAttr, attrAgreement: cl.volume ? modalAttrN / cl.volume : 0,
        attrSplit: attrSplit ? cl.attributions : null,
        primarySegments: segSorted.slice(0, 2).map(([s]) => s),
        secondarySegments: segSorted.slice(2, 4).map(([s]) => s),
        segmentCounts: cl.segments,
        meanBackfire: meanRisk,
        backfireLabel: meanRisk >= 2.4 ? "high" : meanRisk >= 1.6 ? "medium" : meanRisk > 0 ? "low" : "—",
        coreFraming: cl.framings[0] || "",
        subthemes: cl.subthemes
      };
    });
    rows.sort((a, b) => (this.tierRank[a.modalTier] ?? 9) - (this.tierRank[b.modalTier] ?? 9) || b.volume - a.volume);
    return rows;
  },

  /* Dashboard aggregates */
  dashboard(project) {
    const tiers = {}, segments = {}, weekly = {}, confidence = {};
    let classified = 0;
    for (const row of project.rows) {
      const res = project.results[row.id];
      if (!res || !res.classification) continue;
      classified++;
      const c = res.classification;
      tiers[c.strategic_tier] = (tiers[c.strategic_tier] || 0) + 1;
      confidence[c.confidence || "?"] = (confidence[c.confidence || "?"] || 0) + 1;
      for (const s of c.primary_segments || []) segments[s] = (segments[s] || 0) + 1;
      const wk = row.week || "unknown";
      if (!weekly[wk]) weekly[wk] = { total: 0, actionable: 0 };
      weekly[wk].total++;
      if (c.strategic_tier === "tier1_lead" || c.strategic_tier === "tier2_targeted") weekly[wk].actionable++;
    }
    return { tiers, segments, weekly, confidence, classified };
  }
};
