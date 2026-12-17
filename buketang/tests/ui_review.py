"""Exercise the study workspace against the real local Flask app in Chromium."""
from __future__ import annotations

import contextlib
import json
import os
import tempfile
import time
from pathlib import Path
from unittest.mock import patch

from ui_check import boot
import seed
from shared.devtools.cdp import CDP
from shared.transcript import fingerprint, normalize, text


INIT = r"""
window.__errs = [];
addEventListener('error', e => __errs.push(e.message));
addEventListener('unhandledrejection', e => __errs.push(String(e.reason)));
const original = window.fetch.bind(window);
window.__calls = [];
window.__fx = {};
window.fetch = async (target, options) => {
  const url = new URL(target instanceof Request ? target.url : target, location.href);
  const method = String(options?.method || target?.method || 'GET').toUpperCase();
  if (url.origin !== location.origin) throw new Error('Unexpected external request: ' + url.href);
  const path = url.pathname + url.search;
  __calls.push([method, path]);
  const fixture = __fx[path];
  if (fixture) {
    fixture.promise = new Promise(resolve => fixture.release = resolve);
    const value = await original(target, options);
    fixture.waiting = true;
    await fixture.promise;
    fixture.returned = true;
    return value;
  }
  return original(target, options);
};
"""
CASE_A = "可检错但不能保证无差错"
CASE_B = "其他课堂的标记，不应串入"
PROMPT = "为什么有时 CRC 校验通过却仍然发生了误码？"
MANUAL = "边界条件是什么？"
MANUAL_ANSWER = "边界条件由生成多项式决定。"
NOTE = "复习时先区分检错与纠错"
PASSED = []


def source_fixture(data):
    seed.seed(data)
    for num in (1, 2):
        lid = f"l{num:04d}"
        folder = data / "lessons" / lid
        record = folder / "lesson.json"
        obj = json.loads(record.read_text(encoding="utf-8"))
        first = obj["audios"][0]
        seed._wav(Path(first["path"]), seconds=12)
        first["duration"] = 12
        second = {"id": f"b{num:03d}", "filename": "第二段.wav", "duration": 12, "status": "done",
                  "path": str(folder / "files" / "part-b.wav"), "segments": 1, "error": ""}
        seed._wav(Path(second["path"]), seconds=12)
        obj["audios"].append(second)
        raw = normalize([
            {"start": 0, "end": 1, "audio_id": first["id"], "local_start": 0, "local_end": 1,
             "text": CASE_A + "（CRC）" if num == 1 else CASE_B},
            {"start": 14.5, "end": 17, "audio_id": second["id"], "local_start": 2.5, "local_end": 5,
             "estimated_time": True, "text": "CRC 的第二段课堂原声。" if num == 1 else "另一堂课的第二段。"},
        ])
        obj["transcript"] = raw
        obj["transcript_text"] = text(raw)
        obj["raw_revision"] = fingerprint(raw)
        obj["cleaned"] = {"version": "qa-clean", "source_hash": obj["raw_revision"],
                          "annotations": {raw[0]["id"]: {"category": "irrelevant", "keep": False}}}
        obj["materials"][0]["pages"] = [{"index": 1, "text": "源页：CRC 的零余数条件。"}]
        if num == 1:
            obj["analysis"]["key_points"][0].update(title=PROMPT, detail=CASE_A, pages=[1],
                timestamp="00:00:14", formulas=[{"latex": r"R(x)=\frac{a}{b}", "explanation": "验收用公式"}])
            obj["analysis"]["key_points"] = obj["analysis"]["key_points"][:1]
            old, current = folder / "outputs" / "history.md", Path(obj["guides"]["extreme_md"])
            old.write_text("# 历史指导\n\n### 旧版例子\n\n[旧讲义页](source:1)\n", encoding="utf-8")
            current.write_text("# 当前指导\n\n### 核心知识\n\n[核对当前讲义原页](source:1)\n", encoding="utf-8")
            obj["current_revision"] = "rev_fixture"
            obj["history"] = [{"id": "legacy", "guides": {"extreme_md": str(old)}, "created": 1}]
        record.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf-8")


