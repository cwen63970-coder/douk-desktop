import asyncio
from types import SimpleNamespace

import pytest

from src.application.main_terminal import TikTok
from src.custom import TEXT_REPLACEMENT
from src.desktop import engine as engine_mod
from src.desktop.engine import DesktopTikTok, Engine
from src.desktop.progress_bus import EventBus, UiLogger


class _FakeTK:
    def __init__(self):
        self.calls = []
        self.current_items = []
        self.items_callback = None
        self.extractor = SimpleNamespace(original_quality=False)
        self.downloader = SimpleNamespace(
            music=False,
            dynamic_cover=False,
            static_cover=False,
            event_hook=None,
            cancel_event=None,
        )
        self.raise_on = None

    def _record(self, name, *args, **kwargs):
        self.calls.append((name, args, kwargs))
        if self.raise_on == name:
            raise RuntimeError(f"boom: {name}")

    async def run_single_detail(self, *args, **kwargs):
        self._record("run_single_detail", *args, **kwargs)

    async def deal_account_detail(self, *args, **kwargs):
        self._record("deal_account_detail", *args, **kwargs)

    async def deal_mix_detail(self, *args, **kwargs):
        self._record("deal_mix_detail", *args, **kwargs)

    async def _deal_collects_data(self, *args, **kwargs):
        self._record("_deal_collects_data", *args, **kwargs)

    async def _deal_collection_data(self, *args, **kwargs):
        self._record("_deal_collection_data", *args, **kwargs)

    async def run_collect_music(self, *args, **kwargs):
        self._record("run_collect_music", *args, **kwargs)


class _Hooks:
    def __init__(self):
        self.cancel_event = asyncio.Event()
        self.on_items = lambda items: None
        self.on_file_event = lambda event: None


class _FakeParam:
    def __init__(self, fail_close=False, fail_update=None):
        self.close_calls = 0
        self.update_calls = 0
        self.fail_close = fail_close
        self.fail_update = fail_update

    async def close_client(self):
        self.close_calls += 1
        if self.fail_close:
            raise RuntimeError("close failed")

    async def update_params(self):
        self.update_calls += 1
        if self.fail_update is not None:
            raise self.fail_update


class _FakeDB:
    def __init__(self):
        self.entered = 0
        self.closed = 0

    async def __aenter__(self):
        self.entered += 1
        return self

    async def close(self):
        self.closed += 1


def _engine(tk=None, bus=None):
    engine = Engine.__new__(Engine)
    engine.bridge = SimpleNamespace(volume=None)
    engine.bus = bus or EventBus()
    engine.console = None
    engine.db = None
    engine.parameter = None
    engine.tk = tk
    engine._db_entered = False
    engine._params_ready = True
    return engine


def _install_reload_fakes(monkeypatch, fail_at=None):
    created = {"parameters": [], "tks": [], "recorders": [], "settings": [], "cookies": []}

    class FakeSettings:
        def __init__(self, volume, console):
            self.volume = volume
            self.console = console
            created["settings"].append(self)

        def read(self):
            return {"cookie": "", "root": ""}

    class FakeCookie:
        def __init__(self, settings, console):
            self.settings = settings
            self.console = console
            created["cookies"].append(self)

    class FakeRecorder:
        def __init__(self, database, switch, console):
            self.database = database
            self.switch = switch
            self.console = console
            created["recorders"].append(self)

    class NewParameter:
        def __init__(self, *args, **kwargs):
            if fail_at == "parameter":
                raise TypeError("bad settings field")
            self.args = args
            self.kwargs = kwargs
            self.close_calls = 0
            self.headers_cookie_set = False
            self.cleaner_rule = None
            self.CLEANER = SimpleNamespace(set_rule=self._set_rule)
            created["parameters"].append(self)

        def _set_rule(self, rule, update=False):
            self.cleaner_rule = (rule, update)

        def set_headers_cookie(self):
            if fail_at == "headers":
                raise ValueError("headers failed")
            self.headers_cookie_set = True

        async def close_client(self):
            self.close_calls += 1

    def make_tk(parameter, database):
        if fail_at == "tk":
            raise RuntimeError("tk failed")
        tk = _FakeTK()
        tk.parameter = parameter
        tk.database = database
        created["tks"].append(tk)
        return tk

    monkeypatch.setattr(engine_mod, "Settings", FakeSettings)
    monkeypatch.setattr(engine_mod, "Cookie", FakeCookie)
    monkeypatch.setattr(engine_mod, "DownloadRecorder", FakeRecorder)
    monkeypatch.setattr(engine_mod, "Parameter", NewParameter)
    monkeypatch.setattr(engine_mod, "DesktopTikTok", make_tk)
    return created


