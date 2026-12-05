<div align="center">
  <img src="images/logo.png" alt="狐小记 FoxJi" width="380">
  <h1>狐小记 · FoxJi</h1>
  <p><strong>以音频为核心的个人录音归档工具</strong></p>
  <p>
    <img src="https://img.shields.io/badge/version-1.0.0-e76f38" alt="version 1.0.0">
    <img src="https://img.shields.io/badge/platform-Windows%20x64-2f6b4f" alt="Windows x64">
    <img src="https://img.shields.io/badge/Electron-45-47848f" alt="Electron 45">
    <img src="https://img.shields.io/badge/AI-无-lightgrey" alt="No AI">
  </p>
</div>

> **不集成语音识别，不调用任何 AI，不上传任何数据。** 所有资料都保存在你自己的软件目录里，程序只是一个本地归档与检索工具。

狐小记把「一段录音」当作唯一主体：转写文档、会议总结、音频说明、标签、备注名与收藏状态，全部挂在同一条音频记录上，而不是散落在互不相干的模块里。它适合整理会议录音、客户拜访、回访记录这类需要「听完还能找得到」的资料。

---

## 界面预览

![音频库主界面](images/screenshot-library.png)

<details>
<summary>展开查看更多界面</summary>

**分类搜索**：输入关键词后，下拉面板按「标题与备注 / 音频说明 / 会议总结 / 转写内容 / 标签 / 文件与链接」分组，显示命中位置的前后文并加粗关键词；点击结果会打开对应音频、切到相应标签页并高亮正文。

![分类搜索](images/screenshot-search.png)

**资料补齐**：集中检查每条音频缺什么，并可就地补充，不必逐个点开详情。

![资料补齐](images/screenshot-completeness.png)

</details>

---

## 核心特性

**音频与来源**

- 本地音频文件与云端链接双来源，**本地优先**；可只移除本地文件而保留整条资料。
- 链接允许 HTTP / HTTPS；HTTPS 失败时自动尝试同地址 HTTP，并保留原始链接、标明回退状态。
- 支持 `05月07日 会议地点 会议内容.mp3` 这类**缺少年份**的文件名：导入时确认年份，不会误补成未来日期；归档按完整日期与年月分组。
- 播放器支持**时间戳定位**：转写文档里的 `[01:02:30]` 可直接点击跳转。

**资料组织**

- 转写文档支持 `.docx` / `.txt` / `.md`，程序自行解析 DOCX 压缩包与 XML 提取正文，不需要外部服务。
- 会议总结支持 Markdown 渲染，**输入即自动保存**，编辑 / 预览一键切换。
- 备注名（大标题）、独立的多行音频说明、标签复用与新建、收藏星标。
- 按年月分组的列表，配合年份 / 月份 / 来源 / 标签筛选与排序。
- 资料补齐视图按「音频 / 转写 / 总结 / 标签」显示完整度。

**检索与安全**

- 全文搜索覆盖标题、备注、说明、总结、转写正文、文件名、链接、日期、标签与归档路径。
- 搜索下拉按字段分类、展示关键词前后文、加粗高亮，点击直达命中位置。
- 右键菜单支持修改、收藏 / 取消收藏、移入回收站。
- **两级删除**：删除只标记并隐藏，本地音频与全部资料仍保留；只有「清空回收站」才真正删除文件。支持逐条恢复。
- 主题化确认弹窗、左下角资料加载进度与手动刷新。

---

## 快速开始

### 方式一：直接运行绿色版（推荐）

1. 下载编译压缩包 `FoxJi-Windows-x64.zip`。
2. 解压到任意目录（建议纯英文路径，整个文件夹可以随意搬动）。
3. 双击 **`狐小记.exe`** 即可，无需安装。

> 首次启动是**完全空白**的，程序不预置任何示例数据。点击右上角「添加音频」开始导入即可。

### 方式二：从源码运行

```bash
npm install
npm start
```

打包成 Windows x64 绿色版：

```bash
npm run pack
```

产物位于 `../release-package/狐小记-win32-x64/`。

---

## 数据放在哪

```
狐小记-win32-x64/
├── 狐小记.exe
├── data/library.json          # 轻量索引
├── audios/YYYY/MM/            # 本地音频
├── transcripts/YYYY/MM/       # 转写文档
├── summaries/YYYY/MM/         # Markdown 总结
└── tags/                      # 标签归档
```

- 索引使用**相对路径**，整个软件目录可以复制、移动、改名，资料不会失联。
- 索引写入采用原子替换与串行化，快速连续编辑不会互相覆盖；首屏先读索引渲染，音频与正文按需加载。
- 关闭窗口时会把最后一次编辑强制落盘。

---

## 技术栈

| 项目   | 说明                                                     |
| ---- | ------------------------------------------------------ |
| 运行时  | Electron 45 / Node.js                                  |
| 界面   | 原生 HTML + CSS + JavaScript，无前端框架                       |
| 打包   | electron-packager，Windows x64，ASAR，免安装目录               |
| 文件解析 | 自行解析 DOCX（ZIP central directory + `word/document.xml`） |
| 网络   | 主进程流式下载，HTTPS 失败回退 HTTP                                |
| 存储   | `data/library.json` 索引 + 按年月分目录的资料文件                   |

### 源码目录结构

```
FoxJi-Source/
├── main.js              # 主进程：窗口、文件读写、下载、删除
├── preload.js           # 安全的原生桥接
├── package.json
├── package-lock.json
├── icon.ico / icon-square.png
└── renderer/
    ├── index.html
    ├── app.js           # 全部界面逻辑
    ├── styles.css
    └── assets/          # Logo 与应用图标
```

---

## 版本

**v1.0.0** — 首个正式版本。零预置数据，开箱即用。