@contextlib.contextmanager
def session(data, log):
    # Guard against picking up a sibling application's real settings.
    with patch.dict(os.environ, {"BUKETANG_PEER_CONFIG": str(data.parent / "no-peer-config.json"),
                                "PYTHONDONTWRITEBYTECODE": "1"}):
        proc, base = boot(data, log)
    c = None
    try:
        c = CDP(base)
        c.cmd("Page.enable")
        c.cmd("Page.addScriptToEvaluateOnNewDocument", source=INIT)
        c.goto(base, 0)
        yield c
    except Exception:
        print(log.read_text(encoding="utf-8", errors="replace")[-4000:])
        raise
    finally:
        if c:
            c.close()
        proc.terminate()
        proc.wait(timeout=8)


def wait(c, expr, seconds=7):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if c.js("!!(" + expr + ")"):
            return
        time.sleep(.04)
    state = c.js("""({title:document.title, lesson:document.querySelector('#lessonName')?.textContent,
      dialog:document.querySelector('#studyDialog')?.open, card:document.querySelector('#studyCard')?.innerText,
      error:document.querySelector('#studyError')?.textContent, calls:window.__calls?.slice(-8), errors:window.__errs})""")
    raise AssertionError(f"Timed out waiting for {expr}: {state}")


def check(c, name, expr):
    wait(c, expr)
    PASSED.append(name)
    print("PASS", name, flush=True)


def visible(selector):
    return f"Array.from(document.querySelectorAll({json.dumps(selector)})).some(e => e.getClientRects().length)"


def click(c, selector):
    key = json.dumps(selector)
    wait(c, f"document.querySelector({key})?.getClientRects().length && !document.querySelector({key}).disabled")
    c.js(f"document.querySelector({key}).click()")


def fill(c, selector, value):
    c.js(f"""(()=>{{const el=document.querySelector({json.dumps(selector)});el.value={json.dumps(value)};
      el.dispatchEvent(new Event('input',{{bubbles:true}}));}})()""")


def contains(css, content):
    return f"document.querySelector({json.dumps(css)})?.textContent.includes({json.dumps(content)})"


def keyboard_click(c, selector):
    # For audio autoplay tests, send a real Chromium input gesture rather than a JS click.
    box = c.js(f"""(()=>{{const w=document.querySelector({json.dumps(selector)}); w.scrollIntoView({{block:'center'}});
      const r=w.getBoundingClientRect(); return {{x:r.left+r.width/2,y:r.top+r.height/2}};}})()""")
    for state in ("mousePressed", "mouseReleased"):
        c.cmd("Input.dispatchMouseEvent", type=state, button="left", clickCount=1, **box)


def empty_demo(c, data):
    wait(c, visible("#btnTryCards") + " && __calls.some(x=>x[1]==='/api/lessons')")
    click(c, "#btnTryCards")
    check(c, "demo answers start hidden", "document.querySelector('#studyDialog').open && !document.querySelector('.answer-key')")
    click(c, "[data-study=reveal]")
    click(c, "[data-study=again]")
    click(c, "[data-filter=again]")
    check(c, "demo mistake reappears only in current session", contains("#studyCard h3", "CRC 校验通过"))
    click(c, "#closeStudy")
    click(c, "#btnTryCards")
    check(c, "fresh demo and no local API writes", """Number(document.querySelector('[data-filter=again] b')?.textContent)===0
      && __calls.every(([verb,path])=>verb==='GET' && !path.startsWith('/api/review'))""")
    assert not list(data.glob("lessons/*/review.json"))
    click(c, "#closeStudy")


