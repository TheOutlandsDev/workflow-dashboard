// OUTLANDS: local view preferences only. Never store tasks, history or drafts here.
export const STORAGE_KEY = "outlands.workflow.saved-views.v1";
export const MAX_VIEWS = 20;
export const MAX_STORAGE_LENGTH = 32768;
const KEYS = ["project", "assignee", "status", "priority", "archive", "due", "sort", "view", "search"];
const ALLOWED = {
  project: ["", "Waypoint", "Fieldwork", "Relay"],
  assignee: ["", "Mira Chen", "Theo Lane", "Jules Park", "Unassigned"],
  status: ["", "backlog", "in_progress", "review", "blocked", "done"],
  priority: ["", "low", "medium", "high"], archive: ["active", "archived", "all"],
  due: ["all", "overdue", "today", "next_7_days", "no_due_date"],
  sort: ["updated", "due_date"], view: ["list", "board"],
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
export class SavedViewError extends Error {
  constructor(code, message) { super(message); this.name = "SavedViewError"; this.code = code; }
}
function invalid() { throw new SavedViewError("invalid_storage", "Stored saved views are invalid or from an unsupported version. Existing storage was left unchanged."); }
function exact(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}
export function viewName(value) {
  if (typeof value !== "string") throw new SavedViewError("invalid_name", "Use a view name of 1–50 characters on one line.");
  const name = value.trim();
  if (!name || name.length > 50 || CONTROL.test(name)) throw new SavedViewError("invalid_name", "Use a view name of 1–50 characters on one line.");
  return name;
}
const nameKey = (name) => name.normalize("NFKC").toLowerCase();
export function viewSettings(value) {
  if (!exact(value, KEYS)) invalid();
  for (const [key, choices] of Object.entries(ALLOWED)) if (!choices.includes(value[key])) invalid();
  if (typeof value.search !== "string" || value.search.length > 100 || CONTROL.test(value.search) || value.search !== value.search.trim()) invalid();
  return Object.fromEntries(KEYS.map((key) => [key, value[key]]));
}
export function decodeViews(raw) {
  if (raw === null) return [];
  if (typeof raw !== "string" || raw.length > MAX_STORAGE_LENGTH) invalid();
  let data;
  try { data = JSON.parse(raw); } catch { invalid(); }
  if (!exact(data, ["version", "views"]) || data.version !== 1 || !Array.isArray(data.views) || data.views.length > MAX_VIEWS) invalid();
  const ids = new Set(), names = new Set();
  return data.views.map((entry) => {
    if (!exact(entry, ["id", "name", "settings"]) || typeof entry.id !== "string" || !UUID.test(entry.id)) invalid();
    let name;
    try { name = viewName(entry.name); } catch { invalid(); }
    if (name !== entry.name || ids.has(entry.id) || names.has(nameKey(name))) invalid();
    ids.add(entry.id); names.add(nameKey(name));
    return {id: entry.id, name, settings: viewSettings(entry.settings)};
  });
}
export class SavedViewsStore {
  constructor(storage, idFactory = () => crypto.randomUUID()) { this.storage = storage; this.idFactory = idFactory; }
  read() {
    let raw;
    try { raw = this.storage().getItem(STORAGE_KEY); }
    catch { return {status: "unavailable", raw: null, views: []}; }
    try { return {status: "ready", raw, views: decodeViews(raw)}; }
    catch { return {status: "invalid", raw, views: []}; }
  }
  current() {
    const result = this.read();
    if (result.status === "invalid") invalid();
    if (result.status !== "ready") throw new SavedViewError("storage_unavailable", "Browser storage is unavailable. Check browser settings, then retry saved views.");
    return result;
  }
  write(expectedRaw, change) {
    const current = this.current();
    if (current.raw !== expectedRaw) throw new SavedViewError("changed", "Saved views changed in another tab. Review the latest selection, then try again.");
    const views = change(current.views);
    const raw = JSON.stringify({version: 1, views});
    decodeViews(raw);
    try { this.storage().setItem(STORAGE_KEY, raw); }
    catch { throw new SavedViewError("write_failed", "This change could not be saved in browser storage. The name you entered is kept; check browser settings or available space, then retry."); }
    return {status: "ready", raw, views};
  }
  add(name, settings, expectedRaw) {
    name = viewName(name); settings = viewSettings(settings);
    return this.write(expectedRaw, (views) => {
      if (views.length >= MAX_VIEWS) throw new SavedViewError("limit", "This browser already has 20 saved views. Remove a view before adding another.");
      if (views.some((entry) => nameKey(entry.name) === nameKey(name))) throw new SavedViewError("duplicate", "A saved view already uses that name. Choose a different name.");
      return [...views, {id: this.idFactory(), name, settings}];
    });
  }
  rename(id, name, expectedRaw) {
    name = viewName(name);
    return this.write(expectedRaw, (views) => {
      if (!views.some((entry) => entry.id === id)) throw new SavedViewError("missing", "That saved view no longer exists. Choose another view.");
      if (views.some((entry) => entry.id !== id && nameKey(entry.name) === nameKey(name))) throw new SavedViewError("duplicate", "A saved view already uses that name. Choose a different name.");
      return views.map((entry) => entry.id === id ? {...entry, name} : entry);
    });
  }
  remove(id, expectedRaw) {
    return this.write(expectedRaw, (views) => {
      if (!views.some((entry) => entry.id === id)) throw new SavedViewError("missing", "That saved view no longer exists. Choose another view.");
      return views.filter((entry) => entry.id !== id);
    });
  }
  restore(entry, expectedRaw) {
    // Undo applies only to the one deleted preference retained in this page's memory.
    const checked = decodeViews(JSON.stringify({version: 1, views: [entry]}))[0];
    return this.write(expectedRaw, (views) => {
      if (views.length >= MAX_VIEWS || views.some((item) => item.id === checked.id || nameKey(item.name) === nameKey(checked.name))) throw new SavedViewError("changed", "This view cannot be restored because the saved views changed. Review the current list.");
      return [...views, checked];
    });
  }
}
