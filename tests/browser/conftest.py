"""Opt-in Chromium tests against an owned loopback server and temporary DB.

Collection imports only the standard library and pytest. Playwright, Uvicorn and
the application are loaded by selected fixtures, never to probe a running demo.
"""
from contextlib import closing
from dataclasses import dataclass
import importlib
import json
from pathlib import Path
import socket
from threading import Event, Thread
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, build_opener

import pytest


@dataclass(frozen=True)
class LocalServer:
    origin: str
    database: Path


@pytest.fixture
def planning_day(request):
    """An optional test-only UTC day; ordinary browser cases use the real clock."""
    return getattr(request, "param", None)


@pytest.fixture
def local_server(tmp_path, planning_day):
    """Start and stop only the server/socket created for this individual test."""
    import uvicorn
    from app.main import create_app

    database = tmp_path / "browser-only" / "workflow.sqlite3"
    options = {} if planning_day is None else {"planning_clock": lambda: planning_day}
    application = create_app(database, **options)
    startup_finished = Event()
    failures = []

    class SignalledServer(uvicorn.Server):
        async def startup(self, sockets=None):
            try:
                await super().startup(sockets=sockets)
            finally:
                startup_finished.set()

    config = uvicorn.Config(
        application,
        host="127.0.0.1",
        port=0,
        loop="asyncio",
        http="h11",
        lifespan="on",
        proxy_headers=False,
        log_config=None,
        access_log=False,
        log_level="error",
        timeout_graceful_shutdown=3,
    )
    server = SignalledServer(config)
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    thread = None
    try:
        listener.bind(("127.0.0.1", 0))
        listener.listen(128)
        origin = f"http://127.0.0.1:{listener.getsockname()[1]}"

        def serve():
            try:
                server.run(sockets=[listener])
            except BaseException as error:
                failures.append(error)
            finally:
                # Unblock setup even if configuration fails before startup.
                startup_finished.set()

        thread = Thread(target=serve, name="workflow-browser-test", daemon=True)
        thread.start()
        assert startup_finished.wait(timeout=10), "Owned test server startup timed out"
        assert not failures, f"Owned test server failed: {failures!r}"
        assert server.started and thread.is_alive(), "Owned test server did not start"
        # Ignore environment proxy settings even for this loopback-only probe.
        opener = build_opener(ProxyHandler({}))
        with closing(opener.open(origin + "/api/health", timeout=2)) as response:
            assert response.status == 200
            assert json.load(response) == {
                "status": "ok", "mode": "fictional", "storage": "sqlite"
            }
        assert database.is_file()
        yield LocalServer(origin=origin, database=database)
    finally:
        server.should_exit = True
        if thread is not None:
            thread.join(timeout=5)
            if thread.is_alive():
                server.force_exit = True
                thread.join(timeout=2)
        listener.close()
        assert thread is None or not thread.is_alive(), "Owned test server did not stop"
        assert not failures, f"Owned test server failed: {failures!r}"


@pytest.fixture(scope="session")
def playwright_sync():
    """A required browser run fails clearly instead of silently skipping."""
    try:
        sync_api = importlib.import_module("playwright.sync_api")
    except ModuleNotFoundError:
        pytest.fail(
            "Browser tests require the separate browser dependencies. Install "
            "requirements-browser.lock and run python -m playwright install chromium.",
            pytrace=False,
        )
    with sync_api.sync_playwright() as driver:
        yield sync_api, driver


@pytest.fixture(scope="session")
def chromium(playwright_sync):
    sync_api, driver = playwright_sync
    try:
        browser = driver.chromium.launch(headless=True, chromium_sandbox=True)
    except sync_api.Error as error:
        pytest.fail(
            "Headless Chromium could not launch. Run python -m playwright install "
            f"--with-deps chromium in the browser test environment. {error}",
            pytrace=False,
        )
    try:
        yield browser
    finally:
        browser.close()


@pytest.fixture
def expect(playwright_sync):
    return playwright_sync[0].expect


@pytest.fixture
def browser_context(chromium, local_server):
    context = chromium.new_context(
        base_url=local_server.origin,
        service_workers="block",
        locale="en-US",
        timezone_id="UTC",
        viewport={"width": 1440, "height": 1000},
    )
    denied = []

    def local_only(route):
        parsed = urlsplit(route.request.url)
        if f"{parsed.scheme}://{parsed.netloc}" == local_server.origin:
            route.continue_()
        else:
            denied.append(route.request.url)
            route.abort("blockedbyclient")

    context.route("**/*", local_only)
    context.set_default_timeout(5000)
    context.set_default_navigation_timeout(10000)
    try:
        yield context
    finally:
        context.close()
        assert not denied, "The UI attempted a request outside its owned loopback origin"


@pytest.fixture
def browser_page(browser_context):
    return browser_context.new_page()
