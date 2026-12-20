"""Isolated regression checks for recall cards and the single-source workflows."""
from __future__ import annotations

import importlib
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
import zipfile
from datetime import date
from pathlib import Path
from unittest.mock import patch

HERE = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(HERE), str(HERE.parent)]


class ReviewTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix="buketang_review_test_")
        cls.addClassCleanup(cls.temp.cleanup)
        root = Path(cls.temp.name).resolve()  # Windows may return an 8.3 temp path.
        env = patch.dict(os.environ, {
            "BUKETANG_DATA_DIR": str(root / "data"),
            "BUKETANG_PEER_CONFIG": str(root / "never-read-real-settings.json"),
        })
        env.start()
        cls.addClassCleanup(env.stop)
        cls.server = importlib.import_module("app")
        cls.config, cls.store = cls.server.config, cls.server.store
        if cls.config.DATA_DIR != root / "data":
            raise RuntimeError("Run this suite in its own process so fixture data stays isolated")
        cls.addClassCleanup(cls.store._pool.shutdown, wait=True)

    def setUp(self):
        shutil.rmtree(self.config.DATA_DIR, ignore_errors=True)
        self.config.ensure_dirs()
        self.store.reload()
        self.server.course_store.courses.reload()
        self.server.SUMMARY_JOBS.clear()
        self.client = self.server.app.test_client()
        self.client.environ_base["HTTP_X_CSRF_TOKEN"] = self.server.app.extensions["local_security_token"]
        net = patch("requests.sessions.Session.request", side_effect=AssertionError("Tests must not use the network"))
        net.start()
        self.addCleanup(net.stop)

    def lesson(self, course=None, points=None):
        obj = self.store.create("CRC")
        if course:
            self.store.set_course(obj["id"], course["id"])
        if points is not None:
            self.store.update(obj["id"], analysis={"topic": "CRC", "key_points": points})
        return obj

    @staticmethod
    def base(lesson):
        return "/api/lessons/" + lesson["id"]

    def deck(self, lesson=None, course=None):
        query = {}
        if lesson is not None:
            query["lesson"] = lesson["id"]
        if course is not None:
            query["course"] = course["id"]
        reply = self.client.get("/api/review", query_string=query)
        self.assertEqual(reply.status_code, 200, reply.json)
        return reply.json["cards"]

    def write(self, lesson, card, **changes):
        response = self.client.patch(self.base(lesson) + "/review/" + card["id"],
                                     json={"version": card["progress"]["version"], **changes})
        self.assertEqual(response.status_code, 200, response.json)
        return response.json["progress"]

    def make_manual(self, lesson):
        return self.client.post(self.base(lesson) + "/review",
                                json={"question": "  CRC 的余数为零就能保证不出错吗？ ",
                                      "answer": " 不能；有些错误会漏检。 "})

    @staticmethod
    def point(**extra):
        return {"title": "CRC 的局限", "detail": "可检错，但不能绝对排除误码。", **extra}

    def test_deck_deduplicates_and_exposes_counts(self):
        lesson = self.lesson(points=[self.point(), self.point(), {"title": "缺答案"}, None])
        cards = self.deck(lesson)
        self.assertEqual(len(cards), 1)
        self.assertEqual(cards[0]["answer"], self.point()["detail"])
        self.assertFalse(cards[0]["manual"])
        counts = self.client.get(self.base(lesson)).json["lesson"]["reviews"]
        self.assertEqual(counts, {"total": 1, "ready": 1, "again": 0, "known": 0, "starred": 0})

    def test_filter_does_not_disclose_or_update_other_lesson_progress(self):
        course_api = self.server.course_store.courses
        c1, c2 = course_api.create("网络"), course_api.create("操作系统")
        a, b = self.lesson(c1, [self.point()]), self.lesson(c2, [self.point()])
        card = self.deck(a)[0]
        self.assertEqual(card["id"], self.deck(b)[0]["id"], "identical content exercises lesson scoping")
        self.write(a, card, grade="known", starred=True, note="仅第一堂")
        self.assertEqual([c["lesson"] for c in self.deck(course=c1)], [a["id"]])
        other = self.deck(course=c2)[0]["progress"]
        self.assertEqual(other["grade"], "")
        self.assertFalse(other["starred"])
        self.assertEqual(other["note"], "")
        self.assertEqual(self.client.get("/api/review", query_string={"lesson": a["id"], "course": c1["id"]}).status_code, 400)
        for k in ("lesson", "course"):
            self.assertEqual(self.client.get("/api/review", query_string={k: "absent"}).status_code, 404)

    def test_overdue_spacing_retry_and_reload(self):
        lesson = self.lesson(points=[self.point()])
        first = self.deck(lesson)[0]
        with patch("core.review.date", wraps=date) as mocked:
            mocked.today.return_value = date(2026, 12, 17)
            first_progress = self.write(lesson, first, grade="known", starred=True, note="核对多项式")
            self.assertEqual(first_progress["due"], "2026-12-18")
            self.assertFalse(first_progress["ready"])
            early = self.write(lesson, self.deck(lesson)[0], grade="known")
            self.assertEqual((early["level"], early["due"]), (1, "2026-12-18"))
            mocked.today.return_value = date(2026, 12, 18)
            due = self.deck(lesson)[0]
            self.assertTrue(due["progress"]["ready"])
            later = self.write(lesson, due, grade="known")
            self.assertEqual((later["level"], later["due"]), (2, "2026-12-21"))
            missed = self.write(lesson, self.deck(lesson)[0], grade="again")
            self.assertEqual((missed["level"], missed["due"], missed["grade"]), (0, "2026-12-18", "again"))
            self.store.reload()
            restored = self.deck(lesson)[0]["progress"]
            self.assertTrue(restored["ready"])
            self.assertTrue(restored["starred"])
            self.assertEqual(restored["note"], "核对多项式")

    def test_conflict_rejects_stale_client_and_answer_changes_get_new_progress(self):
        lesson = self.lesson(points=[self.point()])
        before = self.deck(lesson)[0]
        self.write(lesson, before, grade="known", note="first")
        route = self.base(lesson) + "/review/" + before["id"]
        self.assertEqual(self.client.patch(route, json={"version": "", "note": "lost"}).status_code, 409)
        self.store.update(lesson["id"], analysis={"key_points": [self.point(pages=[17])]})
        reexport = self.deck(lesson)[0]
        self.assertEqual(reexport["id"], before["id"], "metadata-only edits keep the learning record")
        self.assertEqual(reexport["progress"]["note"], "first")
        self.store.update(lesson["id"], analysis={"key_points": [self.point(detail="替换为更正答案")]})
        corrected = self.deck(lesson)[0]
        self.assertNotEqual(corrected["id"], before["id"])
        self.assertEqual(corrected["progress"]["grade"], "")
        self.assertEqual(self.client.patch(route, json={"version": "", "note": "orphan"}).status_code, 409)

    def test_source_uses_file_relative_offset_and_stale_suppresses_links(self):
        lesson = self.lesson(points=[self.point(pages=[2, 99], timestamp="01:32"),
                                     self.point(title="不存在的秒数", timestamp="04:00:00")])
        audio = [{"id": "intro", "duration": 75, "filename": "一.wav"},
                 {"id": "examples", "duration": 40, "filename": "二.wav"}]
        row = {"audio_id": "examples", "start": 92.5, "end": 95, "local_start": 17.5,
               "local_end": 20, "estimated_time": True, "text": "样本"}
        self.store.update(lesson["id"], audios=audio, transcript=[row], materials=[
            {"filename": "第一份.pdf", "pages": [{"index": 4, "text": "第一份测试"}]},
            {"filename": "第二份.pdf", "pages": [{"index": 1, "text": "第二份测试"}]},
        ])
        exact, unknown = self.deck(lesson)
        self.assertEqual(exact["pages"], [{"page": 2, "name": "第二份.pdf", "local": 1}])
        clip = exact["clip"]
        self.assertEqual((clip["audio_id"], clip["offset"], clip["timestamp"]), ("examples", 17.5, "00:01:32"))
        self.assertTrue(clip["estimated"])
        self.assertIsNone(unknown["clip"])
        self.store.update(lesson["id"], transcript=[row, {**row, "start": 92.9, "local_start": 17.9}])
        self.assertIsNone(self.deck(lesson)[0]["clip"], "a non-unique whole-second match is not playable")
        self.store.update(lesson["id"], transcript=[row], stale=True)
        stale = self.deck(lesson)[0]
        self.assertTrue(stale["stale"])
        self.assertEqual(stale["pages"], [])
        self.assertIsNone(stale["clip"])

    def test_manual_validation_duplicate_and_deletion(self):
        lesson = self.lesson(points=[self.point()])
        route = self.base(lesson) + "/review"
        for body in ({}, {"question": "Q", "answer": " "}, {"question": "Q"*181, "answer": "A"}):
            with self.subTest(body=body):
                self.assertEqual(self.client.post(route, json=body).status_code, 400)
        result = self.make_manual(lesson)
        self.assertEqual(result.status_code, 200, result.json)
        self.assertEqual(self.make_manual(lesson).status_code, 409)
        auto, manual = self.deck(lesson)
        self.assertTrue(manual["manual"])
        self.assertEqual(manual["question"], "CRC 的余数为零就能保证不出错吗？")
        self.assertEqual(self.client.delete(route + "/" + auto["id"], json={"version": ""}).status_code, 400)
        progress = self.write(lesson, manual, note="delete with progress", grade="again")
        self.assertEqual(self.client.delete(route + "/" + manual["id"], json={"version": ""}).status_code, 409)
        result = self.client.delete(route + "/" + manual["id"], json={"version": progress["version"]})
        self.assertEqual(result.status_code, 200, result.json)
        db = self.config.LESSON_DIR / lesson["id"] / "review.json"
        self.assertNotIn(manual["id"], db.read_text(encoding="utf-8"))
        self.assertEqual(self.client.delete(self.base(lesson)).status_code, 200)
        self.assertFalse(db.exists())
        self.assertEqual(self.deck(), [])

    def test_edit_manual_keeps_notes_but_resets_old_grade(self):
        lesson = self.lesson(points=[self.point()])
        self.make_manual(lesson)
        auto, manual = self.deck(lesson)
        info = self.write(lesson, manual, grade="known", starred=True, note="需要回顾定义")
        route = self.base(lesson) + "/review/"
        payload = {"question": "收到余数非零说明什么？", "answer": "检测到差错。", "version": ""}
        self.assertEqual(self.client.patch(route + auto["id"], json=payload).status_code, 400)
        self.assertEqual(self.client.patch(route + manual["id"], json=payload).status_code, 409)
        update = self.client.patch(route + manual["id"], json={**payload, "version": info["version"]})
        self.assertEqual(update.status_code, 200)
        self.store.reload()
        changed = self.deck(lesson)[1]
        self.assertEqual(changed["answer"], payload["answer"])
        self.assertEqual(changed["progress"]["note"], "需要回顾定义")
        self.assertTrue(changed["progress"]["starred"])
        self.assertTrue(changed["progress"]["ready"])
        self.assertEqual(changed["progress"]["grade"], "")

    def test_interrupted_parse_allows_explicit_retry_and_backup(self):
        lesson = self.lesson()
        self.store.update(lesson["id"], materials=[{"id": "f1", "status": "pending",
                          "filename": "test.txt", "path": "test.txt", "pages": []}])
        self.store.reload()
        get = lambda: self.store.get(lesson["id"])["materials"][0]
        self.assertEqual(get()["status"], "failed")
        retry = self.base(lesson) + "/materials/f1/retry"
        parsed = {"pdf_path": "", "page_count": 1, "chars": 7, "pages": [{"index": 1, "text": "重试读取的内容"}],
                  "can_shot": False, "blank_pages": [], "warnings": []}
        with patch("core.ingest.ingest", return_value=parsed):
            self.assertEqual(self.client.post(retry).status_code, 200)
            self.store._pool.submit(lambda: None).result(timeout=5)
        self.assertEqual(get()["status"], "parsed")
        self.assertEqual(self.client.post(retry).status_code, 409)
        with self.client.get("/api/backup") as backup:
            self.assertEqual(backup.status_code, 200)

    def test_non_object_card_mutation_json_is_a_client_error(self):
        lesson = self.lesson(points=[self.point()])
        route = self.base(lesson) + "/review"
        card_route = route + "/" + self.deck(lesson)[0]["id"]
        for item in (["bad"], "bad", 42):
            with self.subTest(item=item):
                self.assertEqual(self.client.post(route, json=item).status_code, 400)
                self.assertEqual(self.client.patch(card_route, json=item).status_code, 400)

    def test_backup_restores_sidecar_and_rejects_bad_sidecar_before_replacing_data(self):
        course = self.server.course_store.courses.create("网络")
        lesson = self.lesson(course, points=[self.point()])
        papers_url = "/api/courses/" + course["id"] + "/papers"
        self.assertEqual(self.client.post(papers_url, data={"file": (io.BytesIO(b"1. Explain CRC."), "exam.txt")}).status_code, 201)
        visuals_url = self.base(lesson) + "/learning"
        visual_version = self.client.get(visuals_url).json["visual_version"]
        visuals = [{"kind": "flow", "title": "CRC", "steps": ["发送端", "接收端"]}]
        self.assertEqual(self.client.put(visuals_url + "/visuals", json={"version": visual_version, "items": visuals}).status_code, 200)
        self.assertEqual(self.make_manual(lesson).status_code, 200)
        manual = self.deck(lesson)[1]
        progress = self.write(lesson, manual, note="backup fixture", grade="again")
        location = "lessons/" + lesson["id"]
        with self.client.get("/api/backup") as reply:
            self.assertEqual(reply.status_code, 200)
            archive = reply.data
        malformed = io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(archive)) as original, zipfile.ZipFile(malformed, "w") as forged:
            self.assertIn(location + "/review.json", original.namelist())
            self.assertNotIn("review", json.loads(original.read(location + "/lesson.json")))
            for item in original.namelist():
                forged.writestr(item, '{"review":[]}' if item.endswith("/review.json") else original.read(item))
        failed = self.client.post("/api/restore", data={"file": (malformed, "invalid.zip")})
        self.assertEqual(failed.status_code, 400, failed.json)
        self.assertEqual(self.deck(lesson)[1]["progress"]["version"], progress["version"])
        self.assertEqual(self.client.delete(self.base(lesson)).status_code, 200)
        restored = self.client.post("/api/restore", data={"file": (io.BytesIO(archive), "fixture.zip")})
        self.assertEqual(restored.status_code, 200, restored.json)
        card = self.deck(lesson)[1]
        self.assertTrue(card["manual"])
        self.assertEqual(card["progress"]["note"], "backup fixture")
        self.assertEqual(self.client.get(visuals_url).json["visuals"], visuals)
        report = self.client.get("/api/courses/" + course["id"] + "/learning").json["report"]
        self.assertEqual(report["matched_question_count"], 1)

    def test_corrupted_sidecar_visible_and_not_overwritten(self):
        lesson = self.lesson(points=[self.point()])
        f = self.config.LESSON_DIR / lesson["id"] / "review.json"
        for invalid in (b"not json", b'{"manual_cards":[]}', b'\xffbad'):
            with self.subTest(invalid=invalid):
                f.write_bytes(invalid)
                self.store.reload()
                lesson_info = self.client.get(self.base(lesson)).json["lesson"]
                self.assertTrue(lesson_info["review_error"])
                self.assertEqual(self.make_manual(lesson).status_code, 507)
                card = self.deck(lesson)[0]
                result = self.client.patch(self.base(lesson) + "/review/" + card["id"],
                                           json={"version": "", "grade": "again"})
                self.assertEqual(result.status_code, 507)
                self.assertEqual(f.read_bytes(), invalid)

    def test_failed_write_does_not_publish_progress_in_memory(self):
        lesson = self.lesson(points=[self.point()])
        card = self.deck(lesson)[0]
        with patch("core.store.write_json", side_effect=OSError("fixture disk failure")):
            response = self.client.patch(self.base(lesson) + "/review/" + card["id"],
                                         json={"version": "", "grade": "known"})
        self.assertEqual(response.status_code, 507)
        self.assertEqual(self.deck(lesson)[0]["progress"], card["progress"])
        self.assertFalse((self.config.LESSON_DIR / lesson["id"] / "review.json").exists())

    def test_local_token_and_handling_running_jobs(self):
        lesson = self.lesson(points=[self.point()])
        route = self.base(lesson) + "/review"
        invalid = self.server.app.test_client().post(route, json={"question": "Q", "answer": "A"})
        self.assertEqual(invalid.status_code, 403)
        for status in ("preprocessing", "rendering"):
            self.store.update(lesson["id"], status=status)
            self.assertEqual(self.make_manual(lesson).status_code, 409)
            self.assertEqual(self.client.delete(self.base(lesson)).status_code, 409)
            self.assertEqual(self.client.get("/api/backup").status_code, 409)
        self.assertEqual(len(self.deck(lesson)), 1, "study remains a read-only operation while processing")

    def _model(self):
        self.config.save({"llm": {"base_url": "http://127.0.0.1:11434/v1", "model": "fixture"},
                          "guide": {"preprocess": False}})

    def _handout(self, body):
        return {"id": "handout", "filename": "原理.txt", "status": "parsed", "pages": [{"index": 1, "text": body}]}

    def _audio(self, lesson):
        recording = self.store.files_dir(lesson["id"]) / "test.wav"
        recording.write_bytes(b"local fixture for the stub")
        return {"id": "voice", "filename": "test.wav", "path": str(recording), "duration": 4}

    def _mock_guide(self, lesson, *, asr_rows=None):
        # Stub only network/model inputs and rendering dependencies; route, run state,
        # transcript processing, guide/revision persistence and deck are real.
        result = {"topic": "CRC", "summary": "测试概括",
                  "key_points": [self.point(pages=[1], timestamp="00:00:01")]}
        def output(name, analysis, out, shots, config):
            out.mkdir(parents=True, exist_ok=True)
            md = out / "extreme.md"
            md.write_text(analysis["source_mode"], encoding="utf-8")
            return {"extreme_md": str(md)}
        with patch("core.llm.LLMClient.chat_json", return_value=result), \
             patch("core.store.compose.build_guides", side_effect=output), \
             patch.object(self.store, "_transcribe_all",
                          return_value=asr_rows, side_effect=AssertionError("Handout route called ASR") if asr_rows is None else None) as asr:
            response = self.client.post(self.base(lesson) + "/run")
            self.assertEqual(response.status_code, 200, response.json)
            self.store._futures[lesson["id"]].result(timeout=10)
            if asr_rows is None:
                asr.assert_not_called()
            else:
                asr.assert_called_once()
        return self.store.get(lesson["id"])

    def test_transcript_reuse_ignores_inactive_providers_and_rotated_credentials(self):
        lesson = self.lesson()
        self.store.update(lesson["id"], audios=[self._audio(lesson)])
        provider = {"provider": "openai", "providers": {"openai": {"model": "fixture", "api_key": "first-key"}},
                    "language": "zh", "segment_minutes": 20}
        result = ([{"text": "测试数据", "start": 0, "end": 2}], 4)
        with patch("core.store.config.asr_config", return_value=provider), patch("core.store.build"), \
                patch.object(self.store, "_transcribe_one", return_value=result) as transcribe:
            self.store._transcribe_all(lesson["id"], {})
            provider["providers"]["openai"]["api_key"] = "second-key"
            provider["providers"]["other"] = {"model": "different"}
            self.store._transcribe_all(lesson["id"], {})
            self.assertEqual(transcribe.call_count, 1)
            provider["language"] = "en"
            self.store._transcribe_all(lesson["id"], {})
            self.assertEqual(transcribe.call_count, 2)

    def test_short_pages_are_packed_without_losing_source_numbers(self):
        from core.analyze import CourseContext
        pages = [{"index": n, "text": f"正文{n}终"} for n in range(1, 101)]
        chunks = CourseContext([{"filename": "课件.pdf", "pages": pages}], "").chunk(limit=6000)
        self.assertLess(len(chunks), 5)
        merged = "".join(part for part, _ in chunks)
        for n in range(1, 101):
            self.assertIn(f"正文{n}终", merged)
            self.assertIn(f"【第{n}页", merged)

    def test_single_handout_runs_without_any_asr(self):
        self._model()
        lesson = self.lesson()
        self.store.update(lesson["id"], materials=[self._handout("讲义包含 CRC 示例")])
        with patch.object(self.config, "asr_ready", return_value=False):
            ready = self._mock_guide(lesson)
        self.assertEqual(ready["status"], "done", ready.get("error"))
        self.assertEqual(ready["analysis"]["source_mode"], "handout")
        self.assertEqual(self.deck(lesson)[0]["pages"][0]["name"], "原理.txt")
        self.assertIsNone(self.deck(lesson)[0]["clip"])

    def test_single_recording_runs_without_any_handout(self):
        self._model()
        lesson = self.lesson()
        self.store.update(lesson["id"], audios=[self._audio(lesson)])
        line = {"text": "这个是 CRC 的局限", "start": 1, "end": 3,
                "audio_id": "voice", "local_start": 1, "local_end": 3}
        with patch.object(self.config, "asr_ready", return_value=True):
            ready = self._mock_guide(lesson, asr_rows=[line])
        self.assertEqual(ready["status"], "done", ready.get("error"))
        self.assertEqual(ready["analysis"]["source_mode"], "audio")
        self.assertFalse(self.deck(lesson)[0]["pages"], "model page hints must not invent sources")
        self.assertEqual(self.deck(lesson)[0]["clip"]["offset"], 1)

    def test_unconfigured_empty_and_wrong_stage_errors(self):
        lesson = self.lesson()
        p = self.base(lesson)
        self.assertIn("大模型", self.client.post(p + "/run").json["error"])
        self._model()
        for stage, text in (("run", "导入讲义或录音"), ("transcribe", "导入课堂录音"),
                            ("preprocess", "导入课堂录音"), ("export", "先生成复习指导")):
            with self.subTest(stage=stage):
                response = self.client.post(p + "/" + stage)
                self.assertEqual(response.status_code, 400)
                self.assertIn(text, response.json["error"])
        self.store.update(lesson["id"], audios=[self._audio(lesson)])
        with patch.object(self.config, "asr_ready", return_value=False):
            response = self.client.post(p + "/run")
        self.assertEqual(response.status_code, 400)
        self.assertIn("语音引擎", response.json["error"])
        self.assertEqual(self.store.get(lesson["id"])["status"], "draft")

    def test_unreadable_input_preserves_prior_guide(self):
        self._model()
        lesson = self.lesson(points=[self.point()])
        previous = {"extreme_md": "prior"}
        self.store.update(lesson["id"], guides=previous, stale=True, materials=[self._handout(" \n ")])
        self.store._run_guarded(lesson["id"])
        item = self.store.get(lesson["id"])
        self.assertEqual(item["status"], "failed")
        self.assertIn("无可提取文字", item["error"])
        self.assertEqual(item["guides"], previous)
        self.store.update(lesson["id"], materials=[], audios=[self._audio(lesson)])
        with patch.object(self.store, "_transcribe_all", return_value=[]):
            self.store._run_guarded(lesson["id"])
        item = self.store.get(lesson["id"])
        self.assertEqual(item["status"], "failed")
        self.assertIn("未识别到可用语音", item["error"])
        self.assertEqual(item["guides"], previous)

    def test_export_only_keeps_stale_status_and_does_not_reanalyze(self):
        lesson = self.lesson(points=[self.point(pages=[1], timestamp="00:00:01")])
        directory = self.config.LESSON_DIR / lesson["id"]
        old = directory / "outputs" / "rev_fixture" / "extreme.md"
        old.parent.mkdir(parents=True)
        old.write_text("old published revision", encoding="utf-8")
        self.store.update(lesson["id"], status="done", guides={"extreme_md": str(old)},
                          stale=True, current_revision="rev_fixture",
                          materials=[self._handout("素材已更改")])
        card = self.deck(lesson)[0]
        self.write(lesson, card, grade="again")
        def output(name, analysis, out, shots, config):
            out.mkdir(parents=True, exist_ok=True)
            md = out / "extreme.md"
            md.write_text("exported revision", encoding="utf-8")
            return {"extreme_md": str(md)}
        with patch("core.store.compose.build_guides", side_effect=output) as compose, \
             patch("core.store.LLMClient", side_effect=AssertionError("Export must not reanalyze")), \
             patch.object(self.store, "_transcribe_all", side_effect=AssertionError("Export must not transcribe")):
            response = self.client.post(self.base(lesson) + "/export")
            self.assertEqual(response.status_code, 200, response.json)
            self.store._futures[lesson["id"]].result(timeout=10)
            compose.assert_called_once()
            self.assertTrue(compose.call_args.args[1]["outdated"])
            self.assertEqual(compose.call_args.args[3], {})
        current = self.store.get(lesson["id"])
        self.assertEqual(current["status"], "done", current.get("error"))
        self.assertTrue(current["stale"], "formatting does not refresh an outdated analysis")
        self.assertNotEqual(current["current_revision"], "rev_fixture")
        self.assertEqual(current["history"][0]["id"], "rev_fixture")
        self.assertEqual(old.read_text(encoding="utf-8"), "old published revision")
        updated = self.deck(lesson)[0]
        self.assertEqual(updated["id"], card["id"])
        self.assertEqual(updated["progress"]["grade"], "again")

    def test_recording_removal_invalidates_merged_transcript_and_keeps_published_record(self):
        lesson = self.lesson(points=[self.point(timestamp="00:00:01")])
        recording = self._audio(lesson)
        self.store.update(lesson["id"], status="done", audios=[recording],
                          guides={"extreme_md": "prior"}, raw_revision="prior",
                          transcript=[{"start": 1, "audio_id": "voice", "local_start": 1}],
                          transcript_text="原文", cleaned={"version": "prior"})
        self.assertEqual(self.client.delete(self.base(lesson) + "/audios/none").status_code, 200)
        self.assertEqual(self.store.get(lesson["id"])["raw_revision"], "prior")
        self.assertEqual(self.client.delete(self.base(lesson) + "/audios/voice").status_code, 200)
        saved = self.store.get(lesson["id"])
        self.assertEqual(saved["transcript"], [])
        self.assertEqual(saved["transcript_text"], "")
        self.assertIsNone(saved["cleaned"])
        self.assertTrue(saved["stale"])
        self.assertEqual(saved["guides"], {"extreme_md": "prior"})
        self.assertIsNone(self.deck(lesson)[0]["clip"])


if __name__ == "__main__":
    unittest.main()