def manual_cards(c, base_count):
    click(c, "#lessonRecall [data-study=write]")
    wait(c, visible("#cardQuestion"))
    fill(c, "#cardQuestion", MANUAL)
    fill(c, "#cardAnswer", MANUAL_ANSWER)
    click(c, "[data-study=add]")
    check(c, "manual card creation surfaces question without solution",
          contains("#studyCard h3", MANUAL) + " && !document.querySelector('.answer-key')")
    fill(c, "#scratch", "临时草稿不得落盘")
    click(c, "[data-study=reveal]")
    check(c, "reveal shows solution and draft", contains(".answer-key", MANUAL_ANSWER) + " && " + contains(".draft", "临时草稿不得落盘"))
    fill(c, "#cardNote", NOTE)
    click(c, "[data-study=save-note]")
    check(c, "note saved explicitly", contains("#noteState", "笔记已保存"))
    click(c, "[data-study=star]")
    check(c, "star persists independently", "document.querySelector('.star-card').getAttribute('aria-pressed')==='true'")
    click(c, "[data-study=again]")
    check(c, "session ends after the miss", contains("#studyCard h3", "这一轮完成"))
    click(c, "[data-study=retry]")
    check(c, "retry queue contains only missed manual card",
          contains("#studyCard h3", MANUAL) + " && " + contains(".card-track span", "1 / 1"))
    click(c, "#closeStudy")
    c.cmd("Page.reload")
    wait(c, "document.querySelector('.lesson-item.active')?.dataset.lid==='l0001' && !!document.querySelector('#lessonRecall [data-study=open]')")
    click(c, "#lessonRecall [data-study=open]")
    click(c, "[data-filter=starred]")
    check(c, "reload preserves starred/missed state", contains("#studyCard h3", MANUAL) + " && "
          "document.querySelector('.star-card').getAttribute('aria-pressed')==='true' && "
          "Number(document.querySelector('[data-filter=again] b')?.textContent)===1")
    click(c, "[data-study=reveal]")
    check(c, "reload preserves note but not scratch", f"document.querySelector('#cardNote').value==={json.dumps(NOTE)} && !document.querySelector('.draft')")
    click(c, "[data-study=known]")
    check(c, "mastered card leaves the due and missed queues",
          f"Number(document.querySelector('[data-filter=ready] b')?.textContent)==={base_count} && "
          "Number(document.querySelector('[data-filter=again] b')?.textContent)===0")
    click(c, "[data-filter=starred]")
    c.js("""window.__sheet=''; window.__download=HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click=function () {
        if (this.download?.endsWith('练习单.txt')) fetch(this.href).then(r=>r.text()).then(t=>window.__sheet=t);
      };""")
    click(c, "#studyExport")
    check(c, "filtered exercise sheet separates prompts from answers and excludes scratch and other cards",
          f"__sheet.includes({json.dumps(MANUAL)}) && __sheet.includes({json.dumps(NOTE)}) && "
          f"__sheet.indexOf('二、参考答案') < __sheet.indexOf({json.dumps(MANUAL_ANSWER)}) && "
          f"!__sheet.includes({json.dumps(PROMPT)}) && !__sheet.includes('临时草稿')")
    c.js("HTMLAnchorElement.prototype.click=window.__download")
    click(c, "[data-study=edit]")
    fill(c, "#cardAnswer", "验收用的新答案")
    click(c, "[data-study=update]")
    check(c, "editing an answer resets its score",
          f"Number(document.querySelector('[data-filter=ready] b')?.textContent)==={base_count + 1}")
    click(c, "[data-study=reveal]")
    check(c, "edited answer preserves existing notes", contains(".answer-key", "验收用的新答案") +
          f" && document.querySelector('#cardNote').value==={json.dumps(NOTE)}")
    click(c, "[data-study=known]")
    wait(c, contains("#studyCard h3", "这一轮完成"))
    click(c, "#closeStudy")


def sources(c):
    click(c, "#lessonRecall [data-study=open]")
    check(c, "generated evidence is not shown before reveal",
          contains("#studyCard h3", PROMPT) + " && !document.querySelector('[data-source-page]')")
    click(c, "[data-study=reveal]")
    check(c, "generated answer with offline rendered formula", contains(".answer-key", CASE_A) + " && !!document.querySelector('.answer-formula .katex')")
    click(c, "[data-source-page]")
    check(c, "source opens in nested dialog and resolves correct page", "document.querySelector('#sourceDialog').open && " +
          contains("#sourceBody", "源页：CRC 的零余数条件。"))
    click(c, "#closeSource")
    check(c, "close source returns to same revealed card", "!document.querySelector('#sourceDialog').open && "
          "document.querySelector('#studyDialog').open && " + contains(".answer-key", CASE_A))
    check(c, "card audio indicates estimated location", contains("[data-study=clip]", "估算"))
    keyboard_click(c, "[data-study=clip]")
    check(c, "card clip opens second recording near file-local offset",
          "document.querySelector('#cardClip audio')?.src.endsWith('/audios/b001/file') && "
          "document.querySelector('#cardClip audio').currentTime>=2.3 && document.querySelector('#cardClip audio').currentTime<5")
    click(c, "#closeStudy")


