import {SavedViewsStore, SavedViewError, STORAGE_KEY, MAX_VIEWS, viewSettings} from "./saved-views.mjs";
// OUTLANDS Workflow: buildless, same-origin UI. All task text is untrusted.
const $ = (id) => document.getElementById(id);
const labels = {backlog: "Backlog", in_progress: "In progress", review: "In review", blocked: "Blocked", done: "Done", low: "Low", medium: "Medium", high: "High"};
const nextAction = {backlog: "Return to backlog", in_progress: "Start work", review: "Send to review", blocked: "Mark blocked", done: "Complete task"};
const state = {meta: null, tasks: [], tasksReady: false, total: 0, project: "", view: "list", search: "", status: "", priority: "", assignee: "", archive: "active", due: "all", sort: "updated", planningDate: null, taskRequest: null, taskSequence: 0, workloadRequest: null, workloadSequence: 0, detailRequest: null, detailSequence: 0, detail: null, createPending: false, transitionPending: false, editTask: null, editTrigger: null, editConflict: false};
let searchTimer;
let toastTimer;
const dialogTriggers = new Map();

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined && text !== null) element.textContent = String(text);
  return element;
}
function button(text, className, action) {
  const element = node("button", className, text);
  element.type = "button";
  element.addEventListener("click", action);
  return element;
}
function setConnection(online) {
  $("connection").classList.toggle("online", online);
  $("connection").classList.toggle("offline", !online);
  $("connection-label").textContent = online ? "Connected to local API" : "Local API unavailable";
}
class ApiError extends Error {
  constructor(status, payload) {
    super(payload?.error?.message || "The local API could not complete this request.");
    this.status = status;
    this.code = payload?.error?.code;
    this.fields = payload?.error?.fields;
  }
}
async function api(path, options = {}) {
  const response = await fetch(path, {credentials: "same-origin", cache: "no-store", ...options, headers: {Accept: "application/json", ...(options.body ? {"Content-Type": "application/json"} : {}), ...options.headers}});
  let payload;
  try { payload = await response.json(); }
  catch { throw new ApiError(response.status, {error: {message: "The local API returned an unreadable response."}}); }
  if (!response.ok) throw new ApiError(response.status, payload);
  setConnection(true);
  return payload;
}
function errorMessage(error) {
  if (error instanceof ApiError) return error.message;
  setConnection(false);
  return "We couldn’t reach the local API. Check that the demo is still running, then try again.";
}
function announce(message) {
  clearTimeout(toastTimer);
  $("toast").textContent = message;
  $("toast").hidden = false;
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 5500);
}
function openDialog(id, trigger = document.activeElement) {
  const dialog = $(id);
  dialogTriggers.set(id, trigger);
  if (!dialog.open) dialog.showModal();
}
function dialogBusy(id) { return (id === "create-dialog" && state.createPending) || (id === "detail-dialog" && state.transitionPending); }
function closeDialog(id) {
  if (dialogBusy(id)) { announce("Wait for this change to finish before closing."); return; }
  $(id).close();
}
document.querySelectorAll("[data-close]").forEach((control) => control.addEventListener("click", () => closeDialog(control.dataset.close)));
document.querySelectorAll("dialog").forEach((dialog) => {
  dialog.addEventListener("close", () => {
    if (dialog.id === "detail-dialog") { state.detailRequest?.abort(); state.detailSequence += 1; }
    if (dialog.id === "create-dialog" && state.editTask) {
      const task = state.editTask; const trigger = state.editTrigger;
      state.editTask = null; state.editTrigger = null; state.editConflict = false;
      showDetails(task.id, trigger);
      return;
    }
    if (document.querySelector("dialog[open]")) return;
    const trigger = dialogTriggers.get(dialog.id);
    if (trigger?.isConnected) trigger.focus();
    else if (dialog.id === "detail-dialog") {
      const taskControl = document.querySelector(`[data-task-id="${state.detail?.id}"]`);
      if (taskControl) taskControl.focus();
      else $("new-task").focus();
    }
  });
  dialog.addEventListener("cancel", (event) => {
    if (dialogBusy(dialog.id)) { event.preventDefault(); announce("Wait for this change to finish before closing."); }
  });
  dialog.addEventListener("click", (event) => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) closeDialog(dialog.id);
  });
});
$("open-about").addEventListener("click", () => openDialog("about-dialog"));

