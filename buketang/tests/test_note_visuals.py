"""Visual schema tests. Pass --browser as a separate argument for Chromium smoke."""
from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "buketang"))
sys.path.insert(0, str(ROOT))
from core.note_visuals import normalize_visuals  # noqa: E402


IMAGE = {
    "kind": "image",
    "title": "Manchester 编码示意",
    "imageUrl": "https://upload.wikimedia.org/wikipedia/commons/thumb/1/12/Example.svg/250px-Example.svg.png",
    "sourceUrl": "https://commons.wikimedia.org/wiki/File:Example.svg",
    "author": "合成测试作者",
    "license": "CC BY 4.0",
}
FLOW = {"kind": "flow", "title": "CRC 检错", "steps": ["计算余数", "比较余数"]}


class VisualSchemaTests(unittest.TestCase):
    def test_picture_and_svg_steps_round_trip(self):
        self.assertEqual(normalize_visuals([IMAGE, FLOW]), [IMAGE, FLOW])

    def test_encoded_commons_namespace(self):
        example = dict(IMAGE, sourceUrl=IMAGE["sourceUrl"].replace("File:", "File%3A"))
        self.assertEqual(normalize_visuals([example]), [example])

    def test_raw_svg_is_not_an_accepted_externally_loaded_format(self):
        image = "https://upload.wikimedia.org/wikipedia/commons/1/12/Example.svg"
        with self.assertRaises(ValueError):
            normalize_visuals([dict(IMAGE, imageUrl=image)])

    def test_author_attribution_and_license_are_required(self):
        for overrides in [{"author": ""}, {"license": ""}, {"license": "unknown"}]:
            with self.subTest(overrides=overrides), self.assertRaises(ValueError):
                normalize_visuals([dict(IMAGE, **overrides)])

    def test_urls_are_constrained_to_same_commons_file(self):
        wrong = [
            {"imageUrl": "https://example.com/diagram.png"},
            {"imageUrl": IMAGE["imageUrl"].replace("https://", "http://")},
            {"imageUrl": IMAGE["imageUrl"] + "?x=tracking"},
            {"imageUrl": IMAGE["imageUrl"] + "#diagram"},
            {"imageUrl": IMAGE["imageUrl"].replace("upload.wikimedia.org", "upload.wikimedia.org.example.com")},
            {"imageUrl": IMAGE["imageUrl"].replace("/1/12/", "/1/%2e%2e/")},
            {"imageUrl": IMAGE["imageUrl"].replace("/1/12/", "/1/12/%00")},
            {"sourceUrl": "https://commons.wikimedia.org/wiki/File:Other.svg"},
            {"sourceUrl": IMAGE["sourceUrl"] + "%2Fsubpage"},
        ]
        for overrides in wrong:
            with self.subTest(overrides=overrides), self.assertRaises(ValueError):
                normalize_visuals([dict(IMAGE, **overrides)])

    def test_markup_is_treated_only_as_label_text(self):
        value = "<svg onload=ignore()>"
        self.assertEqual(normalize_visuals([dict(FLOW, steps=["first", value])])[0]["steps"][1], value)
        with self.assertRaises(ValueError):
            normalize_visuals([dict(FLOW, kind="svg")])

    def test_bounds_and_shapes(self):
        for items in [{}, [FLOW] * 17, [None], [dict(FLOW, steps=["only one"])],
                      [dict(FLOW, steps=["a"] * 9)], [dict(FLOW, steps=["a", "b" * 61])]]:
            with self.subTest(items=items), self.assertRaises(ValueError):
                normalize_visuals(items)


def smoke_browser():
    import contextlib
    import tempfile
    from shared.devtools.cdp import CDP
    visual_js = (ROOT / "buketang/web/learning-visuals.js").read_text(encoding="utf-8")
    # Real renderer, synthetic saved records, no network or actual course files.
    with tempfile.TemporaryDirectory(prefix="skipping_visuals_") as temp:
        html = Path(temp) / "visual.html"
        html.write_text('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><main id="x"></main>',
                        encoding="utf-8")
        c = CDP(size=(800, 600))
        try:
            c.goto(html.as_uri(), 0)
            c.js(visual_js)
            c.js("window.confirm=()=>true; window.__saved=null; window.LearningVisuals.mount(x,{items:" +
                 json.dumps([dict(FLOW, steps=["第一步", "<rect id=never>"]), IMAGE]) +
                 ",onChange:async n=>{window.__saved=n;}})")
            assert c.js("!!document.querySelector('svg[role=img]')")
            assert c.js("document.querySelector('svg desc').textContent.includes('<rect id=never>')")
            assert c.js("!document.querySelector('#never') && !document.querySelector('.lv-picture img')")
            assert c.js("document.querySelector('figcaption a').rel.includes('noreferrer')")
            assert c.js("document.querySelector('figcaption a').href.startsWith('https://commons.wikimedia.org/wiki/File:')")
            c.js("Array.from(document.querySelectorAll('.lv-root button')).find(b=>b.textContent==='编辑图示').click()")
            c.js("document.querySelector('.lv-root textarea').value='步骤甲\\n步骤乙'; Array.from(document.querySelectorAll('.lv-root button')).find(b=>b.textContent==='保存修改').click()")
            assert c.js("window.__saved[0].steps.join(',')==='步骤甲,步骤乙'")
            c.js("Array.from(document.querySelectorAll('.lv-root button')).find(b=>b.textContent==='移除此图示').click()")
            assert c.js("window.__saved.length===1 && window.__saved[0].kind==='image'")
            c.js("const k=document.querySelector('.lv-root select');k.value='image';k.dispatchEvent(new Event('change')); Array.from(document.querySelectorAll('.lv-root button')).find(b=>b.textContent==='填入曼彻斯特编码示例').click()")
            assert c.js("document.querySelector('.lv-root input[type=url]').value.includes('File:Manchester-code.png')")
            c.cmd("Emulation.setDeviceMetricsOverride", width=320, height=720, deviceScaleFactor=1, mobile=True)
            assert c.js("document.querySelector('.lv-root').scrollWidth<=document.querySelector('.lv-root').clientWidth")
        finally:
            with contextlib.suppress(Exception):
                c.close()
    print("9 Chromium visual assertions passed (without requesting the external fixture image)")


if __name__ == "__main__":
    if "--browser" in sys.argv:
        smoke_browser()
    else:
        unittest.main()