def history(c):
    check(c, "current guide has chapter navigation", "document.querySelector('#headingIndex').options.length > 1")
    click(c, "#btnRead")
    check(c, "focus mode removes side navigation", "document.body.classList.contains('reading') && getComputedStyle(document.querySelector('#sideNav')).display==='none'")
    click(c, "#btnRead")
    check(c, "current guide source is clickable", visible('#resultBody a[href*="/source/"]'))
    fill(c, "#revisionSelect", "legacy")
    c.js("document.querySelector('#revisionSelect').dispatchEvent(new Event('change',{bubbles:true}))")
    check(c, "historical guide explains current-card scope and disables stale page targets",
          contains("#resultBody", "历史指导") + " && " + contains("#resultBody", "旧稿页码") +
          " && " + visible("#revisionHint:not(.hidden)") + " && !document.querySelector('#resultBody a[href*=\"/source/\"]')")
    click(c, "#lessonRecall [data-study=open]")
    check(c, "historical reading does not change the active study deck", contains("#studyCard h3", PROMPT))
    click(c, "#closeStudy")
    fill(c, "#revisionSelect", "")
    c.js("document.querySelector('#revisionSelect').dispatchEvent(new Event('change',{bubbles:true}))")
    check(c, "returning to current guide restores the usable source link", visible('#resultBody a[href*="/source/"]') + " && document.querySelector('#revisionHint').classList.contains('hidden')")


def transcript(c):
    click(c, "#tabTranscript")
    check(c, "structured transcript displays clickable time cues", contains("#transcriptBody", CASE_A) + " && " + visible("[data-seek]"))
    fill(c, "#transcriptSearch", "crc")
    check(c, "case-insensitive search highlights two matching text snippets", contains("#matchCount", "1 / 2") +
          " && document.querySelectorAll('#transcriptBody mark').length===2")
    click(c, "#nextMatch")
    check(c, "next search match changes position", contains("#matchCount", "2 / 2"))
    fill(c, "#transcriptSearch", "[]}")
    check(c, "literal unmatched punctuation does not become a regex error", contains("#matchCount", "没有匹配"))
    keyboard_click(c, '[data-seek="1"]')
    check(c, "transcript opens actual second WAV and seeks from its local start",
          "document.querySelector('#clipPlayer audio')?.src.endsWith('/audios/b001/file') && "
          "document.querySelector('#clipPlayer audio').readyState>=1 && "
          "document.querySelector('#clipPlayer audio').currentTime>=2.3 && document.querySelector('#clipPlayer audio').currentTime<5 && "
          + contains("#clipPlayer", "估算位置"))
    click(c, "#tabMaterials")
    check(c, "changing panel removes the transcript player", "!document.querySelector('#clipPlayer audio')")
    click(c, "#tabTranscript")


def hold(c, fixture):
    c.js(f"__fx[{json.dumps(fixture)}]={{}}")


def release(c, fixture):
    key = json.dumps(fixture)
    wait(c, f"__fx[{key}].waiting")
    c.js(f"__fx[{key}].release()")
    wait(c, f"__fx[{key}].returned")
    c.js(f"delete __fx[{key}]; new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")


