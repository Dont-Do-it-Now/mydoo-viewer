# Mydoo Viewer

> A lightweight universal document viewer for `.md` · `.html` · `.txt` · `.docx` · `.hwp` · `.hwpx`.

---

## Why we built this

Since the early days of personal computing, document formats have been bound to specific operating systems and applications. That fragmentation has persisted to this day.

When AI and developers needed a format that worked freely across every environment, **Markdown** stepped in, and it is now widely adopted.

There was an earlier attempt to settle on a universal document format with **HTML**, but writing HTML by hand was hard for most people, and so individuals rarely used it as a daily document format.

Today, as AI becomes part of everyday life and authors documents on our behalf, **HTML is finally entering the era it was meant for** — with its rich support for layout, visuals, and embedded objects such as images and charts.

An era where presentations are made without PowerPoint.
An era where beautiful documents are written without Word.

**Mydoo Viewer** is a lightweight viewer for this new era.

Mydoo Viewer is released under the **MIT License** — please use it freely. If there is anything you would like to see added, please email **young@mydoo.ai**. We welcome your suggestions.

---

## 왜 만들었는가

본격적인 컴퓨터 보급 시점에 OS별·프로그램별로 문서 포맷이 만들어졌고, 그 분절된 구조가 오늘날까지 이어져 왔습니다.

AI와 개발자가 어떤 환경에서도 제약 없이 사용할 수 있는 포맷이 필요해지면서 **마크다운(Markdown)** 포맷이 쓰이기 시작했고, 지금도 폭넓게 사용되고 있습니다.

이전 시대에 표준 문서 포맷에 대한 고민이 있었고 **HTML이 표준으로 지정**되었으나, HTML 문서를 직접 작성하기가 어려운 탓에 개인이 일상 문서로 활용하기에는 불편했습니다.

이제 AI가 일상으로 들어오면서 문서 작성을 AI가 대신해 주는 시대가 되었습니다. 그 결과 가시성·가독성이 뛰어나고 이미지·차트 같은 다양한 오브젝트를 풍부하게 표현할 수 있는 **HTML이 비로소 제대로 쓰이는 시대**가 열리고 있습니다.

PowerPoint 없이도 프레젠테이션을 만들 수 있는 시대.
Word 없이도 훌륭한 문서를 만들 수 있는 시대.

**마이두 뷰어(Mydoo Viewer)** 는 그 시대에 어울리는 경량 뷰어입니다.

MIT 라이선스로 공개되어 있으니 마음껏 활용해 주십시오. 추가하고 싶은 기능이나 의견이 있으시면 **young@mydoo.ai** 으로 메일 부탁드립니다. 의견을 기쁘게 받겠습니다.

---

## Supported formats · 지원 포맷

| Extension | Rendering |
|------|--------|
| `.md`, `.markdown` | marked.js + github-markdown-css (GitHub Flavored Markdown) |
| `.html`, `.htm` | Sanitized via DOMPurify (scripts and iframes blocked) |
| `.txt` | Monospace plain text |
| `.docx` | Converted to HTML via mammoth.js |
| `.hwpx` | Rich HTML via `@ssabrojs/hwpxjs` — tables, font sizes, colors, paragraphs, embedded images (base64-inlined via JSZip) all preserved. Bundled as a Bun-compiled sidecar. |
| `.hwp` | Text extraction via Rust CFB + HWP 5.0 records, with PrvText fallback and partial-deflate recovery. Some legacy `.hwp` variants whose body stream is corrupted or uses a non-standard layout cannot be opened — open them in Hancom Office or convert to `.hwpx`. Rich `.hwp` rendering is planned for v0.3. |

> The `.hwpx` body is always rendered on a light page (white background, dark text) — the dark/light toggle applies to the UI shell only, so original colors, highlights, and backgrounds in the document are preserved faithfully. (Same pattern as Word / Hancom / Google Docs.)
> `.hwpx` 본문은 항상 라이트 페이지(흰 배경 + 어두운 글자)로 표시됩니다. 다크/라이트 토글은 UI 셸에만 적용되며, 문서 안의 원본 색·하이라이트·배경은 그대로 보존됩니다. (워드 · 한컴 · 구글닥스와 같은 방식)

---

## Download · 다운로드