def test_desktop_tiktok_captures_and_notifies(monkeypatch):
    async def fake_super(self, data, *args, **kwargs):
        return "ok"

    monkeypatch.setattr(TikTok, "download_detail_batch", fake_super)
    tk = DesktopTikTok.__new__(DesktopTikTok)
    tk.current_items = []
    seen = []
    tk.items_callback = seen.append
    result = asyncio.run(DesktopTikTok.download_detail_batch(tk, [{"id": "1"}]))
    assert result == "ok"
    assert tk.current_items == [{"id": "1"}]
    assert seen == [[{"id": "1"}]]


@pytest.mark.parametrize(
    ("job", "expected_call"),
    [
        (
            {"kind": "detail", "platform": "douyin", "ids": ["1", "2"], "options": {}},
            ("run_single_detail", (["1", "2"], False), {}),
        ),
        (
            {"kind": "detail", "platform": "tiktok", "ids": ["9"], "options": {}},
            ("run_single_detail", (["9"], True), {}),
        ),
        (
            {"kind": "account", "platform": "douyin", "sec_uid": "MS4wA", "options": {}},
            ("deal_account_detail", (0, "MS4wA"), {"tab": "post", "tiktok": False}),
        ),
        (
            {"kind": "account", "platform": "tiktok", "sec_uid": "MS4wB", "options": {"tab": "favorite"}},
            ("deal_account_detail", (0, "MS4wB"), {"tab": "favorite", "tiktok": True}),
        ),
        (
            {"kind": "mix", "platform": "douyin", "is_mix": True, "mix_ref": "7123", "mix_title": "合集", "options": {}},
            ("deal_mix_detail", (True, "7123"), {"tiktok": False, "mix_title": "合集"}),
        ),
        (
            {"kind": "mix", "platform": "tiktok", "is_mix": False, "mix_ref": "m9", "options": {}},
            ("deal_mix_detail", (False, "m9"), {"tiktok": True, "mix_title": ""}),
        ),
        (
            {"kind": "collects", "platform": "douyin", "collect_id": "c1", "collect_name": "收藏夹", "options": {}},
            ("_deal_collects_data", ("收藏夹", "c1"), {}),
        ),
        (
            {"kind": "collection", "platform": "douyin", "sec_uid": "MS4wC", "options": {}},
            ("_deal_collection_data", ("MS4wC",), {}),
        ),
        (
            {"kind": "collect_music", "platform": "douyin", "options": {}},
            ("run_collect_music", (), {}),
        ),
    ],
)
def test_execute_dispatches_all_kinds(job, expected_call):
    tk = _FakeTK()
    engine = _engine(tk)
    asyncio.run(engine.execute(job, _Hooks()))
    assert tk.calls == [expected_call]


def test_execute_unknown_kind_raises_and_clears_hooks():
    tk = _FakeTK()
    tk.extractor.original_quality = True
    tk.downloader.music = True
    tk.downloader.dynamic_cover = True
    tk.downloader.static_cover = True
    engine = _engine(tk)
    hooks = _Hooks()
    with pytest.raises(ValueError, match="unsupported job kind"):
        asyncio.run(
            engine.execute(
                {
                    "kind": "bogus",
                    "platform": "douyin",
                    "options": {"quality": "highest", "music": False, "dynamic_cover": False, "static_cover": False},
                },
                hooks,
            )
        )
    assert tk.extractor.original_quality is True
    assert tk.downloader.music is True
    assert tk.downloader.dynamic_cover is True
    assert tk.downloader.static_cover is True
    assert tk.items_callback is None
    assert tk.downloader.event_hook is None
    assert tk.downloader.cancel_event is None


def test_execute_returns_captured_items_and_resets_before_dispatch():
    tk = _FakeTK()
    tk.current_items = [{"stale": True}]
    engine = _engine(tk)
    seen = {}

    async def spy(*args, **kwargs):
        seen["items"] = list(tk.current_items)
        tk.current_items = [{"aweme_id": "1"}]

    tk.deal_account_detail = spy
    result = asyncio.run(engine.execute({"kind": "account", "platform": "douyin", "sec_uid": "s"}, _Hooks()))
    assert seen["items"] == []
    assert result == [{"aweme_id": "1"}]


