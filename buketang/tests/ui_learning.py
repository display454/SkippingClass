"""Browser integration of the local learning workflow, with synthetic coursework."""
import json
import tempfile
from pathlib import Path

from ui_review import check, click, contains, session, source_fixture, visible, wait


def run():
    with tempfile.TemporaryDirectory(prefix="skipping-learning-") as folder:
        root = Path(folder)
        data = root / "data"
        source_fixture(data)
        course_id = "learning-test"
        (data / "courses.json").write_text(json.dumps({"courses": [{"id": course_id, "name": "Network class"}]}), encoding="utf-8")
        for i, detail in [(1,"CRC 利用模 2 除法校验。"),(2,"CRC 的余数非零可以检出错误。")]:
            file = data / "lessons" / f"l{i:04d}" / "lesson.json"
            entry = json.loads(file.read_text(encoding="utf-8"))
            entry["course_id"] = course_id
            point = entry["analysis"]["key_points"][0]
            point.update(title="循环冗余校验（CRC）",detail=detail,pages=[1])
            file.write_text(json.dumps(entry,ensure_ascii=False),encoding="utf-8")
        with session(data, root / "server.log") as c:
            wait(c, "typeof state !== 'undefined' && state.courses.some(x=>x.id==='learning-test')")
            c.js("openCourse('learning-test')")
            click(c, "#courseLearning details:nth-child(1)>summary")
            check(c, "related course", contains("#courseLearning details:nth-child(1)", "同名考点 · 2 堂课"))
            click(c, "#courseLearning details:nth-child(2)>summary")
            c.js("""(()=>{const file = new File(['一、简答题\\n1. 解释 CRC 的用途。\\n2. 描述以太网帧结构。\\n'], '2025.txt',{type:'text/plain'});const list = new DataTransfer();list.items.add(file);document.querySelector('#courseLearning input[type=file]').files=list.files;})()""")
            click(c, "#courseLearning form button[type=submit]")
            check(c, "import and count", contains("#courseLearning", "1 题命中"))
            click(c, "#courseLearning details:nth-child(2) .learning-entry>summary")
            c.js("Array.from(document.querySelectorAll('#courseLearning button')).find(b=>b.textContent==='查看原题').click()")
            check(c, "exact source question", contains("#courseLearning", "解释 CRC 的用途。"))
            c.js("openLesson('l0001')")
            click(c, "#lessonLearning details:nth-child(1)>summary")
            check(c, "lesson note augmentation", contains("#lessonLearning", "本课复习要点"))
            c.js("Array.from(document.querySelectorAll('#lessonLearning .learning-entry summary')).find(e=>e.parentElement.parentElement.classList.contains('learning-body')).click()")
            c.js("Array.from(document.querySelectorAll('#lessonLearning button')).find(b=>b.textContent==='加入自测卡').click()")
            check(c, "add card", contains("#lessonLearning", "已加入自测"))
            check(c, "card appears in deck", "state.lesson.reviews.total===2")
            click(c, "#lessonLearning details:nth-child(2)>summary")
            wait(c, "document.querySelector('#lessonLearning .lv-root')")
            status = c.js("""(async()=>{let d=await api('/api/lessons/l0001/learning');return api('/api/lessons/l0001/learning/visuals',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({version:d.visual_version,items:[{kind:'flow',title:'CRC 图解',steps:['发送端求余数','接收端核对']}]})});})()""")
            assert status["ok"], status
            c.js("CourseLearning.reset('lesson'); CourseLearning.lesson(state.lesson)")
            click(c, "#lessonLearning details:nth-child(2)>summary")
            check(c, "SVG diagram renders", "document.querySelector('#lessonLearning .lv-root svg')?.textContent.includes('接收端核对')")
            c.cmd("Emulation.setDeviceMetricsOverride", width=360,height=780,deviceScaleFactor=1,mobile=True)
            check(c, "narrow viewport", "document.documentElement.scrollWidth <= innerWidth + 1")
            check(c, "no JavaScript or external errors", "__errs.length === 0")
            review = json.loads((data / "lessons" / "l0001" / "review.json").read_text(encoding="utf-8"))
            assert len(review["manual_cards"]) == 1


if __name__ == "__main__":
    run()
