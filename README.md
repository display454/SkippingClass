# 不听课 · SkippingClass

**v1.2.1** 支持只用讲义、只用录音，或两者结合。复习时可以直接自测、只练错点、回到讲义或原声核对，也能用历年真题查看同课程考点。手写卡片、复习已有指导和真题文字匹配无需模型密钥。

[使用与升级](docs/UPGRADE_v1.2.0.md) · [课程串讲、图解与真题](docs/COURSE_LEARNING.md) · [需求与产品调研](docs/REVIEW_RESEARCH.md) · [前端设计规范](docs/EDITORIAL_DESIGN.md) · [v1.1 说明](docs/UPGRADE_v1.1.0.md)

两个在**自己电脑上跑**的小应用，一套共用的语音识别层。都只监听 `127.0.0.1`，不联网也能用（端侧模式）。

| 应用 | 一句话 | 端口 |
|---|---|---|
| **[不听课](buketang/)** | 讲义或课堂录音 → **复习指导与自测**（极限版 / 详细版 / 期末总复习） | 8759 |
| **[语音转录工坊](mp3-transcriber/)** | 任意录音 → **Markdown / Word / 纯文本**，带分句时间轴 | 8756 |

前者回答「这门课到底要背什么」，后者回答「这段录音说了什么」。两个都需要把语音变成文字，所以底层是同一个 `shared/asr`——一个 provider 层，五家引擎（本地 SenseVoice、火山豆包、OpenAI Whisper 系、阿里云百炼、本地 faster-whisper）。

![不听课 · 单课复习（演示数据）](buketang/assets/screenshots/guide-v12.png)

<details>
<summary>语音转录工坊</summary>

![语音转录工坊 · 搜索与回听（演示数据）](mp3-transcriber/assets/screenshots/timeline-v12.png)

</details>

---

## 一、快速开始

### 已有这份源码

Windows 在根目录双击 `start-buketang.bat`，无需下载另一个版本。上次的课程和资料沿用原目录；若旧程序还在运行，请先关闭再重启。已有课堂可点「写一张卡」或「课堂自测」；没有数据时，可先试做三张计算机网络示例卡。

### 方式 A：下载公开发布包