@pytest.mark.parametrize(("quality", "expected"), [("original", True), ("highest", False)])
def test_execute_quality_override_applies_and_restores(quality, expected):
    tk = _FakeTK()
    tk.extractor.original_quality = not expected
    engine = _engine(tk)
    seen = {}

    async def spy(*args, **kwargs):
        seen["oq"] = tk.extractor.original_quality

    tk.deal_account_detail = spy
    asyncio.run(
        engine.execute(
            {"kind": "account", "platform": "douyin", "sec_uid": "s", "options": {"quality": quality}},
            _Hooks(),
        )
    )
    assert seen["oq"] is expected
    assert tk.extractor.original_quality is (not expected)


def test_execute_quality_default_leaves_setting_untouched():
    tk = _FakeTK()
    tk.extractor.original_quality = True
    engine = _engine(tk)
    seen = {}

    async def spy(*args, **kwargs):
        seen["oq"] = tk.extractor.original_quality

    tk.deal_account_detail = spy
    asyncio.run(
        engine.execute(
            {"kind": "account", "platform": "douyin", "sec_uid": "s", "options": {"quality": "default"}},
            _Hooks(),
        )
    )
    assert seen["oq"] is True
    assert tk.extractor.original_quality is True


def test_execute_applies_bool_overrides_and_hooks_then_restores():
    tk = _FakeTK()
    tk.downloader.music = False
    tk.downloader.dynamic_cover = False
    tk.downloader.static_cover = True
    engine = _engine(tk)
    hooks = _Hooks()
    seen = {}

    async def spy(*args, **kwargs):
        seen.update(
            music=tk.downloader.music,
            dynamic_cover=tk.downloader.dynamic_cover,
            static_cover=tk.downloader.static_cover,
            items_callback=tk.items_callback,
            event_hook=tk.downloader.event_hook,
            cancel_event=tk.downloader.cancel_event,
        )

    tk.deal_account_detail = spy
    asyncio.run(
        engine.execute(
            {
                "kind": "account",
                "platform": "douyin",
                "sec_uid": "s",
                "options": {"music": True, "dynamic_cover": True, "static_cover": False},
            },
            hooks,
        )
    )
    assert seen == {
        "music": True,
        "dynamic_cover": True,
        "static_cover": False,
        "items_callback": hooks.on_items,
        "event_hook": hooks.on_file_event,
        "cancel_event": hooks.cancel_event,
    }
    assert tk.downloader.music is False
    assert tk.downloader.dynamic_cover is False
    assert tk.downloader.static_cover is True
    assert tk.items_callback is None
    assert tk.downloader.event_hook is None
    assert tk.downloader.cancel_event is None


def test_execute_ignores_non_bool_overrides():
    tk = _FakeTK()
    engine = _engine(tk)
    seen = {}

    async def spy(*args, **kwargs):
        seen.update(
            music=tk.downloader.music,
            dynamic_cover=tk.downloader.dynamic_cover,
            static_cover=tk.downloader.static_cover,
        )

    tk.deal_account_detail = spy
    asyncio.run(
        engine.execute(
            {
                "kind": "account",
                "platform": "douyin",
                "sec_uid": "s",
                "options": {"music": "yes", "dynamic_cover": 1, "static_cover": None},
            },
            _Hooks(),
        )
    )
    assert seen == {"music": False, "dynamic_cover": False, "static_cover": False}


def test_execute_restores_after_task_error():
    tk = _FakeTK()
    tk.raise_on = "deal_account_detail"
    engine = _engine(tk)
    hooks = _Hooks()
    with pytest.raises(RuntimeError, match="boom"):
        asyncio.run(
            engine.execute(
                {
                    "kind": "account",
                    "platform": "douyin",
                    "sec_uid": "s",
                    "options": {"quality": "original", "music": True, "dynamic_cover": True, "static_cover": True},
                },
                hooks,
            )
        )
    assert tk.extractor.original_quality is False
    assert tk.downloader.music is False
    assert tk.downloader.dynamic_cover is False
    assert tk.downloader.static_cover is False
    assert tk.items_callback is None
    assert tk.downloader.event_hook is None
    assert tk.downloader.cancel_event is None