function option(value, text) { const result = node("option", "", text); result.value = value; return result; }
function populateMeta(meta) {
  state.meta = meta;
  for (const [id, values, humanize] of [["status-filter", meta.statuses, true], ["priority-filter", meta.priorities, true], ["assignee-filter", meta.assignees, false], ["task-project", meta.projects, false], ["task-assignee", meta.assignees, false], ["task-priority", meta.priorities, true]]) {
    const select = $(id);
    while (select.options.length > (id.endsWith("filter") ? 1 : 0)) select.remove(select.options.length - 1);
    values.forEach((value) => select.append(option(value, humanize ? labels[value] || value : value)));
  }
  $("project-nav").replaceChildren();
  const mobileAll = button("All tasks", "project-link mobile-all active", () => selectProject(""));
  mobileAll.setAttribute("aria-pressed", "true");
  $("project-nav").append(mobileAll);
  meta.projects.forEach((project) => {
    const control = button("", "project-link", () => selectProject(project));
    control.dataset.project = project;
    control.setAttribute("aria-pressed", "false");
    control.append(node("span", "project-symbol", project.slice(0, 1)), node("span", "", project));
    control.firstElementChild.setAttribute("aria-hidden", "true");
    $("project-nav").append(control);
  });
  $("assignee-filter").value = state.assignee;
  syncAssigneeSelection();
  $("new-task").disabled = false;
  refreshSavedViews();
}
function selectProject(project) {
  state.project = project;
  $("all-projects").classList.toggle("selected", !project);
  $("all-projects").setAttribute("aria-pressed", String(!project));
  document.querySelectorAll(".project-link").forEach((control) => {
    const active = (control.dataset.project || "") === project;
    control.classList.toggle("active", active);
    control.setAttribute("aria-pressed", String(active));
  });
  loadTasks();
  loadWorkload();
}
$("all-projects").addEventListener("click", () => { state.archive = "active"; $("archive-filter").value = "active"; selectProject(""); });
function filtered() { return Boolean(state.search || state.status || state.priority || state.project || state.assignee || state.archive !== "active" || state.due !== "all" || state.sort !== "updated"); }
function clearFilters() {
  clearTimeout(searchTimer);
  state.search = ""; state.status = ""; state.priority = ""; state.assignee = ""; state.archive = "active"; state.due = "all"; state.sort = "updated";
  $("search").value = ""; $("status-filter").value = ""; $("priority-filter").value = ""; $("assignee-filter").value = ""; $("archive-filter").value = "active"; $("due-filter").value = "all"; $("sort-filter").value = "updated";
  syncAssigneeSelection();
  selectProject("");
}
$("clear-filters").addEventListener("click", clearFilters);
$("search").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.search = $("search").value.trim(); loadTasks(); }, 250);
});
for (const [id, key] of [["status-filter", "status"], ["priority-filter", "priority"], ["archive-filter", "archive"]]) {
  $(id).addEventListener("change", () => { state[key] = $(id).value; loadTasks(); });
}
function syncAssigneeSelection() {
  $("workload-rows").querySelectorAll("button[data-assignee]").forEach((control) => {
    const selected = control.dataset.assignee === state.assignee;
    control.setAttribute("aria-pressed", String(selected));
    control.classList.toggle("selected", selected);
    control.querySelector(".workload-selected").textContent = selected ? "Selected" : "View tasks";
    control.disabled = !state.meta;
  });
}
function selectAssignee(assignee) {
  state.assignee = assignee;
  $("assignee-filter").value = assignee;
  syncAssigneeSelection();
  loadTasks();
}
$("assignee-filter").addEventListener("change", () => selectAssignee($("assignee-filter").value));
$("due-filter").addEventListener("change", () => {
  state.due = $("due-filter").value;
  state.sort = state.due === "all" ? "updated" : "due_date";
  $("sort-filter").value = state.sort;
  loadTasks();
});
$("sort-filter").addEventListener("change", () => { state.sort = $("sort-filter").value; loadTasks(); });
$("show-archive").addEventListener("click", () => {
  clearTimeout(searchTimer);
  state.archive = "archived"; state.search = ""; state.status = ""; state.priority = "";
  $("archive-filter").value = "archived"; $("search").value = ""; $("status-filter").value = ""; $("priority-filter").value = "";
  selectProject("");
  $("archive-filter").focus();
});
function loadingState(title = "Loading your workspace", description = "Getting the latest tasks.") {
  const content = node("div", "state-message");
  const spinner = node("span", "loading-dot"); spinner.setAttribute("aria-hidden", "true");
  content.append(spinner, node("h3", "", title), node("p", "", description));
  return content;
}
function failureState(error, retry) {
  const content = node("div", "state-message");
  const symbol = node("span", "state-symbol", "↻"); symbol.setAttribute("aria-hidden", "true");
  content.append(symbol, node("h3", "", "Let’s try that again"), node("p", "", errorMessage(error)), button("Retry connection", "button secondary", retry));
  return content;
}
async function loadTasks() {
  state.taskRequest?.abort();
  const controller = new AbortController(); state.taskRequest = controller;
  const sequence = ++state.taskSequence;
  const scope = {active: "Active tasks", archived: "Archived tasks", all: "All tasks"}[state.archive];
  const count = $("task-count");
  $("tasks-heading").replaceChildren(document.createTextNode(`${state.project ? `${state.project} · ` : ""}${scope} `), count);
  $("tasks-subtitle").textContent = state.archive === "archived" ? "Open a task to review its history or restore it." : state.archive === "all" ? "Archived tasks keep their status and can be restored." : "Filter and open tasks to review their next step.";
  $("show-archive").classList.toggle("active", state.archive === "archived");
  $("show-archive").setAttribute("aria-pressed", String(state.archive === "archived"));
  state.tasksReady = false;
  state.planningDate = null;
  $("planning-hint").textContent = "Loading the UTC planning day… Next 7 days starts tomorrow. Due date views include all selected statuses.";
  $("results-region").setAttribute("aria-busy", "true");
  $("results-region").replaceChildren(loadingState("Loading tasks", "Getting a fresh view of the work."));
  $("results-summary").textContent = "Loading tasks…";
  $("clear-filters").hidden = !filtered();
  const query = new URLSearchParams();
  query.set("archive", state.archive);
  query.set("due", state.due);
  query.set("sort", state.sort);
  for (const [key, value] of [["query", state.search], ["status", state.status], ["priority", state.priority], ["assignee", state.assignee], ["project", state.project]]) if (value) query.set(key, value);
  try {
    const data = await api(`/api/tasks?${query}`, {signal: controller.signal});
    if (sequence !== state.taskSequence) return;
    state.tasks = data.items; state.total = data.total; state.planningDate = data.planning_date; state.tasksReady = true;
    $("planning-hint").textContent = `UTC planning day: ${state.planningDate}. Next 7 days starts tomorrow and ends 7 days from this date. Due date views include all selected statuses.`;
    renderTasks();
  } catch (error) {
    if (error.name === "AbortError" || sequence !== state.taskSequence) return;
    $("results-region").replaceChildren(failureState(error, () => state.meta ? loadTasks() : initialize()));
    $("task-count").textContent = "—";
    $("results-summary").textContent = "Tasks couldn’t be loaded. No local fallback data is shown.";
    $("planning-hint").textContent = "The UTC planning day is unavailable until tasks load. Next 7 days starts tomorrow. Due date views include all selected statuses.";
  } finally {
    if (sequence === state.taskSequence) $("results-region").setAttribute("aria-busy", "false");
  }
}
async function loadWorkload() {
  state.workloadRequest?.abort();
  const controller = new AbortController(); state.workloadRequest = controller;
  const sequence = ++state.workloadSequence;
  const project = state.project;
  $("workload-scope").textContent = project || "All projects";
  $("workload-rows").setAttribute("aria-busy", "true");
  const loading = node("p", "workload-message", "Loading workload…"); loading.setAttribute("role", "status");
  $("workload-rows").replaceChildren(loading);
  $("workload-hint").textContent = "Loading the workload UTC planning day…";
  const query = new URLSearchParams();
  if (project) query.set("project", project);
  try {
    const data = await api(`/api/workload${query.size ? `?${query}` : ""}`, {signal: controller.signal});
    if (sequence !== state.workloadSequence || project !== state.project) return;
    const cards = data.items.map((item, index) => {
      const control = button("", "workload-card", () => selectAssignee(item.assignee));
      control.dataset.assignee = item.assignee;
      control.setAttribute("aria-label", `Filter tasks assigned to ${item.assignee}`);
      const heading = node("span", "workload-card-heading");
      heading.append(node("strong", "workload-name", item.assignee), node("span", "workload-selected"));
      const counts = node("span", "workload-stats"); counts.id = `workload-stats-${index}`;
      control.setAttribute("aria-describedby", counts.id);
      for (const [key, label] of [["open", "Open"], ["blocked", "Blocked"], ["overdue", "Overdue"]]) {
        const count = node("span", `workload-stat workload-${key}`);
        const value = node("strong", "", item[key]); value.dataset.count = key;
        count.append(value, document.createTextNode(" "), node("span", "", label)); counts.append(count, document.createTextNode(" "));
      }
      control.append(heading, counts);
      return control;
    });
    $("workload-rows").replaceChildren(...cards);
    $("workload-scope").textContent = data.project || "All projects";
    $("workload-hint").textContent = `Workload UTC planning day: ${data.planning_date}. Overdue means due before this day. Counts follow project selection only; Done and archived tasks are excluded.`;
    syncAssigneeSelection();
  } catch (error) {
    if (error.name === "AbortError" || sequence !== state.workloadSequence) return;
    const failure = node("div", "workload-message workload-failure");
    const message = node("p", "", `Workload couldn’t be loaded. ${errorMessage(error)}`); message.setAttribute("role", "status");
    const retry = button("Retry workload", "button secondary", loadWorkload); retry.id = "retry-workload";
    failure.append(message, retry); $("workload-rows").replaceChildren(failure);
    $("workload-hint").textContent = "Workload counts and their UTC planning day are unavailable until this request succeeds.";
  } finally {
    if (sequence === state.workloadSequence) $("workload-rows").setAttribute("aria-busy", "false");
  }
}
function statusBadge(status) { return node("span", `status-badge status-${status}`, labels[status] || status); }
function archivedBadge() { return node("span", "archived-badge", "Archived"); }
function priorityTag(priority) {
  const result = node("span", `priority-tag priority-${priority}`);
  const icon = node("span", "priority-icon", {high: "↑", medium: "＝", low: "↓"}[priority] || "·");
  icon.setAttribute("aria-hidden", "true");
  result.append(icon, document.createTextNode(labels[priority] || priority));
  return result;
}
function dateText(value, long = false) {
  if (!value) return "No due date";
  const date = new Date(`${value}T12:00:00`);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  return date.toLocaleDateString(undefined, {month: "short", day: "numeric", ...(long ? {year: "numeric"} : {})});
}
function timestamp(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Time unavailable";
  return date.toLocaleString(undefined, {month: "short", day: "numeric", hour: "numeric", minute: "2-digit"});
}
function renderTasks() {
  $("task-count").textContent = String(state.total);
  $("clear-filters").hidden = !filtered();
  $("results-summary").textContent = `${state.tasks.length} of ${state.total} ${state.archive === "all" ? "active and archived" : state.archive} ${state.total === 1 ? "task" : "tasks"}${filtered() ? " matching your view" : " in the workspace"}`;
  if (!state.tasks.length) {
    const empty = node("div", "state-message");
    const symbol = node("span", "state-symbol", "◇"); symbol.setAttribute("aria-hidden", "true");
    const emptyHint = state.due !== "all" ? "Try another due date view or clear the filters to see the wider picture." : "Try another search or clear the filters to see the wider picture.";
    empty.append(symbol, node("h3", "", filtered() ? "No tasks match this view" : "A little room for what’s next"), node("p", "", filtered() ? emptyHint : "Create the first task and give your project a place to start."), button(filtered() ? "Clear filters" : "Create a task", "button secondary", filtered() ? clearFilters : showCreate));
    $("results-region").replaceChildren(empty);
    return;
  }
  $("results-region").replaceChildren(state.view === "board" ? renderBoard() : renderTable());
}
function renderTable() {
  const table = node("table", "tasks-table");
  const caption = node("caption", "visually-hidden", "Tasks in the current view. Open a task title for details and status actions.");
  const head = node("thead"); const headings = node("tr");
  for (const [text, className] of [["TASK", "task-column"], ["STATUS", "status-column"], ["PRIORITY", "priority-column"], ["DUE", "due-column"]]) {
    const cell = node("th", className, text); cell.scope = "col"; headings.append(cell);
  }
  head.append(headings);
  const body = node("tbody");
  state.tasks.forEach((task) => {
    const row = node("tr"); const titleCell = node("td");
    const title = button(task.title, "task-title-button", () => showDetails(task.id, title));
    title.dataset.taskId = task.id;
    title.setAttribute("aria-label", `Open ${task.reference}: ${task.title}`);
    const secondary = node("div", "task-secondary");
    const separator = node("span", "project-mini-dot"); separator.setAttribute("aria-hidden", "true");
    secondary.append(node("span", "reference", task.reference), separator, node("span", "", task.project));
    secondary.append(node("span", "task-due-summary", task.due_date ? `Due ${dateText(task.due_date)}` : "No due date"));
    if (task.archived_at) secondary.append(archivedBadge());
    titleCell.append(title, secondary);
    const status = node("td"); status.append(statusBadge(task.status));
    const priority = node("td"); priority.append(priorityTag(task.priority));
    const due = node("td"); const dueLabel = node("span", "due-date", task.due_date ? dateText(task.due_date) : "—"); dueLabel.title = dateText(task.due_date, true); due.append(dueLabel);
    row.append(titleCell, status, priority, due); body.append(row);
  });
  table.append(caption, head, body);
  return table;
}
function renderBoard() {
  const board = node("div", "board");
  for (const status of state.meta.statuses) {
    const column = node("section", "board-column");
    column.setAttribute("aria-label", `${labels[status]} tasks`);
    const tasks = state.tasks.filter((task) => task.status === status);
    const heading = node("div", "board-heading"); heading.append(statusBadge(status), node("span", "board-count", tasks.length)); column.append(heading);
    tasks.forEach((task) => {
      const card = button("", "board-card", () => showDetails(task.id, card));
      card.dataset.taskId = task.id;
      card.setAttribute("aria-label", `Open ${task.reference}: ${task.title}`);
      card.append(node("span", "board-reference", task.reference), node("span", "board-title", task.title));
      if (task.archived_at) card.append(archivedBadge());
      const meta = node("span", "board-meta"); meta.append(priorityTag(task.priority), node("span", "board-assignee", task.project));
      card.append(meta, node("span", "board-due", task.due_date ? `Due ${dateText(task.due_date)}` : "No due date")); column.append(card);
    });
    if (!tasks.length) column.append(node("p", "board-empty", "No tasks here"));
    board.append(column);
  }
  return board;
}
function selectView(view) {
  state.view = view;
  for (const kind of ["list", "board"]) { $(`${kind}-view`).classList.toggle("active", view === kind); $(`${kind}-view`).setAttribute("aria-pressed", String(view === kind)); }
  document.body.classList.toggle("board-active", view === "board");
  if (state.meta && state.tasksReady && $("results-region").getAttribute("aria-busy") !== "true") renderTasks();
}
$("list-view").addEventListener("click", () => selectView("list"));
$("board-view").addEventListener("click", () => selectView("board"));
// Saved preferences are independent of API data and never contain task records.
const savedStore = new SavedViewsStore(() => window.localStorage);
const savedState = {raw: null, views: [], ready: false, undo: null, pendingDelete: null};
function savedControls() {
  const selected = savedState.views.some((entry) => entry.id === $("saved-view-select").value);
  $("save-current-view").disabled = !savedState.ready || !state.meta || savedState.views.length >= MAX_VIEWS;
  $("load-saved-view").disabled = !savedState.ready || !selected || !state.meta;
  for (const id of ["rename-saved-view", "delete-saved-view"]) $(id).disabled = !savedState.ready || !selected;
  $("saved-view-select").disabled = !savedState.ready;
  $("undo-delete-view").hidden = !savedState.undo || !savedState.ready;
}
function refreshSavedViews(message = "") {
  const selection = $("saved-view-select").value;
  const result = savedStore.read();
  savedState.raw = result.raw; savedState.views = result.views; savedState.ready = result.status === "ready";
  $("saved-view-select").replaceChildren(option("", "Choose a saved view"), ...result.views.map((entry) => option(entry.id, entry.name)));
  if (result.views.some((entry) => entry.id === selection)) $("saved-view-select").value = selection;
  savedState.pendingDelete = null; $("saved-delete-confirm").hidden = true;
  $("saved-view-count").textContent = savedState.ready ? String(result.views.length) : "Unavailable";
  $("retry-saved-views").hidden = savedState.ready;
  const fallback = result.status === "invalid" ? "Stored saved views are invalid or from an unsupported version. Existing storage was left unchanged. Check browser storage, then Retry saved views." : result.status === "unavailable" ? "Browser storage is unavailable. Your task controls still work. Check browser settings, then Retry saved views." : result.views.length >= MAX_VIEWS ? "This browser has 20 saved views. Remove one before adding another." : result.views.length ? "Choose a saved view and select Load view. Reload starts with the normal task defaults." : "No saved views yet. Name the current settings and select Save current view.";
  $("saved-view-status").textContent = message || fallback;
  savedControls();
}
function savedFailure(error) {
  refreshSavedViews(error instanceof SavedViewError ? error.message : "Saved views could not be updated. Check browser storage, then retry.");
}
function currentViewSettings() {
  return viewSettings({project: state.project, assignee: state.assignee, status: state.status, priority: state.priority, archive: state.archive, due: state.due, sort: state.sort, view: state.view, search: $("search").value.trim()});
}
$("saved-view-select").addEventListener("change", () => { savedState.pendingDelete = null; $("saved-delete-confirm").hidden = true; savedControls(); });
$("retry-saved-views").addEventListener("click", () => refreshSavedViews());
$("save-current-view").addEventListener("click", () => {
  try {
    const result = savedStore.add($("saved-view-name").value, currentViewSettings(), savedState.raw);
    savedState.undo = null; refreshSavedViews("View saved in this browser.");
    $("saved-view-select").value = result.views.at(-1).id; $("saved-view-name").value = ""; savedControls();
  } catch (error) { savedFailure(error); }
});
$("load-saved-view").addEventListener("click", () => {
  try {
    const result = savedStore.current();
    const entry = result.views.find((item) => item.id === $("saved-view-select").value);
    if (!entry) throw new SavedViewError("missing", "That saved view no longer exists. Choose another view.");
    const settings = viewSettings(entry.settings);
    clearTimeout(searchTimer); Object.assign(state, settings);
    for (const [id, key] of [["search", "search"], ["status-filter", "status"], ["priority-filter", "priority"], ["assignee-filter", "assignee"], ["archive-filter", "archive"], ["due-filter", "due"], ["sort-filter", "sort"]]) $(id).value = settings[key];
    syncAssigneeSelection(); selectView(settings.view); selectProject(settings.project);
    refreshSavedViews("View settings loaded. Task results still require the local API.");
  } catch (error) { savedFailure(error); }
});
$("rename-saved-view").addEventListener("click", () => {
  try {
    const id = $("saved-view-select").value;
    savedStore.rename(id, $("saved-view-name").value, savedState.raw); savedState.undo = null;
    refreshSavedViews("View renamed in this browser."); $("saved-view-name").value = "";
  } catch (error) { savedFailure(error); }
});
$("delete-saved-view").addEventListener("click", () => {
  const entry = savedState.views.find((item) => item.id === $("saved-view-select").value);
  if (!entry) return;
  savedState.pendingDelete = {entry, raw: savedState.raw};
  $("saved-delete-question").textContent = `Delete the saved view “${entry.name}”? Task records are unchanged. You can undo this deletion until the next saved-view change or page reload.`;
  $("saved-delete-confirm").hidden = false; $("confirm-delete-view").focus();
});
$("cancel-delete-view").addEventListener("click", () => { savedState.pendingDelete = null; $("saved-delete-confirm").hidden = true; $("delete-saved-view").focus(); });
$("confirm-delete-view").addEventListener("click", () => {
  const pending = savedState.pendingDelete;
  if (!pending) return;
  try {
    savedStore.remove(pending.entry.id, pending.raw); savedState.undo = pending.entry;
    refreshSavedViews("View deleted. Undo delete is available until the next saved-view change or reload."); $("undo-delete-view").focus();
  } catch (error) { savedFailure(error); }
});
$("undo-delete-view").addEventListener("click", () => {
  try {
    if (!savedState.undo) return;
    const entry = savedState.undo; savedStore.restore(entry, savedState.raw); savedState.undo = null;
    refreshSavedViews("Deleted view restored."); $("saved-view-select").value = entry.id; savedControls();
  } catch (error) { savedFailure(error); }
});
window.addEventListener("storage", (event) => {
  if (event.key === STORAGE_KEY || event.key === null) {
    savedState.undo = null; refreshSavedViews("Saved views changed in another tab. Review the latest selection before making changes.");
  }
});
refreshSavedViews();