到 [Releases](https://github.com/display454/SkippingClass/releases/latest) 下载对应 zip，解压后双击启动：

| 下载 | 内容 |
|---|---|
| [带操作系统示例的合集](https://github.com/display454/SkippingClass/releases/download/v1.2.1/tingke-suite-with-os-example-v1.2.1.zip) | 两个应用、17 节示例课、课件 PDF、课堂讲解整理、指导和独立冲刺资料 |
| [标准合集](https://github.com/display454/SkippingClass/releases/download/v1.2.1/tingke-suite-v1.2.1.zip) | 两个应用 + 共用层，一份 `.venv` 跑两个 |
| `buketang-v1.2.1.zip` | 只要「不听课」（含 `shared/`，独立可跑） |
| `mp3-transcriber-v1.2.1.zip` | 只要「语音转录工坊」（含 `shared/`，独立可跑） |

**示例版**请解压到新目录，启动「不听课」。首次启动仅在默认数据目录不存在时载入课程。已设置 `BUKETANG_DATA_DIR` 时沿用指定目录，跳过示例。预览、下载和自测无需模型密钥。也可直接打开包内的 `期末复习资料/两个上午冲刺/00 从这里开始.html`。讲解按课堂时间整理为知识点和重点提示，不含原始逐字稿、原声、个人配置或学习进度。材料供学习参考，AI 整理可能有误，请核对原页。其余三个包和 Git 源码均不含课程数据。

**Windows**：解压后双击 `start-buketang.bat` 或 `start-transcriber.bat`

**macOS / Linux**：
```bash
chmod +x start-buketang.sh && ./start-buketang.sh
```

首次启动会自建虚拟环境、安装依赖，耗时取决于网络。浏览器会自动打开。

### 方式 B：克隆仓库

```bash
git clone https://github.com/display454/SkippingClass.git
cd SkippingClass
./start-buketang.sh          # 或 start-transcriber.sh
```

### 前置条件

1. **Python 3.10+**
2. **FFmpeg**（音频转码切片必需）
   - Windows：`winget install Gyan.FFmpeg`
   - macOS：`brew install ffmpeg`
   - Ubuntu：`sudo apt install ffmpeg`

FFmpeg 有没有装好，页面上会直接显示，不用猜。

### 一个 Key 都不填能用到什么程度

| 场景 | 需要什么 |
|---|---|
| 录音转文字 | **本地 SenseVoice**：点一次「下载模型」（230MB），之后纯 CPU、免费、离线 |
| 讲义 → 复习指导 | 一个 OpenAI 兼容的大模型 Key（DeepSeek / 通义 / Kimi 都行），或本机 **Ollama** |
| 现成考点自测、手写卡 | 不需要密钥或模型，记录存本机 |
| 只想看看界面 | 不听课的「试做 3 张示例卡」或工坊「演示模式」，不调用识别或文本模型 |

使用 SenseVoice + 本机 Ollama，且不启用云端视觉模型或加载外链图片时，录音与讲义内容可留在本机处理。

---

## 二、两个应用各自在做什么

### 不听课

导入讲义或录音，也可以结合两者。生成后，从阅读切到回忆，再对照原页或逐字稿核对。

- **极限版**：优先列出高重要度考点，适合快速回顾
- **详细版**：全部考点 + 课程脉络 + 考点预测 + 易错点 + 老师原话 + 拓展，有可核对的来源时提供讲义页码或必要截图
- **期末总复习**：几堂课归到一门课下，跨课去重，按「出现在几堂课里」排序

- **今日复习**：按单课、整门课或所有课程练习；先答后看，按自评安排错点和到期卡，可导出带笔记的练习单。

![自测 · 对照答案和来源（演示数据）](buketang/assets/screenshots/study-v12.png)

细节都在 [buketang/README.md](buketang/README.md)。

### 语音转录工坊

把音频拖进浏览器，选一家引擎，导出 Markdown / Word / TXT，带分句时间轴。

- 长音频自动切分并发提交，按任务名、状态筛选
- 按引擎能力自动收缩分段长度（百炼 10 分钟、Whisper 23 分钟……不会白跑一趟被拒）
- 无时间戳的引擎会标注「时间估算」，不假装精确
- 结果页可搜索文字、点击时间戳回听、调速或继续上次的位置

细节都在 [mp3-transcriber/README.md](mp3-transcriber/README.md)。

---

## 三、仓库结构

```
SkippingClass/
├── buketang/                  # 「不听课」
│   ├── app.py                 # Flask 路由
│   ├── core/                  # 讲义解析 / 提示词 / 渲染 / 课程汇总
│   ├── web/                   # 前端（无构建，原生 JS）
│   ├── tests/                 # 离线自检 / 演示数据 / 交互验收 / 截图
│   └── data/                  # 运行时数据（git 忽略）
│
├── mp3-transcriber/           # 「语音转录工坊」
│   ├── app.py
│   ├── core/                  # 配置 / 任务队列 / 渲染
│   ├── web/
│   ├── tests/
│   └── data/
│
├── shared/                    # 两个应用共用
│   ├── asr/                   # 语音识别 provider 层（5 家引擎）
│   ├── audio_utils.py         # 探测、切片、分段长度自适应
│   ├── web/theme.css|js       # 共用设计系统 + 三态主题
│   ├── version.py             # 版本号唯一来源
│   └── devtools/cdp.py        # 浏览器驱动（只在测试与截图时用）
│
├── models/                    # 端侧模型（230MB，git 忽略，删了会自动重下）
├── start-buketang.bat|sh      # 共用 .venv 的启动脚本
├── start-transcriber.bat|sh
├── tools/                     # 打包与发布包冒烟（不是运行时依赖）
├── docs/                      # 发布说明
├── requirements.txt           # 两个应用合起来的依赖
├── LICENSE                    # MIT
└── THIRD_PARTY_NOTICES.md     # 依赖与模型的许可清单
```

### 为什么放在一个仓库

两个应用共享的东西比想象中多，而且**只有放在一起才不会漂**：

| 共用部分 | 不共用会怎样 |
|---|---|
| `shared/asr` | 五家引擎的签名、切片、重试、时间戳拼接要写两遍；改一处忘一处 |
| `shared/web/theme.css` | 同一个作者的两个工具，按钮圆角和灰色深浅会慢慢不一样 |
| `shared/version.py` | 两边版本号各写各的，发布时对不上 |
| `models/` | 230MB 的 SenseVoice 模型下两遍 |

代价是仓库里有两个 `app.py`，各自仍是**完全独立、可直接运行**的程序：只要带上它需要的 `core/`、`web/`、`shared/`，就能单独打包（见 Releases 里的单应用包）。

---

## 四、隐私

- 两个服务都只监听 `127.0.0.1`，同局域网的其他机器访问不到
- 讲义、录音、生成结果全部落在本机 `data/` 目录
- 语音：导入前检查当前或继承的引擎。本地 SenseVoice 可在电脑上识别；云端语音引擎会接收录音。
- 文本：分析和筛选会将材料文本与已启用的上下文发到所选端点。仅使用本地模型时请确认地址；选页视觉识别与加载外链图片另计。
- Key 只写入本机 `data/config.json`，配置接口只返回是否已保存；备份默认剥离 Key，恢复不导入连接设置
- 没有任何统计、上报、遥测

---

## 五、开发与测试

测试都不花钱，也不需要任何 Key：

```bash
# 不听课
cd buketang
python tests/e2e_offline.py     # 离线全链路：造讲义 + 静音音频 + 伪造模型返回
python tests/test_integrity.py  # 备份跨系统迁移、恢复回滚、配置继承和分段边界
python tests/test_update.py     # 净化稿、凭证保护、版本、记忆、Word 公式与表格
python tests/test_review.py     # 单一资料、练习、自测冲突、损坏保护与恢复
python tests/test_exams.py      # 真题格式、原题定位与考点匹配
python tests/test_note_visuals.py # 笔记图解与配图配置
python tests/ui_update.py       # 新版真实浏览器交互
python tests/ui_review.py       # 自测、检索、来源、迟到响应与窄屏
python tests/ui_learning.py     # 真题导入、课程串讲、自测卡与图解
python tests/ui_check.py        # 98 项交互验收（自动起服务、自动造演示数据）
python tests/asr_local.py       # 14 项端侧转写（需已下载 SenseVoice 模型）

# 语音转录工坊
cd ../mp3-transcriber
python tests/selftest.py        # 演示模式跑完整链路
python tests/ui_check.py        # 62 项交互验收（自动起服务、自动上传音频）
```

`ui_check.py` 是自给自足的：生成演示数据 → 起临时服务 → 无头浏览器点一遍 → 关掉收拾干净，**不会碰你 `data/` 里的真实课堂**。

界面验收需要 Chrome / Edge / Chromium 之一（自动探测，也可以用 `CHROME_PATH` 指定），另需 `pip install websocket-client`。

CI 配置会在 Python 3.12 上运行两套应用的 Chromium 检查；在修改前端后也建议使用上方命令在本机执行一次。发布包用 `python tools/package.py` 和 `python tools/smoke_release.py` 验证。

重拍 README 截图：

```bash
python tests/seed.py --dir C:/Temp/bt_demo                       # 造演示数据（不听课）
BUKETANG_DATA_DIR=C:/Temp/bt_demo python app.py --no-browser
python tests/shots.py http://127.0.0.1:8759/ assets/screenshots
```

### 环境变量

| 变量 | 作用 |
|---|---|
| `BUKETANG_DATA_DIR` | 把「不听课」的数据目录挪到别处（便携版、多份数据并行） |
| `TRANSCRIBER_DATA_DIR` | 同上，语音转录工坊 |
| `BUKETANG_PEER_CONFIG` | 指定邻居应用的配置文件路径（默认按同仓库约定找） |
| `PORT` | 固定端口，默认自动挑空闲端口 |

---

## 六、版本

当前源码 **v1.2.1**。更新记录见 [CHANGELOG.md](CHANGELOG.md)，两个应用的页脚和 `/api/health` 都读取 `shared/version.py` 中的版本号。

---

## 七、许可

本仓库自己的代码是 [MIT](LICENSE)。随便用、随便改，出问题自己担（尤其是考试）。

依赖项各有各的许可，其中一处需要留意：**PyMuPDF 是 AGPL-3.0**（商业授权双轨），讲义转 PDF 与截图靠它。你如果只是自己用、或原样转发这个仓库，没有任何额外义务；但如果**把打包好的可运行版本再分发出去**（挂到自己网站上、塞进 U 盘批量发），AGPL 要求你一并提供对应源码。完整清单见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
