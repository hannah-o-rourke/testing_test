/* Anthropic Messages API client — direct-from-browser.
   Requires the caller's own API key and the CORS opt-in header
   `anthropic-dangerous-direct-browser-access`. The key never leaves the
   browser except to api.anthropic.com.

   Synchronous calls with rate-limit backoff (the static-hosting adaptation of
   the brief's batch strategy); a small worker pool gives parallelism. */

const AnthropicAPI = {
  ENDPOINT: "https://api.anthropic.com/v1/messages",
  VERSION: "2023-06-01",

  async message({ apiKey, model, system, user, maxTokens = 900, signal }) {
    const maxAttempts = 5;
    let attempt = 0;
    for (;;) {
      attempt++;
      let res;
      try {
        res = await fetch(this.ENDPOINT, {
          method: "POST",
          signal,
          headers: {
            "content-type": "application/json",
            "x-api-key": apiKey,
            "anthropic-version": this.VERSION,
            "anthropic-dangerous-direct-browser-access": "true"
          },
          body: JSON.stringify({
            model,
            max_tokens: maxTokens,
            system,
            messages: [{ role: "user", content: user }]
          })
        });
      } catch (e) {
        if (signal && signal.aborted) throw e;
        if (attempt >= maxAttempts) throw new Error("Network error: " + e.message);
        await this._sleep(this._backoff(attempt), signal);
        continue;
      }

      if (res.status === 429 || res.status === 529 || res.status >= 500) {
        if (attempt >= maxAttempts) {
          throw new Error(`API error ${res.status} after ${maxAttempts} attempts`);
        }
        const retryAfter = parseInt(res.headers.get("retry-after") || "0", 10);
        await this._sleep(retryAfter ? retryAfter * 1000 : this._backoff(attempt), signal);
        continue;
      }

      const body = await res.json().catch(() => null);
      if (!res.ok) {
        const msg = body && body.error ? `${body.error.type}: ${body.error.message}` : `HTTP ${res.status}`;
        const err = new Error(msg);
        err.status = res.status;
        err.fatal = res.status === 401 || res.status === 403; // bad key etc — stop the run
        throw err;
      }

      const text = (body.content || [])
        .filter(b => b.type === "text")
        .map(b => b.text)
        .join("");
      return { text, usage: body.usage || {}, model: body.model, stopReason: body.stop_reason };
    }
  },

  /** Strip markdown fences if present, then JSON.parse. */
  parseJSON(text) {
    let t = (text || "").trim();
    if (t.startsWith("```")) {
      t = t.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
    }
    // tolerate leading prose before the first brace
    const first = t.indexOf("{");
    const last = t.lastIndexOf("}");
    if (first > 0 && last > first) t = t.slice(first, last + 1);
    return JSON.parse(t);
  },

  _backoff(attempt) { return Math.min(20000, 1500 * Math.pow(2, attempt - 1)) + Math.random() * 500; },
  _sleep(ms, signal) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(resolve, ms);
      if (signal) signal.addEventListener("abort", () => { clearTimeout(t); reject(new DOMException("Aborted", "AbortError")); }, { once: true });
    });
  },

  /** Run `tasks` (array of async fns) with a concurrency limit. Stops on fatal errors. */
  async pool(tasks, concurrency, { signal, onProgress, onError } = {}) {
    let idx = 0, done = 0, fatal = null;
    const workers = Array.from({ length: Math.max(1, concurrency) }, async () => {
      while (idx < tasks.length && !fatal && !(signal && signal.aborted)) {
        const my = idx++;
        try {
          await tasks[my]();
        } catch (e) {
          if (e && (e.fatal || e.name === "AbortError")) { fatal = e; break; }
          if (onError) onError(e, my);
        }
        done++;
        if (onProgress) onProgress(done, tasks.length);
      }
    });
    await Promise.all(workers);
    if (fatal && fatal.name !== "AbortError") throw fatal;
    return { done, aborted: !!(signal && signal.aborted) };
  }
};
