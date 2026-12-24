// A field's earlier queries, newest first, per repository: localStorage `key` holds { scope: [text] }. The scope is the
// repo's common git dir, the same for all its worktrees, or the folder outside git (main.js sets it).
const CAP = 50, SCOPES = 50;

export class QueryHistory {
  // list: the snapshot being stepped through ([the field's own text, ...earlier ones]); shown: what step() last gave;
  // draft: the last query saved only because typing paused (a longer one that starts with it replaces it).
  constructor(key) { this.key = key; this.scope = null; this.list = null; this.at = 0; this.shown = null; this.draft = null; }
  // null: not known yet, nothing is saved or brought back.
  setScope(scope) { if (scope !== this.scope) { this.scope = scope; this.list = null; this.draft = null; } }
  all() {
    try { const o = JSON.parse(localStorage.getItem(this.key) ?? "{}"); return o && typeof o === "object" && !Array.isArray(o) ? o : {}; }
    catch { return {}; }
  }
  load() { const l = this.all()[this.scope]; return Array.isArray(l) ? l.filter(q => typeof q === "string") : []; }
  add(q, paused = false) {
    this.list = null;
    const grown = this.draft;
    this.draft = paused && q.trim() ? q : null;
    if (!q.trim() || this.scope === null) return;
    const old = this.load(), next = [q, ...old.filter(x => x !== q && !(grown && x === grown && q.startsWith(grown)))].slice(0, CAP);
    if (JSON.stringify(next) === JSON.stringify(old)) return;
    // The scope used last goes first; the ones past SCOPES are dropped.
    const rest = Object.entries(this.all()).filter(([s]) => s !== this.scope);
    try { localStorage.setItem(this.key, JSON.stringify(Object.fromEntries([[this.scope, next], ...rest].slice(0, SCOPES)))); } catch {}
  }
  // Typing paused on q: save it, unless it is a query brought back by step().
  paused(q) { if (!this.list || q !== this.shown) this.add(q, true); }
  // dir -1: an older query, 1: a newer one, back to the text the field had. null: nothing further that way.
  step(dir, current) {
    if (!this.list || current !== this.shown) {
      if (dir > 0) return null;
      this.add(current, true);
      this.list = [current, ...this.load().filter(q => q !== current)]; this.at = 0;
    }
    const at = this.at - dir;
    this.shown = this.list[this.at];
    if (at < 0 || at >= this.list.length) return null;
    this.at = at;
    return this.shown = this.list[at];
  }
}
