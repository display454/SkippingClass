/* Notes use a declarative visual schema. No imported markup is ever rendered. */
(function () {
  "use strict";

  const SVG = "http://www.w3.org/2000/svg";
  const MAX = 16;
  const publicExample = {
    source: "https://commons.wikimedia.org/wiki/File:Manchester-code.png",
    image: "https://upload.wikimedia.org/wikipedia/commons/f/fc/Manchester-code.png",
    title: "曼彻斯特编码：时钟、数据与编码信号",
    author: "Custode",
    license: "公有领域"
  };
  const licenses = ["CC BY 4.0", "CC BY-SA 4.0", "CC BY 3.0", "CC BY-SA 3.0", "CC BY 2.5",
    "CC BY-SA 2.5", "CC BY 2.0", "CC BY-SA 2.0", "CC0 1.0", "公有领域", "其他（以来源页为准）"];

  function el(tag, value, name) {
    const node = document.createElement(tag);
    if (value != null) node.textContent = value;
    if (name) node.className = name;
    return node;
  }

  function svg(tag, attrs, value) {
    const node = document.createElementNS(SVG, tag);
    Object.keys(attrs).forEach(key => node.setAttribute(key, attrs[key]));
    if (value != null) node.textContent = value;
    return node;
  }

  function link(href, title) {
    const a = el("a", title);
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.referrerPolicy = "no-referrer";
    return a;
  }

  function button(value, handler) {
    const b = el("button", value);
    b.type = "button";
    b.addEventListener("click", handler);
    return b;
  }

  function commonsPair(item) {
    const match = function (raw, host, prefix) {
      if (typeof raw !== "string" || raw.length > 1000 || /[\x00-\x20\x7f\\?#]/.test(raw) ||
          !raw.startsWith("https://" + host + "/")) throw Error();
      const pathname = new URL(raw).pathname;
      const decoded = decodeURIComponent(pathname);
      if (!pathname.startsWith(prefix) || /[\x00-\x1f\x7f\\]/.test(decoded) ||
          decoded.split("/").some(part => part === "." || part === "..")) throw Error();
      return pathname.slice(prefix.length);
    };
    try {
      const path = match(item.imageUrl, "upload.wikimedia.org", "/wikipedia/commons/").split("/");
      const sourceBits = match(item.sourceUrl, "commons.wikimedia.org", "/wiki/File").match(/^(?::|%3[aA])(.+)$/);
      if (!sourceBits) return false;
      const source = sourceBits[1];
      const thumb = path[0] === "thumb" && path.length === 5;
      if (thumb) path.shift();
      if ((!thumb && path.length !== 3) || (thumb && path.length !== 4) ||
          !/^[a-f0-9]$/.test(path[0]) || !/^[a-f0-9]{2}$/.test(path[1]) ||
          !path[1].startsWith(path[0])) return false;
      const original = decodeURIComponent(path[2]);
      const target = decodeURIComponent(path[path.length - 1]);
      const sourceName = decodeURIComponent(source);
      return Boolean(original && !original.includes("/") && !target.includes("/") &&
        !sourceName.includes("/") && /\.(jpe?g|png|gif|webp)$/i.test(target) &&
        original.replace(/_/g, " ").trim() === sourceName.replace(/_/g, " ").trim());
    } catch (_) {
      return false;
    }
  }

  function drawFlow(item) {
    const steps = Array.isArray(item.steps) ? item.steps.slice(0, 8) : [];
    const chunks = steps.map(step => {
      // Break on Unicode code points and reserve space for full-width labels.
      const chars = Array.from(String(step)).slice(0, 60);
      let line = "", width = 0;
      const lines = [];
      chars.forEach(char => {
        const size = char.codePointAt(0) < 128 ? 8 : 15;
        if (width + size > 228) {
          lines.push(line.trim());
          line = "";
          width = 0;
        }
        line += char;
        width += size;
      });
      if (line) lines.push(line.trim());
      return lines;
    });
    const sizes = chunks.map(lines => 31 + 19 * Math.max(lines.length, 1));
    const height = sizes.reduce((sum, h) => sum + h, 0) + 26 * Math.max(0, sizes.length - 1) + 22;
    const root = svg("svg", {viewBox: "0 0 320 " + height, width: 320, height, role: "img",
      "aria-label": "流程图：" + item.title});
    root.append(svg("title", {}, item.title), svg("desc", {}, steps.join(" → ")));
    let y = 11;
    chunks.forEach((lines, index) => {
      const h = sizes[index];
      root.append(svg("rect", {x: 8, y, width: 304, height: h, rx: 3,
        fill: "var(--ed-sheet, white)", stroke: "var(--ed-rule-strong, #80796b)"}));
      root.append(svg("text", {x: 21, y: y + 24, "font-size": 12,
        fill: "var(--ed-pine, #175240)"}, String(index + 1).padStart(2, "0")));
      lines.forEach((line, i) => root.append(svg("text", {x: 52, y: y + 25 + i * 19, "font-size": 15,
        fill: "var(--ed-ink, #24231f)"}, line)));
      y += h;
      if (index + 1 < chunks.length) {
        root.append(svg("path", {d: "M160 " + (y + 4) + " v17 m-4 -5 l4 5 4 -5",
          fill: "none", stroke: "var(--ed-pine, #175240)", "stroke-width": 1.5}));
      }
      y += 26;
    });
    root.classList.add("lv-diagram");
    return root;
  }

  function showPicture(item) {
    const slot = el("div", null, "lv-picture");
    if (!commonsPair(item) || !item.author || !licenses.includes(item.license)) {
      slot.append(el("p", "图片链接或署名未通过校验，请重新添加。"));
      return slot;
    }
    const b = button("加载 Commons 图片", function () {
      const img = el("img");
      img.alt = item.title;
      img.referrerPolicy = "no-referrer";
      img.decoding = "async";
      img.addEventListener("error", function () {
        slot.replaceChildren(el("p", "图片加载失败。可打开下方来源页，或返回后重试。"), b);
      });
      slot.replaceChildren(img);
      img.src = item.imageUrl;
    });
    slot.append(b, el("small", "点击后浏览器将连接 Wikimedia；不会自动上传笔记或搜索词。"));
    return slot;
  }

  function injectStyles() {
    if (document.getElementById("learning-visual-styles")) return;
    const style = el("style");
    style.id = "learning-visual-styles";
    style.textContent =
      ".lv-root{padding:1rem 0;border-top:1px solid var(--ed-rule-strong,#a69b8b);min-width:0;overflow-wrap:anywhere}" +
      ".lv-root h3{font-family:var(--ed-serif,serif);margin:0 0 .4rem}.lv-root p{margin:.45rem 0}" +
      ".lv-list{display:grid;gap:.8rem;margin:.7rem 0;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr))}" +
      ".lv-list figure{margin:0;border:1px solid var(--ed-rule,#b7aea1);padding:.8rem;min-width:0;background:var(--ed-sheet)}" +
      ".lv-list figcaption{display:grid;gap:.28rem;margin-top:.5rem}.lv-root small{display:block;color:var(--ed-muted);font-size:.87rem}" +
      ".lv-picture img,.lv-diagram{max-width:100%;height:auto;display:block;margin-inline:auto}.lv-picture img{max-height:420px;object-fit:contain}" +
      ".lv-root details{border-bottom:1px solid var(--ed-rule,#b7aea1);padding:.55rem 0}.lv-root summary{cursor:pointer;font-weight:650}" +
      ".lv-root .lv-fields{display:grid;gap:.55rem;padding:.55rem 0;max-width:48rem}.lv-root label{display:grid;gap:.15rem}" +
      ".lv-root input,.lv-root textarea,.lv-root select{font:inherit;color:inherit;background:var(--ed-sheet);border:1px solid var(--ed-rule-strong,#a69b8b);border-radius:3px;padding:.45rem;min-width:0;width:100%;box-sizing:border-box}" +
      ".lv-root button{font:inherit;background:var(--ed-sheet);color:var(--ed-pine,#175240);border:1px solid currentColor;padding:.35rem .6rem;border-radius:3px;cursor:pointer;width:fit-content;max-width:100%}" +
      ".lv-root button:disabled{cursor:wait;opacity:.65}.lv-root a{color:var(--ed-pine,#175240);text-decoration:underline}.lv-root figure button{margin-top:.4rem}" +
      ".lv-status{color:var(--ed-pine,#175240);min-height:1rem}.lv-actions{display:flex;flex-wrap:wrap;gap:.45rem;margin-top:.5rem}";
    document.head.append(style);
  }

  function field(parent, label, tag, settings) {
    const wrapper = el("label", label);
    const control = el(tag);
    Object.keys(settings || {}).forEach(key => control[key] = settings[key]);
    wrapper.append(control);
    parent.append(wrapper);
    return control;
  }

  function mount(container, opts) {
    if (!container) return;
    injectStyles();
    opts = opts || {};
    let items = Array.isArray(opts.items) ? opts.items.slice(0, MAX) : [];
    let busy = false;
    let editing = -1;
    let message = "";
    const writable = typeof opts.onChange === "function";

    async function save(next, success) {
      if (!writable || busy) return;
      busy = true;
      try {
        await opts.onChange(next);
        items = next;
        editing = -1;
        message = opts.staged ? "" : success || "图示已保存。";
        render();
      } catch (err) {
        const status = container.querySelector(".lv-status");
        if (status) status.textContent = err?.message || "保存失败，请重试。";
      } finally {
        busy = false;
      }
    }

    function render() {
      const panel = el("section", null, "lv-root");
      const status = el("p", message, "lv-status");
      status.setAttribute("role", "status");
      message = "";
      panel.append(el("h3", "笔记图解"), el("p", "配图保留来源和署名；流程图在本机绘制。"));
      const list = el("div", null, "lv-list");
      items.forEach((item, index) => {
        if (!item || (item.kind !== "image" && item.kind !== "flow")) return;
        const figure = el("figure");
        figure.append(item.kind === "image" ? showPicture(item) : drawFlow(item));
        const caption = el("figcaption");
        caption.append(el("strong", item.title));
        if (item.kind === "image" && commonsPair(item)) {
          caption.append(el("small", "作者：" + item.author + " · 许可：" + item.license),
            link(item.sourceUrl, "Wikimedia Commons 来源及许可"));
        }
        figure.append(caption);
        if (writable) {
          const actions = el("div", null, "lv-actions");
          actions.append(button("编辑图示", function () { editing = index; render(); }),
            button("移除此图示", async function () {
              if (!window.confirm("从这份笔记移除该图示？不会删除原图或修改其他笔记。")) return;
              await save(items.filter((_, i) => i !== index), "已移除图示。");
            }));
          figure.append(actions);
        }
        list.append(figure);
      });
      panel.append(list);
      if (!items.length) panel.append(el("small", "还没有图示。可以先为一个关键概念添加流程图。"));
      if (writable && (items.length < MAX || editing >= 0)) {
        const current = editing >= 0 ? items[editing] : null;
        const search = el("details");
        search.append(el("summary", "查找可署名的图片"));
        const searchForm = el("form", null, "lv-fields");
        const q = field(searchForm, "公开关键词", "input", {type: "text", required: true, maxLength: 80, placeholder: "如：曼彻斯特编码"});
        searchForm.append(el("small", "仅在你主动搜索时将这个关键词发送至 Commons。请勿填入课程资料、姓名或真题原文。"));
        const searchButton = el("button", "在 Wikimedia Commons 搜索");
        searchButton.type = "submit";
        searchForm.append(searchButton);
        searchForm.addEventListener("submit", function (ev) {
          ev.preventDefault();
          if (!q.value.trim()) return;
          const a = link("https://commons.wikimedia.org/w/index.php?title=Special%3AMediaSearch&type=image&search=" +
            encodeURIComponent(q.value.trim()), "打开搜索");
          searchForm.append(a);
          a.click();
          a.remove();
        });
        search.append(searchForm, link(publicExample.source, "查看示例：曼彻斯特编码（公有领域）"));
        panel.append(search);

        const details = el("details");
        details.open = Boolean(current);
        details.append(el("summary", current ? "编辑图示" : "添加流程图或外源配图"));
        const form = el("form", null, "lv-fields");
        const kind = field(form, "类型", "select");
        [["flow", "SVG 流程图"], ["image", "Wikimedia Commons 配图"]].forEach(function (option) {
          const o = el("option", option[1]); o.value = option[0]; kind.append(o);
        });
        kind.value = current?.kind || "flow";
        const title = field(form, "标题／配图内容说明（便于阅读和无障碍）", "input", {
          type: "text", required: true, maxLength: 120, value: current?.title || ""});
        const flowFields = el("div", null, "lv-fields");
        const steps = field(flowFields, "流程节点，每行一个（2–8 行）", "textarea", {rows: 4, maxLength: 500,
          value: current?.kind === "flow" ? current.steps.join("\n") : "",
          placeholder: "接收数据\n计算校验值\n比较结果"});
        form.append(flowFields);
        const pictureFields = el("div", null, "lv-fields");
        pictureFields.append(el("small", "打开 Commons 文件页，核实与当前笔记相关、允许复用以及署名要求，再填写图片地址和原始文件页。原始 SVG 请使用其 PNG 缩略图。"));
        const source = field(pictureFields, "来源页完整链接", "input", {type: "url", maxLength: 1000,
          value: current?.sourceUrl || "", placeholder: "https://commons.wikimedia.org/wiki/File:…"});
        const image = field(pictureFields, "图片或缩略图链接", "input", {type: "url", maxLength: 1000,
          value: current?.imageUrl || "", placeholder: "https://upload.wikimedia.org/wikipedia/commons/…"});
        const author = field(pictureFields, "作者（依来源页）", "input", {type: "text", maxLength: 120, value: current?.author || ""});
        const license = field(pictureFields, "许可（依来源页）", "select");
        const placeholder = el("option", "请选择许可"); placeholder.value = ""; license.append(placeholder);
        licenses.forEach(name => { const o = el("option", name); o.value = name; license.append(o); });
        license.value = current?.license || "";
        if (!current) {
          pictureFields.append(button("填入曼彻斯特编码示例", function () {
            title.value = publicExample.title;
            source.value = publicExample.source;
            image.value = publicExample.image;
            author.value = publicExample.author;
            license.value = publicExample.license;
          }));
        }
        form.append(pictureFields);
        function reflect() {
          const isImage = kind.value === "image";
          pictureFields.hidden = !isImage;
          flowFields.hidden = isImage;
          // The fields use display:grid in the normal state; hidden must win.
          pictureFields.style.display = isImage ? "" : "none";
          flowFields.style.display = isImage ? "none" : "";
          [source, image, author, license].forEach(input => { input.disabled = !isImage; input.required = isImage; });
          steps.disabled = isImage;
          steps.required = !isImage;
        }
        kind.addEventListener("change", reflect);
        reflect();
        const actions = el("div", null, "lv-actions");
        const submit = el("button", current ? "保存修改" : "加入笔记");
        submit.type = "submit";
        actions.append(submit);
        if (current) actions.append(button("取消编辑", function () { editing = -1; render(); }));
        form.append(actions);
        form.addEventListener("submit", async function (ev) {
          ev.preventDefault();
          if (busy) return;
          const item = {kind: kind.value, title: title.value.trim()};
          if (!item.title) return void (status.textContent = "请填写标题。");
          if (item.kind === "flow") {
            item.steps = steps.value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
            if (item.steps.length < 2 || item.steps.length > 8 || item.steps.some(s => Array.from(s).length > 60))
              return void (status.textContent = "请填写 2–8 个节点，每个节点不超过 60 字。");
          } else {
            item.sourceUrl = source.value.trim();
            item.imageUrl = image.value.trim();
            item.author = author.value.trim();
            item.license = license.value;
            if (!commonsPair(item) || !item.author || !licenses.includes(item.license))
              return void (status.textContent = "请填写同一 Commons 文件的来源页和光栅图片链接，并确认作者、许可。");
          }
          submit.disabled = true;
          const next = items.slice();
          if (current) next[editing] = item; else next.push(item);
          try {
            await save(next);
          } finally {
            submit.disabled = false;
          }
        });
        details.append(form);
        panel.append(details);
      }
      panel.append(status);
      container.replaceChildren(panel);
    }
    render();
  }
  window.LearningVisuals = {mount};
})();