def test_ensure_params_calls_update_once():
    engine = _engine(_FakeTK())
    engine.parameter = _FakeParam()
    engine._params_ready = False
    asyncio.run(engine.ensure_params())
    asyncio.run(engine.ensure_params())
    assert engine.parameter.update_calls == 1
    assert engine._params_ready is True


def test_ensure_params_swallows_errors_and_publishes_warning(monkeypatch):
    monkeypatch.setattr(UiLogger, "bus", None)
    engine = _engine(_FakeTK())
    engine.parameter = _FakeParam(fail_update=RuntimeError("network down"))
    engine._params_ready = False
    queue = engine.bus.subscribe()
    asyncio.run(engine.ensure_params())
    asyncio.run(engine.ensure_params())
    assert engine.parameter.update_calls == 1
    assert engine._params_ready is True
    events = []
    while not queue.empty():
        events.append(queue.get_nowait())
    warnings = [
        event
        for event in events
        if event.get("level") == "warning" and "更新抖音参数失败" in str(event.get("message", ""))
    ]
    assert len(warnings) == 1
    assert warnings[0]["type"] == "log"
    assert "network down" in warnings[0]["message"]


def test_ensure_params_noop_without_parameter():
    engine = _engine(_FakeTK())
    engine.parameter = None
    engine._params_ready = False
    asyncio.run(engine.ensure_params())
    assert engine._params_ready is False


def test_execute_before_start_raises_runtime_error():
    engine = _engine(tk=None)
    engine.parameter = None
    engine._params_ready = False
    with pytest.raises(RuntimeError, match="engine not started"):
        asyncio.run(engine.execute({"kind": "detail", "platform": "douyin", "ids": ["1"]}, _Hooks()))


@pytest.mark.parametrize(("has_tk", "has_param"), [(False, False), (True, False), (False, True)])
def test_get_collects_list_before_start_raises_runtime_error(has_tk, has_param):
    engine = _engine(_FakeTK() if has_tk else None)
    engine.parameter = _FakeParam() if has_param else None
    with pytest.raises(RuntimeError, match="engine not started"):
        asyncio.run(engine.get_collects_list())


def test_get_collects_list_extracts_collects(monkeypatch):
    created = {}

    class FakeCollects:
        def __init__(self, parameter):
            created["parameter"] = parameter

        async def run(self):
            return [{"collects_name": "默认收藏夹", "collects_id_str": "c1"}]

    tk = _FakeTK()
    tk.extractor.extract_collects_info = lambda raw: [
        {"name": raw[0]["collects_name"], "id": raw[0]["collects_id_str"]}
    ]
    engine = _engine(tk)
    param = _FakeParam()
    engine.parameter = param
    engine._params_ready = False
    monkeypatch.setattr(engine_mod, "Collects", FakeCollects)
    assert asyncio.run(engine.get_collects_list()) == [{"name": "默认收藏夹", "id": "c1"}]
    assert created["parameter"] is param
    assert param.update_calls == 1
    assert engine._params_ready is True


@pytest.mark.parametrize("raw", [[], None])
def test_get_collects_list_raises_when_no_raw(monkeypatch, raw):
    class FakeCollects:
        def __init__(self, parameter):
            pass

        async def run(self):
            return raw

    engine = _engine(_FakeTK())
    engine.parameter = _FakeParam()
    monkeypatch.setattr(engine_mod, "Collects", FakeCollects)
    with pytest.raises(RuntimeError, match="获取收藏夹列表失败"):
        asyncio.run(engine.get_collects_list())


@pytest.mark.parametrize(
    ("fail_at", "expected_error"),
    [("parameter", TypeError), ("headers", ValueError), ("tk", RuntimeError)],
)
def test_reload_failure_keeps_previous_state(monkeypatch, fail_at, expected_error):
    created = _install_reload_fakes(monkeypatch, fail_at)
    old_param = _FakeParam()
    old_tk = _FakeTK()
    engine = _engine(old_tk)
    engine.parameter = old_param
    engine._params_ready = True

    with pytest.raises(expected_error):
        asyncio.run(engine.reload())

    assert engine.parameter is old_param
    assert engine.tk is old_tk
    assert old_param.close_calls == 0
    assert engine._params_ready is True
    if fail_at == "parameter":
        assert created["parameters"] == []
    else:
        # The freshly built Parameter must be cleaned up instead of leaking its client.
        assert len(created["parameters"]) == 1
        assert created["parameters"][0].close_calls == 1