def race(c):
    raw = "/api/lessons/l0001/transcript?view=raw"
    clean = "/api/lessons/l0001/transcript?view=clean"
    hold(c, raw)
    click(c, "[data-transcript-view=raw]")
    wait(c, f"__fx[{json.dumps(raw)}].waiting")
    click(c, "[data-transcript-view=clean]")
    wait(c, "document.querySelector('[data-transcript-view=clean]').getAttribute('aria-pressed')==='true'")
    release(c, raw)
    check(c, "late raw response does not overwrite the clean transcript",
          "document.querySelector('[data-transcript-view=clean]').getAttribute('aria-pressed')==='true' && "
          "!" + contains("#transcriptBody", CASE_A))
    hold(c, clean)
    click(c, "[data-transcript-view=clean]")
    wait(c, f"__fx[{json.dumps(clean)}].waiting")
    click(c, "#btnTranscript")
    release(c, clean)
    check(c, "closing transcript invalidates late replies",
          "document.querySelector('#transcriptBody').classList.contains('hidden') && "
          "document.querySelector('#btnTranscript').getAttribute('aria-expanded')==='false'")
    hold(c, raw)
    click(c, "[data-transcript-view=raw]")
    wait(c, f"__fx[{json.dumps(raw)}].waiting")
    click(c, '.lesson-item[data-lid="l0002"] .li-name')
    wait(c, "document.querySelector('.lesson-item.active')?.dataset.lid==='l0002'")
    click(c, "#tabTranscript")
    click(c, "[data-transcript-view=raw]")
    wait(c, contains("#transcriptBody", CASE_B))
    release(c, raw)
    check(c, "late transcript from a different lesson cannot replace current raw data",
          contains("#transcriptBody", CASE_B) + " && !" + contains("#transcriptBody", CASE_A))


def scopes_and_mobile(c):
    # Compare actual API scope totals to the visible owned fixture.
    totals = c.js("""Promise.all(['/api/review?course=c0001','/api/review'].map(async p=>
      (await (await fetch(p)).json()).cards.length))""")
    assert totals[0] < totals[1], totals
    click(c, "#crumbCourse")
    wait(c, visible("#courseRecall [data-study=open]"))
    click(c, "#courseRecall [data-study=open]")
    check(c, "course deck contains only course cards",
          f"Number(document.querySelector('[data-filter=all] b')?.textContent)==={totals[0]} && " + contains("#deckName", "操作系统"))
    click(c, "#closeStudy")
    click(c, "#btnDaily")
    check(c, "global deck includes unassigned lessons",
          f"Number(document.querySelector('[data-filter=all] b')?.textContent)==={totals[1]} && " + contains("#deckName", "今日复习"))
    click(c, "#closeStudy")
    for width in (390, 320):
        c.viewport(width, 800, mobile=True)
        click(c, "#mobileStudy")
        click(c, "[data-study=reveal]")
        check(c, f"{width}px mobile answer and footer fit without page overflow", """document.documentElement.scrollWidth <= innerWidth + 1 &&
          document.querySelector('#studyDialog').scrollWidth <= document.querySelector('#studyDialog').clientWidth + 1 &&
          document.querySelector('.study-main').scrollWidth <= document.querySelector('.study-main').clientWidth + 1 &&
          document.querySelector('[data-study=known]').getBoundingClientRect().right <= innerWidth + 1""")
        click(c, "#closeStudy")
    click(c, "#btnMenu")
    check(c, "mobile navigation opens and traps background", """document.querySelector('#btnMenu').getAttribute('aria-expanded')==='true'
      && document.querySelector('.main').inert""")
    click(c, "#btnCloseNav")
    check(c, "mobile navigation restores the reading area", "!document.querySelector('.main').inert")
    check(c, "no app runtime errors or model calls in browser workflow", """window.__errs.length===0 &&
      !__calls.some(([m,p])=>m!=='GET' && /\\/(run|transcribe|preprocess)$/.test(p))""")


def main():
    with tempfile.TemporaryDirectory(prefix="buketang_ui_review_") as d:
        root = Path(d)
        with session(root / "empty", root / "empty.log") as browser:
            empty_demo(browser, root / "empty")
        data = root / "fixtures"
        source_fixture(data)
        with session(data, root / "fixture.log") as browser:
            wait(browser, visible('.lesson-item[data-lid="l0001"] .li-name'))
            click(browser, '.lesson-item[data-lid="l0001"] .li-name')
            wait(browser, "document.querySelector('.lesson-item.active')?.dataset.lid==='l0001'")
            manual_cards(browser, base_count=1)
            sources(browser)
            history(browser)
            transcript(browser)
            race(browser)
            scopes_and_mobile(browser)
    print(f"Passed {len(PASSED)} study browser checks")


if __name__ == "__main__":
    main()