Get the latest installer from the [Releases page](https://github.com/kocoredisk/mydoo-viewer/releases).
최신 인스톨러는 [Releases 페이지](https://github.com/kocoredisk/mydoo-viewer/releases) 에서 받으실 수 있습니다.

---

## Features · 기능

- Sidebar file explorer — only document files (`.md / .html / .txt / .docx / .hwp / .hwpx`) are shown. Resizable handle on the right edge.
- GitHub-style rendering for Markdown and HTML.
- Rich `.hwpx` rendering (tables, fonts, paragraphs) via embedded sidecar.
- Automatic system dark / light theme, with a manual toggle (persisted via `localStorage`).
- Windows file associations — installed extensions open directly via double-click.
- Keyboard shortcut: `Ctrl + B` to toggle the sidebar.
- Document links go through the native local-file validator; embedded routing attributes cannot bypass UNC or extension checks. Bare website/email links remain external, and validated local document links can jump to a heading fragment.
- Document text selection, scrolling, and link interaction stay enabled except during sidebar resizing. In-document HTML anchors and common Markdown heading fragments (including duplicate headings) jump locally without opening another document.
- Find in document (Ctrl+F): literal local text search, including inline formatting within a text block, with previous/next (Enter/Shift+Enter), current match highlight, optional Highlight All (when range highlights are supported), optional case-sensitive and whole-word matching, count up to 1000, and Escape to close. Separate blocks and hidden content are not combined; rendered diagrams are excluded.
- Document outline: select a heading to jump directly to that section; available for rendered documents with headings, with no index or network requests.
- Document-only zoom (50–200%), with toolbar controls and `Ctrl + +` / `Ctrl + -` / `Ctrl + 0` shortcuts. The zoom is remembered across sessions; the sidebar and toolbar stay their normal size.

- 사이드바 파일 탐색기 — 문서 파일(`.md / .html / .txt / .docx / .hwp / .hwpx`)만 노출됩니다. 우측 가장자리를 드래그해 폭을 조절할 수 있습니다.
- 마크다운·HTML을 GitHub 스타일로 렌더링합니다.
- `.hwpx` 는 내장 sidecar로 표·폰트·단락까지 살려 렌더링합니다.
- 시스템 다크/라이트 테마 자동 + 수동 토글(상태는 `localStorage`에 저장됩니다).
- 윈도우 파일 연결 — 설치 시 위 확장자들은 더블클릭으로 바로 열립니다.
- 단축키: `Ctrl + B` — 사이드바 토글.
- 문서 링크는 네이티브 로컬 파일 검증을 거칩니다. 문서의 임의 데이터 속성으로 UNC/확장자 제한을 우회하지 않으며, 웹·메일 링크와 다른 문서의 제목 링크를 올바르게 구분합니다.
- 본문 선택·스크롤·링크 클릭은 탐색기 폭 조절 중에만 잠깐 제한됩니다. HTML 내부 앵커 및 일반적인 Markdown 제목 링크(중복 제목 포함)는 다른 문서를 열지 않고 해당 위치로 이동합니다.
- 문서 찾기(Ctrl+F): 현재 본문의 글자 그대로 검색, 인라인 서식이 포함된 같은 블록의 문장 검색, 이전/다음(Shift+Enter/Enter), 현재 일치 부분 강조, 지원 환경에서 모든 일치 항목 강조 선택, 대소문자 구분 및 단어 단위 검색 선택, 최대 1000개 표시, Escape 닫기. 숨겨진 내용이나 다른 문단은 합쳐 검색하지 않습니다.
- 문서 목차: 본문에 제목이 있는 경우 상단 목차를 열면 현재 읽는 위치에 가까운 제목이 표시되고 포커스됩니다. 원하는 항목을 선택하면 해당 위치로 이동합니다. 별도 색인이나 네트워크 요청 없이 동작합니다. 현재 항목 표시 방식은 [PDF.js 목차의 현재 항목 선택](https://github.com/mozilla/pdf.js/blob/29dcfeb362b7ababccc176515e0662ab53cd642b/web/base_tree_viewer.js) (Apache-2.0)의 기능을 참고해 HTML 제목 기반으로 독립 구현했습니다.
- 문서 본문 확대/축소(50–200%): 상단 버튼 또는 `Ctrl + +` / `Ctrl + -` / `Ctrl + 0`. 설정은 저장되며 탐색기와 도구 모음 크기는 유지됩니다.
- 문서 전환 중 로딩 상태를 표시하며, DOCX 변환이 완료된 뒤 탐색 기록을 갱신합니다. 늦게 도착한 링크 응답은 이미 선택한 새 문서를 덮어쓰지 않습니다.

---

## Outline design reference

[Mozilla PDF.js document outline](https://github.com/mozilla/pdf.js/blob/29dcfeb362b7ababccc176515e0662ab53cd642b/web/pdf_outline_viewer.js) (Apache-2.0) demonstrates direct section navigation. Mydoo independently builds a document-specific outline from its already-sanitized heading elements; no PDF.js code or dependencies are included. The outline is cleared on file changes/errors, duplicate heading names remain distinct, and plain text has no generated heading guesses.

## Build from source · 직접 빌드

```bash
# Prerequisite: Rust toolchain + Tauri CLI + Bun (for the sidecar)
winget install Rustlang.Rustup
winget install Oven-sh.Bun
cargo install tauri-cli --version "^2.0" --locked

# Build the Node sidecar (hwp/hwpx parser) — produces ~99MB single exe
cd sidecar
bun install
bun build --compile parser.mjs --outfile mydoo-parser.exe
cp mydoo-parser.exe ../src-tauri/binaries/mydoo-parser-x86_64-pc-windows-msvc.exe

# Build the Tauri app (installer bundles the sidecar via externalBin)
cd ../src-tauri && cargo tauri build
```

Artifact: `src-tauri/target/release/bundle/nsis/Mydoo Viewer_<version>_x64-setup.exe`

---

## System requirements · 시스템 요구사항

- Windows 10 / 11 (x64)
- WebView2 Runtime (bundled with Windows 11 by default)

---

## Third-party libraries · 사용 라이브러리

- **Frontend** — [marked](https://marked.js.org/) · [DOMPurify](https://github.com/cure53/DOMPurify) · [mammoth.js](https://github.com/mwilliamson/mammoth.js) · [github-markdown-css](https://github.com/sindresorhus/github-markdown-css)
- **Backend (Rust)** — [tauri](https://tauri.app/) · [zip](https://crates.io/crates/zip) · [quick-xml](https://crates.io/crates/quick-xml) · [cfb](https://crates.io/crates/cfb) · [encoding_rs](https://crates.io/crates/encoding_rs)

---

## License · 라이선스

MIT — see [LICENSE](LICENSE).

## Contact · 연락

Questions, feedback, feature requests: **young@mydoo.ai**
문의·피드백·기능 요청: **young@mydoo.ai**

Find UX reference (including its optional Match Case, Highlight All and Whole Words controls): [Mozilla PDF.js find bar](https://github.com/mozilla/pdf.js/blob/29dcfeb362b7ababccc176515e0662ab53cd642b/web/pdf_find_bar.js) and [find controller](https://github.com/mozilla/pdf.js/blob/29dcfeb362b7ababccc176515e0662ab53cd642b/web/pdf_find_controller.js) (Apache-2.0). Mydoo independently searches its rendered, sanitized DOM without copying PDF.js code or dependencies.

Highlight All uses the existing bounded local DOM match ranges, not a second text scan. The active match remains visually distinct when moving between results; closing Find or replacing the document clears both highlights. The control is disabled when native range highlights are unavailable, while the existing single-match fallback remains. The synthetic DOM test suite verifies all 1,000 retained matches can be highlighted, hidden text is excluded, and the current range and scroll position stay unchanged when toggling. Chromium verification used a local synthetic three-match fixture at 480px and 320px with no network requests.

Whole-word matching references the optional behavior in [PDF.js find controller](https://github.com/mozilla/pdf.js/blob/29dcfeb362b7ababccc176515e0662ab53cd642b/web/pdf_find_controller.js) and [word-boundary utility](https://github.com/mozilla/pdf.js/blob/29dcfeb362b7ababccc176515e0662ab53cd642b/web/pdf_find_utils.js) (Apache-2.0). Mydoo uses its own Unicode letter/mark/number/connector/join-control boundary check on the sanitized DOM text block; it does not copy PDF.js code or add dependencies. It is an adjacent-character check, not linguistic segmentation of languages without spaces. Literal search, case and Highlight All options remain independent, and only accepted matches count toward the cap.