def test_reload_builds_parameter_off_the_calling_thread(monkeypatch):
    import threading

    created = _install_reload_fakes(monkeypatch)
    base_settings = engine_mod.Settings
    seen = {}

    class ThreadRecordingSettings(base_settings):
        def __init__(self, volume, console):
            seen["ident"] = threading.get_ident()
            super().__init__(volume, console)

    monkeypatch.setattr(engine_mod, "Settings", ThreadRecordingSettings)
    engine = _engine(_FakeTK())
    caller_ident = threading.get_ident()

    asyncio.run(engine.reload())

    assert seen["ident"] != caller_ident
    assert engine.parameter is created["parameters"][0]


def test_reload_success_swaps_and_closes_previous(monkeypatch):
    created = _install_reload_fakes(monkeypatch)
    old_param = _FakeParam()
    old_tk = _FakeTK()
    engine = _engine(old_tk)
    engine.parameter = old_param
    engine._params_ready = True

    asyncio.run(engine.reload())

    new_param = created["parameters"][0]
    new_tk = created["tks"][0]
    recorder = created["recorders"][0]
    assert old_param.close_calls == 1
    assert new_param.close_calls == 0
    assert engine.parameter is new_param
    assert engine.tk is new_tk
    assert new_tk.parameter is new_param
    assert engine._params_ready is False
    assert new_param.headers_cookie_set is True
    assert new_param.cleaner_rule == (TEXT_REPLACEMENT, True)
    assert new_param.args[0] is created["settings"][0]
    assert new_param.args[1] is created["cookies"][0]
    assert new_param.kwargs["logger"] is UiLogger
    assert new_param.kwargs["console"] is engine.console
    assert new_param.kwargs["recorder"] is recorder
    assert new_param.kwargs["cookie"] == ""
    assert recorder.database is engine.db
    assert recorder.switch is True
    assert recorder.console is engine.console


def test_reload_swaps_even_if_closing_previous_client_fails(monkeypatch):
    created = _install_reload_fakes(monkeypatch)
    old_param = _FakeParam(fail_close=True)
    engine = _engine(_FakeTK())
    engine.parameter = old_param
    engine._params_ready = True

    asyncio.run(engine.reload())

    assert old_param.close_calls == 1
    assert engine.parameter is created["parameters"][0]
    assert engine.tk is created["tks"][0]
    assert engine._params_ready is False


def test_execute_waits_for_in_flight_reload_and_runs_on_new_tk(monkeypatch):
    import threading

    created = _install_reload_fakes(monkeypatch)
    old_tk = _FakeTK()
    engine = _engine(old_tk)
    engine._params_ready = True

    entered = threading.Event()
    release = threading.Event()
    build = engine._build_parameter

    def slow_build():
        entered.set()
        assert release.wait(5)
        return build()

    monkeypatch.setattr(engine, "_build_parameter", slow_build)
    job = {"kind": "account", "platform": "douyin", "sec_uid": "s", "options": {}}

    async def scenario():
        reload_task = asyncio.create_task(engine.reload())
        assert await asyncio.to_thread(entered.wait, 5)
        execute_task = asyncio.create_task(engine.execute(job, _Hooks()))
        await asyncio.sleep(0.05)
        # execute must not start on the old tk while the reload is still building.
        assert old_tk.calls == []
        release.set()
        await asyncio.wait_for(reload_task, 5)
        await asyncio.wait_for(execute_task, 5)
        assert old_tk.calls == []
        new_tk = created["tks"][0]
        assert engine.tk is new_tk
        assert [call[0] for call in new_tk.calls] == ["deal_account_detail"]

    asyncio.run(scenario())


def test_reload_waits_for_running_execute_before_swapping(monkeypatch):
    created = _install_reload_fakes(monkeypatch)
    old_tk = _FakeTK()
    old_param = _FakeParam()
    engine = _engine(old_tk)
    engine.parameter = old_param
    engine._params_ready = True

    async def scenario():
        started = asyncio.Event()
        gate = asyncio.Event()

        async def slow_account(*args, **kwargs):
            old_tk.calls.append(("deal_account_detail", args, kwargs))
            started.set()
            await gate.wait()

        old_tk.deal_account_detail = slow_account
        execute_task = asyncio.create_task(
            engine.execute({"kind": "account", "platform": "douyin", "sec_uid": "s", "options": {}}, _Hooks())
        )
        await asyncio.wait_for(started.wait(), 2)
        reload_task = asyncio.create_task(engine.reload())
        await asyncio.sleep(0.05)
        # reload must not build or swap while the job is still running.
        assert created["parameters"] == []
        assert engine.tk is old_tk
        assert old_param.close_calls == 0
        gate.set()
        await asyncio.wait_for(execute_task, 5)
        await asyncio.wait_for(reload_task, 5)
        assert old_param.close_calls == 1
        assert engine.tk is created["tks"][0]
        assert engine.parameter is created["parameters"][0]

    asyncio.run(scenario())


