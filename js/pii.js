/* PII scrub pass at ingestion (brief §3.1 / §7).
   Runs BEFORE anything is stored in analysis tables or sent to the LLM.
   Default is an irreversible scrub: originals are never persisted by this app —
   only the scrubbed text is stored. The unit of analysis is the post/issue,
   never the author.

   Heuristic, not perfect — the review queue and human pass remain the backstop. */

const PII = {
  // Common UK title + name patterns; standalone capitalised first+last names.
  patterns: [
    // emails
    { re: /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, tag: "[EMAIL]", key: "emails" },
    // UK phone numbers (07..., +44, 01/02 area codes, with spaces/dashes)
    { re: /(?:\+44\s?\d{2,4}|\(?0\d{2,4}\)?)[\s-]?\d{3,4}[\s-]?\d{3,4}\b/g, tag: "[PHONE]", key: "phones" },
    // house-level addresses: number + street name ending in a road word
    { re: /\b\d{1,4}[a-zA-Z]?\s+(?:[A-Z][a-z'’-]+\s){0,3}(?:Road|Rd|Street|St|Avenue|Ave|Close|Cl|Lane|Ln|Drive|Dr|Way|Court|Ct|Crescent|Terrace|Place|Gardens|Grove|Walk|Row|Parade)\b\.?/g, tag: "[ADDRESS]", key: "addresses" },
    // UK postcodes (full, house-level precision)
    { re: /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/g, tag: "[POSTCODE]", key: "postcodes" },
    // titled names: Mr/Mrs/Ms/Dr/Cllr + Name (keep "Cllr [NAME]" shape so role context survives)
    { re: /\b(Mr|Mrs|Ms|Miss|Dr|Cllr|Councillor|Rev|Sgt|PC)\.?\s+[A-Z][a-z'’-]+(?:\s+[A-Z][a-z'’-]+)?\b/g, tag: "$1 [NAME]", key: "names" },
    // "thanks to John Smith" style two-word capitalised names after common verbs/preps
    { re: /\b(thanks to|thank you|contact|message|call|ask for|speak to|posted by|from)\s+[A-Z][a-z'’-]+\s+[A-Z][a-z'’-]+\b/g, tag: "$1 [NAME]", key: "names" }
  ],

  scrub(text) {
    if (!text) return { text: "", counts: {} };
    let out = String(text);
    const counts = {};
    for (const p of this.patterns) {
      out = out.replace(p.re, (...m) => {
        counts[p.key] = (counts[p.key] || 0) + 1;
        // support one capture group in the tag ($1)
        return p.tag.includes("$1") ? p.tag.replace("$1", m[1]) : p.tag;
      });
    }
    return { text: out, counts };
  },

  totalCount(counts) {
    return Object.values(counts || {}).reduce((a, b) => a + b, 0);
  }
};
