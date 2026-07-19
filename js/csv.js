/* Minimal, tolerant CSV parser + serializer (RFC 4180-ish, handles quotes,
   embedded newlines, CRLF, BOM). No dependency so the app works offline;
   XLSX files go through SheetJS when the CDN is available. */

const CSVUtil = {
  parse(text) {
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1); // strip BOM
    const rows = [];
    let row = [], field = "", inQuotes = false, i = 0;
    const pushField = () => { row.push(field); field = ""; };
    const pushRow = () => { rows.push(row); row = []; };
    while (i < text.length) {
      const c = text[i];
      if (inQuotes) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQuotes = false; i++; continue;
        }
        field += c; i++; continue;
      }
      if (c === '"') { inQuotes = true; i++; continue; }
      if (c === ",") { pushField(); i++; continue; }
      if (c === "\r") { if (text[i + 1] === "\n") i++; pushField(); pushRow(); i++; continue; }
      if (c === "\n") { pushField(); pushRow(); i++; continue; }
      field += c; i++;
    }
    if (field.length || row.length) { pushField(); pushRow(); }
    // drop fully-empty trailing rows
    while (rows.length && rows[rows.length - 1].every(f => f.trim() === "")) rows.pop();
    return rows;
  },

  /** Parse to array of objects using the first row as headers. */
  parseObjects(text) {
    const rows = this.parse(text);
    if (!rows.length) return { headers: [], records: [] };
    const headers = rows[0].map(h => h.trim());
    const records = rows.slice(1).map(r => {
      const o = {};
      headers.forEach((h, idx) => { o[h] = r[idx] !== undefined ? r[idx] : ""; });
      return o;
    });
    return { headers, records };
  },

  esc(v) {
    v = v === null || v === undefined ? "" : String(v);
    return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  },

  serialize(headers, rows) {
    const lines = [headers.map(h => this.esc(h)).join(",")];
    for (const r of rows) lines.push(headers.map(h => this.esc(r[h])).join(","));
    return "﻿" + lines.join("\r\n");
  },

  download(filename, text, mime = "text/csv;charset=utf-8") {
    const blob = text instanceof Blob ? text : new Blob([text], { type: mime });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
};