async function loadOverview() {
  try {
    const data = await api("/api/overview");
    $("metric-open").textContent = data.open;
    $("metric-progress").textContent = data.in_progress;
    $("metric-blocked").textContent = data.blocked;
    $("metric-completion").textContent = `${Math.round(data.completion_rate)}%`;
    $("completion-bar").style.width = `${Math.max(0, Math.min(100, data.completion_rate))}%`;
    $("completion-caption").textContent = `${data.done} of ${data.total} active tasks completed`;
    $("nav-total").textContent = data.total;
    $("nav-total").title = `${data.total} active tasks`;
    $("nav-archived").textContent = data.archived;
    $("overview-error").hidden = true;
    $("project-pulse").replaceChildren();
    data.projects.forEach((project) => {
      const item = node("div", "pulse-item");
      const heading = node("div", "pulse-heading");
      const control = button("", "", () => selectProject(project.name));
      const dot = node("span", "pulse-dot"); dot.setAttribute("aria-hidden", "true");
      control.append(dot, document.createTextNode(project.name));
      heading.append(control, node("span", "pulse-percent", `${Math.round(project.completion_rate)}%`));
      const track = node("div", "progress-track"); track.setAttribute("aria-hidden", "true");
      const fill = node("div", "progress-fill"); fill.style.width = `${Math.max(0, Math.min(100, project.completion_rate))}%`; track.append(fill);
      const caption = node("div", "pulse-caption"); caption.append(node("span", "", `${project.done} of ${project.total} complete`));
      item.append(heading, track, caption); $("project-pulse").append(item);
    });
  } catch (error) {
    $("overview-error").replaceChildren(document.createTextNode(`Overview couldn’t be refreshed. ${errorMessage(error)} `), button("Retry overview", "text-button", loadOverview));
    $("overview-error").hidden = false;
    $("project-pulse").replaceChildren(node("p", "muted", "Project progress is unavailable."));
  }
}
const fieldLabels = {title: "Title", description: "Description", project: "Project", assignee: "Assignee", priority: "Priority", due_date: "Due date", archived_at: "Archived at"};
function eventText(event) {
  if (event.kind === "created") return `Created in ${labels[event.to_status] || event.to_status}`;
  if (event.kind === "edited") return "Updated task details";
  if (event.kind === "archived") return "Archived task";
  if (event.kind === "restored") return "Restored task";
  return `Moved to ${labels[event.to_status] || event.to_status}`;
}
async function loadActivity() {
  try {
    const data = await api("/api/activity?limit=5");
    $("activity").replaceChildren();
    if (!data.items.length) $("activity").append(node("p", "muted", "Your next step will start the story."));
    data.items.forEach((event) => {
      const item = node("div", "activity-item");
      const control = button("", "activity-link", () => showDetails(event.task_id, control));
      control.append(node("strong", "", event.task_reference), document.createTextNode(` ${eventText(event).toLowerCase()}`));
      control.setAttribute("aria-label", `${event.task_reference}: ${event.task_title}. ${eventText(event)}. Open task.`);
      const time = node("time", "activity-time", timestamp(event.occurred_at)); time.dateTime = event.occurred_at;
      item.append(control, time); $("activity").append(item);
    });
  } catch (error) {
    $("activity").replaceChildren(node("p", "muted", errorMessage(error)), button("Retry activity", "text-button", loadActivity));
  }
}
async function refreshWorkspace({workload = true} = {}) { await Promise.all([loadTasks(), loadOverview(), loadActivity(), ...(workload ? [loadWorkload()] : [])]); }

