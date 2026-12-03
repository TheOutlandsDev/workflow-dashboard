"""Local-only API and same-origin static UI for a fictional workflow demo."""
from contextlib import asynccontextmanager
from pathlib import Path
import json
import re
import sqlite3

from fastapi import FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .models import ASSIGNEES, PRIORITIES, PROJECTS, STATUSES, TRANSITIONS, ArchiveFilter, Assignee, ChangeStatus, CreateTask, DueFilter, EditTask, Priority, Project, Status, TaskSort, TaskVersion
from .store import Store, StoreError

BODY_LIMIT = 16 * 1024
ROOT = Path(__file__).resolve().parents[1]


def error(code, message, status, fields=None):
    payload = {"code": code, "message": message}
    if fields:
        payload["fields"] = fields
    return JSONResponse({"error": payload}, status_code=status)


class LocalBoundary:
    """Enforce byte limits before parsing, even for chunked request bodies."""
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        headers = {key.decode("latin1").lower(): value.decode("latin1") for key, value in scope["headers"]}

        async def protected_send(message):
            if message["type"] == "http.response.start":
                extra = [(b"x-content-type-options", b"nosniff"), (b"x-frame-options", b"DENY"), (b"referrer-policy", b"no-referrer"), (b"content-security-policy", b"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")]
                if scope["path"].startswith("/api/"):
                    extra.append((b"cache-control", b"no-store"))
                message["headers"] = list(message.get("headers", [])) + extra
            await send(message)

        if re.fullmatch(r"(?:localhost|127\.0\.0\.1)(?::[0-9]{1,5})?", headers.get("host", ""), re.IGNORECASE) is None:
            return await error("invalid_host", "Use a local loopback address.", 400)(scope, receive, protected_send)
        if scope["method"] in ("POST", "PUT", "PATCH", "DELETE"):
            origin = headers.get("origin")
            expected = scope["scheme"] + "://" + headers.get("host", "")
            if origin is not None and origin != expected:
                return await error("origin_rejected", "Use this demo from its own local page.", 403)(scope, receive, protected_send)
            if headers.get("content-type", "").split(";", 1)[0].strip().lower() != "application/json":
                return await error("invalid_content_type", "Send an application/json request.", 415)(scope, receive, protected_send)
            try:
                length = int(headers.get("content-length", "0"))
                if length < 0:
                    raise ValueError
            except ValueError:
                return await error("invalid_request", "Request length is invalid.", 422)(scope, receive, protected_send)
            if length > BODY_LIMIT:
                return await error("body_too_large", "Request exceeds the 16 KiB limit.", 413)(scope, receive, protected_send)
            body = bytearray()
            while True:
                part = await receive()
                if part["type"] == "http.disconnect":
                    return
                body.extend(part.get("body", b""))
                if len(body) > BODY_LIMIT:
                    return await error("body_too_large", "Request exceeds the 16 KiB limit.", 413)(scope, receive, protected_send)
                if not part.get("more_body", False):
                    break
            try:
                json.loads(bytes(body).decode("utf-8", errors="strict"))
            except (UnicodeDecodeError, json.JSONDecodeError, RecursionError):
                return await error("invalid_data", "Request must contain valid UTF-8 JSON.", 422)(scope, receive, protected_send)
            delivered = False

            async def replay():
                nonlocal delivered
                if not delivered:
                    delivered = True
                    return {"type": "http.request", "body": bytes(body), "more_body": False}
                return await receive()

            return await self.app(scope, replay, protected_send)
        await self.app(scope, receive, protected_send)


def create_app(db_path=None, *, planning_clock=None):
    store = Store(db_path if db_path is not None else ROOT / ".local" / "workflow.db", planning_clock=planning_clock)

    @asynccontextmanager
    async def lifespan(application):
        store.initialize()
        yield

    application = FastAPI(title="OUTLANDS Workflow", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    application.state.store = store
    application.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1", "[::1]"])
    application.add_middleware(LocalBoundary)

    @application.exception_handler(RequestValidationError)
    async def validation_error(request, exc):
        # Skip the transport location (body/query/path) before allowlisting field
        # names, so a query parameter named "query" is still reported correctly.
        known = {"title", "description", "project", "assignee", "priority", "due_date", "status", "version", "query", "limit", "task_id", "archive", "due", "sort"}
        fields = sorted({str(item) for problem in exc.errors() for item in problem.get("loc", ())[1:] if item in known})
        return error("invalid_data", "Check the request fields and try again.", 422, fields)

    @application.exception_handler(StoreError)
    async def store_error(request, exc):
        return error(exc.code, exc.message, exc.status)

    @application.exception_handler(sqlite3.Error)
    async def database_error(request, exc):
        return error("storage_unavailable", "Local storage is unavailable.", 503)

    @application.exception_handler(HTTPException)
    async def http_error(request, exc):
        return error("not_found" if exc.status_code == 404 else "invalid_request", "Resource was not found." if exc.status_code == 404 else "Request could not be handled.", exc.status_code)

    @application.exception_handler(Exception)
    async def unexpected_error(request, exc):
        return error("internal_error", "The local demo could not complete this request.", 500)

    @application.get("/api/health")
    def health():
        store.health()
        return {"status": "ok", "mode": "fictional", "storage": "sqlite"}

    @application.get("/api/meta")
    def meta():
        return {"projects": PROJECTS, "assignees": ASSIGNEES, "priorities": PRIORITIES, "statuses": STATUSES, "transitions": TRANSITIONS}

    @application.get("/api/tasks")
    def tasks(query: str = Query(default="", max_length=100), status: Status | None = None, priority: Priority | None = None, project: Project | None = None, archive: ArchiveFilter = "active", due: DueFilter = "all", sort: TaskSort = "updated", assignee: Assignee | None = None):
        return store.list_tasks(query, status=status, priority=priority, project=project, archive=archive, due=due, sort=sort, assignee=assignee)

    @application.get("/api/tasks/{task_id}")
    def detail(task_id: int):
        return store.detail(task_id)

    @application.post("/api/tasks", status_code=201)
    def create(payload: CreateTask):
        return store.create(payload.model_dump())

    @application.patch("/api/tasks/{task_id}")
    def change_status(task_id: int, payload: ChangeStatus):
        return store.change_status(task_id, payload.status, payload.version)

    @application.put("/api/tasks/{task_id}")
    def edit(task_id: int, payload: EditTask):
        return store.edit(task_id, payload.model_dump(exclude={"version"}), payload.version)

    @application.post("/api/tasks/{task_id}/archive")
    def archive(task_id: int, payload: TaskVersion):
        return store.archive(task_id, payload.version)

    @application.post("/api/tasks/{task_id}/restore")
    def restore(task_id: int, payload: TaskVersion):
        return store.restore(task_id, payload.version)

    @application.get("/api/overview")
    def overview():
        return store.overview()

    @application.get("/api/workload")
    def workload(project: Project | None = None):
        return store.workload(project=project)

    @application.get("/api/activity")
    def activity(limit: int = Query(default=8, ge=1, le=30)):
        return store.activity(limit)

    application.mount("/static", StaticFiles(directory=ROOT / "app" / "static"), name="static")

    @application.get("/", include_in_schema=False)
    def index():
        return FileResponse(ROOT / "app" / "static" / "index.html")

    return application


app = create_app()
