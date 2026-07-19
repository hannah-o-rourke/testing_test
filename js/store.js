/* IndexedDB persistence. Projects (including scrubbed rows, results and
   creative outputs) live entirely in the user's browser.
   "Delete project" really deletes. */

const Store = {
  DB: "list-strategy-tool",
  VERSION: 1,
  _db: null,

  open() {
    if (this._db) return Promise.resolve(this._db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(this.DB, this.VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("projects")) {
          db.createObjectStore("projects", { keyPath: "id" });
        }
      };
      req.onsuccess = () => { this._db = req.result; resolve(this._db); };
      req.onerror = () => reject(req.error);
    });
  },

  async saveProject(project) {
    project.updatedAt = new Date().toISOString();
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("projects", "readwrite");
      tx.objectStore("projects").put(project);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  },

  async getProject(id) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const req = db.transaction("projects").objectStore("projects").get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  },

  async listProjects() {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const req = db.transaction("projects").objectStore("projects").getAll();
      req.onsuccess = () => {
        const list = (req.result || []).map(p => ({
          id: p.id, name: p.name, constituency: p.constituency,
          rowCount: (p.rows || []).length,
          resultCount: Object.keys(p.results || {}).length,
          updatedAt: p.updatedAt, frameworkName: p.framework && p.framework.name
        }));
        list.sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  },

  async deleteProject(id) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("projects", "readwrite");
      tx.objectStore("projects").delete(id);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  },

  /* Settings live in localStorage; API key location depends on "remember". */
  getSettings() {
    let s = {};
    try { s = JSON.parse(localStorage.getItem("list-settings") || "{}"); } catch (e) {}
    return Object.assign({
      model1: "claude-haiku-4-5",
      model2: "claude-sonnet-4-6",
      concurrency: 4,
      capGBP: 25,
      rememberKey: false
    }, s);
  },
  saveSettings(s) { localStorage.setItem("list-settings", JSON.stringify(s)); },

  getApiKey() {
    return localStorage.getItem("list-apikey") || sessionStorage.getItem("list-apikey") || "";
  },
  setApiKey(key, remember) {
    localStorage.removeItem("list-apikey");
    sessionStorage.removeItem("list-apikey");
    if (!key) return;
    (remember ? localStorage : sessionStorage).setItem("list-apikey", key);
  }
};

/* FNV-1a hash for stable row ids (dedupe / resume keyed on row hash). */
function rowHash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (h * 0x01000193) >>> 0;
  }
  return ("0000000" + h.toString(16)).slice(-8);
}