function clearFormErrors() {
  $("create-error").hidden = true; $("create-error").replaceChildren();
  $("create-form").querySelectorAll(".field-error").forEach((field) => { field.textContent = ""; });
  $("create-form").querySelectorAll("[aria-invalid]").forEach((field) => { field.removeAttribute("aria-invalid"); field.removeAttribute("aria-describedby"); });
}
function showFieldError(name, message) {
  const error = $(`error-${name}`);
  const field = $("create-form").elements.namedItem(name);
  if (!error || !field) return;
  error.textContent = message;
  field.setAttribute("aria-invalid", "true"); field.setAttribute("aria-describedby", error.id);
}
function showCreate() {
  if (!state.meta || state.createPending) return;
  state.editTask = null; state.editTrigger = null; state.editConflict = false;
  configureTaskForm(false);
  $("create-form").reset(); clearFormErrors();
  $("task-project").value = state.project || state.meta.projects[0];
  $("task-assignee").value = "Unassigned";
  $("task-priority").value = "medium";
  openDialog("create-dialog");
  $("task-title").focus();
}
function configureTaskForm(editing) {
  $("create-heading").textContent = editing ? "Edit task" : "New task";
  $("create-dialog").querySelector(".eyebrow").textContent = editing ? "REFINE THE NEXT STEP" : "MAKE ROOM FOR WHAT’S NEXT";
  $("create-dialog").querySelector(".dialog-intro").textContent = editing ? `${state.editTask.reference} · Record version ${state.editTask.version}. Changes are saved to task history.` : "Add a clear next step to this fictional workspace.";
  $("create-dialog").querySelector(".icon-button").setAttribute("aria-label", editing ? "Close task editor" : "Close new task");
  $("create-form").querySelector(".form-note").textContent = editing ? "Your task stays in its current status. Clear the due date to remove it. Cancel returns to task details without saving." : "New tasks start in Backlog. You can move them forward from task details.";
  $("create-submit").textContent = editing ? "Save changes" : "Create task ↗";
  $("create-submit").disabled = false;
}
function fillEditForm(task) {
  $("create-form").reset(); clearFormErrors();
  for (const name of ["title", "description", "project", "assignee", "priority", "due_date"]) $("create-form").elements.namedItem(name).value = task[name] ?? "";
  configureTaskForm(true);
}
function showEdit(task) {
  if (task.archived_at || state.transitionPending || state.createPending) return;
  state.editTask = task; state.editConflict = false;
  state.editTrigger = dialogTriggers.get("detail-dialog") || document.activeElement;
  fillEditForm(task);
  // Replace task details with the editor; never stack modal dialogs.
  closeDialog("detail-dialog");
  openDialog("create-dialog", state.editTrigger);
  $("task-title").focus();
}
function showFormFeedback(message, allowDiscardReload = false) {
  const feedback = $("create-error");
  feedback.replaceChildren(document.createTextNode(message));
  if (allowDiscardReload) feedback.append(button("Discard draft and reload latest", "button secondary", reloadEdit));
  feedback.hidden = false;
  feedback.tabIndex = -1;
}
async function reloadEdit() {
  if (!state.editTask || state.createPending) return;
  state.createPending = true; $("create-submit").disabled = true;
  const id = state.editTask.id;
  $("create-error").querySelectorAll("button").forEach((control) => { control.disabled = true; });
  try {
    const task = await api(`/api/tasks/${id}`);
    state.editTask = task; state.editConflict = false;
    if (task.archived_at) {
      $("create-dialog").close();
      announce(`${task.reference} is archived. Restore it before editing.`);
    } else {
      fillEditForm(task); $("task-title").focus();
      announce("Draft discarded. The editor now shows the latest saved task.");
    }
  } catch (error) {
    showFormFeedback(`${errorMessage(error)} Your draft is still here.`, true);
    $("create-error").focus();
  } finally {
    state.createPending = false; $("create-submit").disabled = state.editConflict;
  }
}
$("new-task").addEventListener("click", showCreate);
$("create-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (state.createPending) return;
  if (state.editConflict) { $("create-error").focus(); return; }
  clearFormErrors();
  const form = new FormData($("create-form"));
  const payload = {title: String(form.get("title")).trim(), description: String(form.get("description")), project: form.get("project"), assignee: form.get("assignee"), priority: form.get("priority"), due_date: form.get("due_date") || null};
  if (payload.title.length < 3 || payload.title.length > 100) showFieldError("title", "Use a title between 3 and 100 characters.");
  if (payload.description.length > 2000) showFieldError("description", "Keep the description to 2,000 characters or fewer.");
  if ($("task-due").validity.badInput || (payload.due_date && (!/^\d{4}-\d{2}-\d{2}$/.test(payload.due_date) || Number(payload.due_date.slice(0, 4)) < 2000 || Number(payload.due_date.slice(0, 4)) > 2100))) showFieldError("due_date", "Choose a valid date between 2000 and 2100.");
  const invalid = $("create-form").querySelector("[aria-invalid]");
  if (invalid) { invalid.focus(); return; }
  const editing = state.editTask;
  state.createPending = true; $("create-submit").disabled = true; $("create-submit").textContent = editing ? "Saving…" : "Creating…";
  try {
    const task = await api(editing ? `/api/tasks/${editing.id}` : "/api/tasks", {method: editing ? "PUT" : "POST", body: JSON.stringify(editing ? {...payload, version: editing.version} : payload)});
    $("create-dialog").close();
    announce(editing ? `${task.reference} updated. Changes are recorded in its history.` : `${task.reference} created in Backlog.${filtered() ? " Current filters may hide it." : ""}`);
    await refreshWorkspace();
  } catch (error) {
    if (editing && error.status === 409) {
      const noChanges = error.code === "no_changes";
      state.editConflict = !noChanges;
      showFormFeedback(noChanges ? "No fields changed. Your draft is still here. Edit a field or cancel to return to the task." : "This task changed or is no longer editable. Your draft is still here. Copy any text you need before choosing to discard it and reload the latest saved task.", !noChanges);
    } else showFormFeedback(`${errorMessage(error)}${editing ? " Your draft is still here." : ""}`);
    const fields = Array.isArray(error.fields) ? error.fields : Object.keys(error.fields || {});
    fields.forEach((field) => showFieldError(field, ({title: "Use a title between 3 and 100 characters.", description: "Keep the description to 2,000 characters or fewer.", due_date: "Choose a valid calendar date."})[field] || "Check this value and try again."));
    const first = $("create-form").querySelector("[aria-invalid]");
    if (first) first.focus();
    else $("create-error").focus();
  } finally {
    state.createPending = false; $("create-submit").disabled = state.editConflict;
    $("create-submit").textContent = state.editTask ? "Save changes" : "Create task ↗";
  }
});
async function showDetails(id, trigger = document.activeElement) {
  const restoreDialogFocus = $("detail-dialog").open;
  state.detailRequest?.abort();
  const controller = new AbortController(); state.detailRequest = controller;
  const sequence = ++state.detailSequence;
  state.detail = null;
  $("detail-reference").textContent = "TASK DETAILS";
  $("detail-content").replaceChildren(node("h2", "visually-hidden", "Task details"), loadingState("Loading task", "Getting the latest details and activity."));
  $("detail-content").firstElementChild.id = "detail-heading";
  if (!$("detail-dialog").open) openDialog("detail-dialog", trigger);
  try {
    const task = await api(`/api/tasks/${id}`, {signal: controller.signal});
    if (sequence !== state.detailSequence) return;
    state.detail = task;
    renderDetails(task);
    if (restoreDialogFocus && $("detail-dialog").open) {
      // A successful transition or reload replaces its initiating button.
      // Keep keyboard focus within the refreshed dialog instead of the page.
      const focusTarget = $("detail-content").querySelector("button:not(:disabled)") || $("detail-heading");
      focusTarget.focus();
    }
  } catch (error) {
    if (error.name === "AbortError" || sequence !== state.detailSequence) return;
    const heading = node("h2", "", "Task details unavailable"); heading.id = "detail-heading"; heading.tabIndex = -1;
    $("detail-content").replaceChildren(heading, failureState(error, () => showDetails(id, trigger)));
    if (restoreDialogFocus && $("detail-dialog").open) $("detail-content").querySelector("button").focus();
  }
}
function renderDetails(task) {
  $("detail-reference").textContent = `${task.reference} / ${task.project}`;
  const title = node("h2", "", task.title); title.id = "detail-heading"; title.tabIndex = -1;
  const topline = node("div", "detail-topline"); topline.append(statusBadge(task.status), priorityTag(task.priority));
  if (task.archived_at) topline.append(archivedBadge());
  const facts = node("div", "detail-facts");
  for (const [label, value] of [["Project", task.project], ["Assignee", task.assignee], ["Due date", dateText(task.due_date, true)], ["Created", timestamp(task.created_at)]]) {
    const fact = node("div"); fact.append(node("span", "fact-label", label), node("span", "fact-value", value)); facts.append(fact);
  }
  const descriptionLabel = node("h3", "detail-section-title", "The next step");
  const description = node("p", "detail-description", task.description || "No additional description. The task title is the starting point.");
  const actionsLabel = node("h3", "detail-section-title", task.archived_at ? "Archived task" : "Move the work forward");
  const feedback = node("div", "error-banner"); feedback.id = "transition-error"; feedback.hidden = true; feedback.setAttribute("role", "alert");
  const actions = node("div", "detail-actions"); actions.id = "transition-actions";
  task.allowed_transitions.forEach((status, index) => {
    let label = nextAction[status] || labels[status];
    if (status === "in_progress" && task.status !== "backlog") label = task.status === "blocked" ? "Resume work" : "Return to work";
    const control = button(label, `button ${index === 0 ? "primary" : "secondary"}`, () => transitionTask(task, status));
    actions.append(control);
  });
  if (!task.allowed_transitions.length) actions.append(node("p", "muted", task.archived_at ? `Archived ${timestamp(task.archived_at)}. Restore this task before editing or changing its status.` : "No status changes are available."));
  const controls = node("div", "detail-actions task-controls");
  const confirm = node("section", "archive-confirm"); confirm.id = "archive-confirm"; confirm.hidden = true;
  if (task.archived_at) {
    controls.append(button("Restore task", "button primary", () => mutateTask(task, "restore")));
  } else {
    controls.append(button("Edit task", "button secondary", () => showEdit(task)));
    const archive = button("Archive task…", "button secondary", () => {
      confirm.hidden = false; archive.setAttribute("aria-expanded", "true");
      confirm.querySelector("button").focus();
    });
    archive.setAttribute("aria-expanded", "false"); archive.setAttribute("aria-controls", "archive-confirm");
    controls.append(archive);
    const confirmHeading = node("h3", "", `Archive ${task.reference}?`);
    const confirmText = node("p", "", "This task will leave active views and progress totals. Its current status and history are kept. You can find it with the Archived tasks filter and restore it later.");
    const confirmActions = node("div", "detail-actions");
    confirmActions.append(button("Keep active", "button secondary", () => { confirm.hidden = true; archive.setAttribute("aria-expanded", "false"); archive.focus(); }), button("Confirm archive", "button primary", () => mutateTask(task, "archive")));
    confirm.append(confirmHeading, confirmText, confirmActions);
  }
  const historyHeading = node("h3", "detail-section-title", "Task activity");
  const history = node("ol", "detail-history");
  (task.history || []).forEach((event) => {
    const item = node("li"); const time = node("time", "", timestamp(event.occurred_at)); time.dateTime = event.occurred_at;
    item.append(node("span", "", `${eventText(event)} · ${event.actor}`), time);
    if (event.kind === "edited" && event.changes && typeof event.changes === "object") {
      const changes = node("dl", "history-changes");
      Object.entries(event.changes).forEach(([field, change]) => {
        if (!change || typeof change !== "object") return;
        const values = node("dd");
        const before = node("div", "history-value"); before.append(node("strong", "", "Before"), node("span", "", historyValue(field, change.before)));
        const after = node("div", "history-value"); after.append(node("strong", "", "After"), node("span", "", historyValue(field, change.after)));
        values.append(before, after); changes.append(node("dt", "", fieldLabels[field] || field), values);
      });
      item.append(changes);
    }
    history.append(item);
  });
  if (!task.history?.length) history.append(node("li", "", "No activity recorded."));
  $("detail-content").replaceChildren(title, topline, facts, descriptionLabel, description, actionsLabel, feedback, actions, controls, confirm, historyHeading, history, node("p", "detail-version", `Record version ${task.version} · Updated ${timestamp(task.updated_at)}`));
}
function historyValue(field, value) {
  if (value === null || value === undefined || value === "") return "Not set";
  if (field === "due_date") return dateText(value, true);
  if (field === "priority") return labels[value] || String(value);
  return String(value);
}
async function transitionTask(task, status) { await mutateTask(task, "status", status); }
async function mutateTask(task, action, status) {
  if (state.transitionPending) return;
  state.transitionPending = true;
  const actions = $("detail-content");
  actions.querySelectorAll("button").forEach((control) => { control.disabled = true; });
  $("transition-error").hidden = true;
  const sequence = state.detailSequence;
  try {
    await api(`/api/tasks/${task.id}${action === "status" ? "" : `/${action}`}`, {method: action === "status" ? "PATCH" : "POST", body: JSON.stringify(action === "status" ? {status, version: task.version} : {version: task.version})});
    announce(action === "archive" ? `${task.reference} archived. It is kept in Archived tasks and can be restored.` : action === "restore" ? `${task.reference} restored with its previous status.${state.archive === "archived" ? " The archive view no longer includes it." : ""}` : `${task.reference} moved to ${labels[status]}.`);
    if ($("detail-dialog").open && sequence === state.detailSequence) await showDetails(task.id);
    await refreshWorkspace();
  } catch (error) {
    if ($("detail-dialog").open && sequence === state.detailSequence) {
      const feedback = $("transition-error");
      feedback.replaceChildren(document.createTextNode(error.status === 409 ? "This task changed or that action is no longer available. No change was saved. Reload its latest details before trying again." : errorMessage(error)), button("Reload task", "button secondary", () => showDetails(task.id)));
      feedback.hidden = false;
      feedback.tabIndex = -1; feedback.focus();
      // A conflict requires a fresh record version; the stale controls stay disabled.
      if (error.status !== 409) actions.querySelectorAll("button").forEach((control) => { control.disabled = false; });
    }
  } finally {
    state.transitionPending = false;
  }
}

async function initialize() {
  const workload = loadWorkload();
  $("results-region").setAttribute("aria-busy", "true");
  $("results-region").replaceChildren(loadingState());
  try {
    const [meta, health] = await Promise.all([api("/api/meta"), api("/api/health")]);
    if (health.status !== "ok" || health.mode !== "fictional") throw new ApiError(503, {error: {message: "This workspace requires its local fictional-data API."}});
    populateMeta(meta);
    await Promise.all([refreshWorkspace({workload: false}), workload]);
  } catch (error) {
    $("results-region").replaceChildren(failureState(error, initialize));
    $("results-region").setAttribute("aria-busy", "false");
    $("results-summary").textContent = "Workspace unavailable. Retry to reconnect.";
    $("project-pulse").replaceChildren(node("p", "muted", "Project progress is unavailable."));
    $("activity").replaceChildren(node("p", "muted", "Activity is unavailable."));
    $("new-task").disabled = true;
  }
}
initialize();