def test_stop_clears_tk_and_params_ready(monkeypatch):
    monkeypatch.setattr(UiLogger, "bus", None)
    tk = _FakeTK()
    engine = _engine(tk)
    old_param = _FakeParam()
    old_db = _FakeDB()
    engine.parameter = old_param
    engine.db = old_db
    engine._db_entered = True
    engine._params_ready = True

    asyncio.run(engine.stop())

    assert old_param.close_calls == 1
    assert old_db.closed == 1
    assert engine.parameter is None
    assert engine.tk is None
    assert engine.db is None
    assert engine._db_entered is False
    assert engine._params_ready is False
    with pytest.raises(RuntimeError, match="engine not started"):
        asyncio.run(engine.execute({"kind": "detail", "platform": "douyin", "ids": ["1"]}, _Hooks()))


def test_stop_is_noop_when_not_started():
    engine = _engine(tk=None)
    engine._params_ready = False
    asyncio.run(engine.stop())
    assert engine.parameter is None
    assert engine.tk is None
    assert engine.db is None
    assert engine._db_entered is False


def test_start_does_not_assign_db_when_enter_fails(monkeypatch):
    class BadDB:
        async def __aenter__(self):
            raise RuntimeError("db open failed")

    monkeypatch.setattr(engine_mod, "Database", BadDB)
    monkeypatch.setattr(UiLogger, "bus", None)
    engine = _engine(tk=None)
    with pytest.raises(RuntimeError, match="db open failed"):
        asyncio.run(engine.start())
    assert engine.db is None
    assert engine._db_entered is False


def test_start_enters_db_and_reloads(monkeypatch):
    db = _FakeDB()
    reloaded = []

    async def fake_reload(self):
        reloaded.append(self)

    monkeypatch.setattr(engine_mod, "Database", lambda: db)
    monkeypatch.setattr(Engine, "reload", fake_reload)
    monkeypatch.setattr(UiLogger, "bus", None)
    engine = _engine(tk=None)
    asyncio.run(engine.start())
    assert db.entered == 1
    assert engine.db is db
    assert engine._db_entered is True
    assert reloaded == [engine]
    assert UiLogger.bus is engine.bus


def test_run_collect_music_normalizes_items_before_notify(monkeypatch):
    raw = [{"id_str": "m1"}]
    normalized = [
        {"id": "m1", "title": "晴天", "author": "周杰伦"},
        {"id": "m2", "title": "稻香", "author": "周杰伦", "type": "音频", "nickname": "已设置", "desc": "已设置"},
    ]

    class FakeCollectsMusic:
        def __init__(self, parameter):
            self.parameter = parameter

        async def run(self):
            return raw

    class FakeExtractor:
        async def run(self, data, recorder, type_):
            assert data is raw
            assert recorder is None
            assert type_ == "music"
            return [dict(item) for item in normalized]

    downloaded = []

    class FakeDownloader:
        async def run(self, data, type_="detail", tiktok=False):
            downloaded.append((list(data), type_, tiktok))

    tk = DesktopTikTok.__new__(DesktopTikTok)
    tk.parameter = object()
    tk.extractor = FakeExtractor()
    tk.downloader = FakeDownloader()
    tk.current_items = []
    seen = []
    tk.items_callback = seen.append

    monkeypatch.setattr(engine_mod, "CollectsMusic", FakeCollectsMusic)
    asyncio.run(DesktopTikTok.run_collect_music(tk))

    expected = [
        {"id": "m1", "title": "晴天", "author": "周杰伦", "type": "音乐", "nickname": "周杰伦", "desc": "晴天"},
        {"id": "m2", "title": "稻香", "author": "周杰伦", "type": "音频", "nickname": "已设置", "desc": "已设置"},
    ]
    assert tk.current_items == expected
    assert seen == [expected]
    assert downloaded == [(expected, "music", False)]
