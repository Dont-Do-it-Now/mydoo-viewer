// Mydoo Viewer — frontend logic
const invoke = window.__TAURI__.core.invoke;
const $ = (sel) => document.querySelector(sel);

const tree = $("#tree");
const viewer = $("#viewer");
const currentFileLabel = $("#current-file");
const sidebarPath = $("#sidebar-path");
const sidebarError = $("#sidebar-error");
const toast = $("#toast");
const linkMenu = $("#link-menu");
const linkMenuOpen = $("#link-menu-open");
const linkMenuCopy = $("#link-menu-copy");
const outlineButton = $("#btn-outline");
const outlinePanel = $("#document-outline");
const findButton = $("#btn-find");
const findPanel = $("#find-panel");
const findInput = $("#find-query");
const findMatchCase = $("#find-match-case");
const findWholeWord = $("#find-whole-word");
const findHighlightAll = $("#find-highlight-all");
const findStatus = $("#find-status");
const findPrev = $("#find-prev");
const findNext = $("#find-next");
const FIND_LIMIT = 1000;
let findMatches = [];
let findIndex = -1;
let findCapped = false;
let findSelection = null;
let closedFind = null;
let findLayoutObserver = null;
let findLayoutTimer = null;
let findLayoutSize = null;
let findComposing = false;
let committedFindValue = null;
let outlineEntries = [];
let outlineKind = null;
let outlineItems = null;
let outlineCurrentItem = null;
let outlineLocationTimer = null;
let lastOpenedReaderPanel = null;

let currentDir = null;
let directoryRequestId = 0;
let currentFile = null;
let currentFileStamp = null;
let checkingReload = false;
let fileRequestId = 0;
let openingFile = false;
let toastTimer = null;
let contextLink = null;

marked.setOptions({ gfm: true, breaks: false, headerIds: true, mangle: false });
if (window.mermaid) {
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: mermaidTheme(),
  });
}

const FILE_ICON = {
  md: "📝", markdown: "📝",
  html: "🌐", htm: "🌐",
  txt: "📃",
  docx: "📘",
  hwp: "📕", hwpx: "📕",
};
const folderIcon = "📁";
const driveIcon = "💾";

function iconFor(entry) {
  if (entry.is_dir) {
    if (/^[A-Za-z]:\\?$/.test(entry.path)) return driveIcon;
    return folderIcon;
  }
  const ext = entry.name.split(".").pop().toLowerCase();
  return FILE_ICON[ext] || "📄";
}

function renderTree(entries) {
  tree.innerHTML = "";
  for (const e of entries) {
    const li = document.createElement("li");
    li.dataset.path = e.path;
    li.dataset.isDir = e.is_dir;
    const icon = document.createElement("span");
    icon.className = "icon";
    icon.textContent = iconFor(e);
    const label = document.createElement("span");
    label.className = "name";
    label.textContent = e.name;
    li.appendChild(icon);
    li.appendChild(label);
    li.addEventListener("click", () => {
      if (e.is_dir) loadDir(e.path);
      else {
        openFile(e.path, { pushHistory: true });
        markActive(li);
      }
    });
    tree.appendChild(li);
  }
}

// Explorer navigation failures are not document failures. Leave the last
// successful listing and all current document ranges/outline intact.
function showSidebarError(message) {
  sidebarError.hidden = false;
  sidebarError.textContent = message;
}
function clearSidebarError() {
  sidebarError.textContent = "";
  sidebarError.hidden = true;
}
clearSidebarError();

async function loadDir(dir) {
  const requestId = ++directoryRequestId;
  try {
    const entries = await invoke("list_dir", { path: dir });
    if (requestId !== directoryRequestId) return;
    currentDir = dir;
    sidebarPath.textContent = dir;
    sidebarPath.title = dir;
    renderTree(entries);
    clearSidebarError();
  } catch (err) {
    if (requestId === directoryRequestId) showSidebarError(`폴더를 읽을 수 없음: ${err}`);
  }
}

async function loadDrives() {
  const requestId = ++directoryRequestId;
  try {
    const drives = await invoke("list_drives");
    if (requestId !== directoryRequestId) return;
    currentDir = null;
    sidebarPath.textContent = "내 PC";
    sidebarPath.title = "";
    renderTree(drives);
    clearSidebarError();
  } catch (err) {
    if (requestId === directoryRequestId) showSidebarError(`드라이브를 읽을 수 없음: ${err}`);
  }
}

function markActive(li) {
  for (const el of tree.querySelectorAll("li.active")) el.classList.remove("active");
  li.classList.add("active");
}

async function openFile(path, options = {}) {
  const previousFile = currentFile;
  const refreshingCurrent = options.refreshCurrent === true && path === previousFile;
  const requestId = ++fileRequestId;
  let replacementStarted = !refreshingCurrent;
  openingFile = true;
  hideLinkMenu();
  if (!refreshingCurrent) {
    clearOutline();
    resetDocumentFind();
    viewer.classList.remove("plain");
    viewer.classList.add("empty");
    viewer.textContent = "문서를 불러오는 중…";
  }
  try {
    if (!refreshingCurrent) currentFileLabel.textContent = path;
    document.title = `${baseName(path)} — Mydoo Viewer`;
    let file = await invoke("read_file", { path });
    if (requestId !== fileRequestId) return;
    // A DOCX is still opening until its asynchronous conversion is ready.
    if (file.kind === "docx") {
      try {
        const bytes = base64ToBytes(file.content);
        const result = await mammoth.convertToHtml({ arrayBuffer: bytes.buffer });
        if (requestId !== fileRequestId) return;
        file = { ...file, kind: "docx-html", content: result.value };
      } catch (e) {
        if (requestId !== fileRequestId) return;
        if (refreshingCurrent) {
          markRefreshFailure(path);
          return false;
        }
        currentFile = null;
        currentFileStamp = null;
        showError(`docx 변환 실패: ${e}`);
        return;
      }
    }
    // During a same-file refresh, keep the old rendered document readable
    // until replacement is ready. Capture the reader's latest position, not
    // the position at the start of a potentially slow read/conversion.
    const viewport = refreshingCurrent ? { top: viewer.scrollTop, left: viewer.scrollLeft } : null;
    const previousFindIndex = refreshingCurrent ? findIndex : -1;
    replacementStarted = true;
    if (refreshingCurrent) {
      clearOutline();
      // Ranges point to the old DOM. Clear them before replacement, but
      // preserve the reader's query, toolbar and search options.
      clearFindMatches();
    }
    currentFile = path;
    currentFileStamp = file.stamp;
    renderFile(file);
    currentFileLabel.textContent = path;
    // A fast file switch can finish before the loading placeholder gets a
    // layout pass, so explicitly reset position for every ordinary open.
    viewer.scrollTop = viewport?.top ?? 0;
    viewer.scrollLeft = viewport?.left ?? 0;
    refreshOutline(file.kind);
    findButton.disabled = !["markdown", "html", "text", "docx-html", "hwpx", "hwp"].includes(file.kind);
    if (refreshingCurrent) {
      if (findButton.disabled) resetDocumentFind();
      else if (!findPanel.hidden) runFind({ initialIndex: previousFindIndex, scroll: false });
    }
    updateFileHistory(path, previousFile, options);
    return true;
  } catch (err) {
    if (requestId !== fileRequestId) return;
    if (refreshingCurrent && !replacementStarted) {
      markRefreshFailure(path);
      return false;
    }
    currentFile = null;
    currentFileStamp = null;
    showError(friendlyError(err, path));
  } finally {
    if (requestId === fileRequestId) openingFile = false;
  }
}

function updateFileHistory(path, previousFile, options) {
  if (options.replaceHistory) {
    history.replaceState({ file: path }, "");
    return;
  }
  if (!options.pushHistory || history.state?.file === path) return;
  if (previousFile && !history.state?.file) {
    history.replaceState({ file: previousFile }, "");
  }
  history.pushState({ file: path }, "");
}

async function reloadFileIfChanged() {
  if (!currentFile || !currentFileStamp || checkingReload || openingFile) return;
  const requestId = fileRequestId;
  checkingReload = true;
  try {
    const nextStamp = await invoke("file_stamp", { path: currentFile });
    if (requestId !== fileRequestId) return;
    if (
      nextStamp.modified_ms !== currentFileStamp.modified_ms ||
      nextStamp.size !== currentFileStamp.size
    ) {
      const reloadRequestId = fileRequestId + 1;
      const success = await openFile(currentFile, { refreshCurrent: true });
      if (!success || reloadRequestId !== fileRequestId || !currentFile) return;
      highlightInTree(currentFile);
      showToast("파일 변경사항이 있어 다시 불러왔습니다.");
    } else {
      currentFileLabel.textContent = currentFile;
    }
  } catch (err) {
    if (requestId === fileRequestId) markRefreshFailure(currentFile);
  } finally {
    checkingReload = false;
  }
}

function markRefreshFailure(path) {
  // Keep the last successful document and stamp so the next focus can retry.
  // A persistent label distinguishes the displayed copy from current disk data.
  currentFileLabel.textContent = `[이전 내용] ${path}`;
  showToast("파일 갱신 실패: 이전 내용을 유지합니다.");
}

function showToast(message) {
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.remove("show");
  }, 2600);
}

async function openExternalLink(anchor) {
  if (openingFile || !currentFile || !viewer.contains(anchor)) return;
  const requestId = fileRequestId;
  const href = anchor.getAttribute("href")?.trim();
  if (!href) return;
  if (href.startsWith("#")) {
    navigateDocumentFragment(href);
    return;
  }

  // Document HTML can supply arbitrary data-* attributes. Every non-fragment
  // link must use native validation; never pass a document-provided path
  // directly to read_file (which also serves trusted file-picker opens).
  const fragment = linkFragment(href);
  try {
    const result = await invoke("open_external_link", {
      target: href,
      basePath: currentFile,
    });
    // The native response may arrive after another document was selected.
    if (requestId !== fileRequestId) return;
    // 지원 문서로 확인된 로컬 파일은 외부 앱 대신 뷰어 안에서 연다.
    if (result?.action === "view" && result.path) {
      await openFile(result.path, { pushHistory: true });
      if (fileRequestId === requestId + 1 && currentFile === result.path) {
        highlightInTree(result.path);
        if (fragment) navigateDocumentFragment(fragment);
      }
    }
  } catch (err) {
    if (requestId === fileRequestId) showToast(`링크를 열 수 없음: ${err}`);
  }
}

// Resolve only inside the rendered, sanitized document. Do not change
// application URL/history or let a document fragment target the viewer chrome.
function navigateDocumentFragment(href) {
  const fragment = safeDecodeURIComponent(href.slice(1));
  if (!fragment) {
    focusDocumentTarget(viewer);
    viewer.scrollTop = 0;
    viewer.scrollLeft = 0;
    return;
  }
  const named = Array.from(viewer.querySelectorAll("[id],a[name]"));
  let target = named.find(element => element.getAttribute("id") === fragment ||
    (element.tagName === "A" && element.getAttribute("name") === fragment));

  // Marked 14 no longer generates heading IDs. Provide local Markdown
  // heading slugs without mutating sanitized IDs or relying on a CSS selector.
  if (!target && outlineKind === "markdown") {
    const used = new Set(named.flatMap(element =>
      [element.getAttribute("id"), element.tagName === "A" && element.getAttribute("name")].filter(Boolean)));
    const nextSuffix = new Map();
    for (const { heading, label } of outlineEntries) {
      if (heading.getAttribute("id")) continue;
      const base = label.toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\-\s]/gu, "").replace(/\s+/g, "-");
      if (!base) continue;
      let slug = base;
      let suffix = nextSuffix.get(base) || 1;
      while (used.has(slug)) slug = `${base}-${suffix++}`;
      nextSuffix.set(base, suffix);
      used.add(slug);
      if (slug === fragment) { target = heading; break; }
    }
  }
  if (!target || !viewer.contains(target)) {
    showToast("문서 안에서 해당 위치를 찾을 수 없습니다.");
    return;
  }
  revealDocumentTarget(target);
  focusDocumentTarget(target);
  target.scrollIntoView({ block: "start", inline: "nearest" });
}

function firstDetailsSummary(details) {
  for (const child of details.children) {
    if (child.tagName === "SUMMARY") return child;
  }
  return null;
}

// A closed details can still report layout rectangles for undisplayed
// descendants (including direct text). Only its first summary remains
// visible; nested closed disclosures must satisfy every ancestor.
function isHiddenByDetails(node) {
  let child = node;
  for (let parent = child.parentElement; parent && parent !== viewer; child = parent, parent = parent.parentElement) {
    if (parent.tagName === "DETAILS" && !parent.open && child !== firstDetailsSummary(parent)) return true;
  }
  return false;
}

// Native fragment navigation reveals collapsed details automatically, but
// our sanitized local navigation uses focus/scroll instead of changing URL.
// Open only details containing the requested target (outside their visible
// first summary), from the outside in before measuring or focusing it.
function revealDocumentTarget(target) {
  const closed = [];
  let child = target;
  for (let parent = child.parentElement; parent && parent !== viewer; child = parent, parent = parent.parentElement) {
    if (parent.tagName !== "DETAILS" || parent.open) continue;
    const summary = firstDetailsSummary(parent);
    if (child !== summary) closed.push(parent);
  }
  for (let i = closed.length - 1; i >= 0; i--) closed[i].open = true;
}

function focusDocumentTarget(target) {
  if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
  target.focus?.({ preventScroll: true });
}

function linkFragment(href) {
  const index = href.indexOf("#");
  return index < 0 ? "" : href.slice(index);
}

function normalizeViewerLinks() {
  viewer.querySelectorAll("a[href]").forEach((anchor) => {
    const rawHref = anchor.getAttribute("href")?.trim();
    // Do not retain a document-supplied internal routing hint.
    delete anchor.dataset.localPath;
    if (!rawHref || rawHref.startsWith("#")) return;

    // Classify the literal href, not anchor.href resolved against the
    // application's origin: a bare website/email is not a local document.
    const localPath = localPathFromHref(rawHref);
    if (localPath) {
      setLinkHref(anchor, fileUrl(localPath) + linkFragment(rawHref));
      return;
    }

    if (looksLikeEmail(rawHref)) {
      setLinkHref(anchor, `mailto:${rawHref}`);
      return;
    }

    if (rawHref.startsWith("//")) {
      setLinkHref(anchor, `https:${rawHref}`);
      return;
    }

    if (!hasUriScheme(rawHref) && looksLikeWebUrl(rawHref)) {
      setLinkHref(anchor, `https://${rawHref}`);
    }
  });
}

function localPathFromHref(href) {
  // Strip literal URL delimiters before percent-decoding, so a filename
  // containing encoded '#' remains a filename, not a heading fragment.
  const pathPart = href.split(/[?#]/, 1)[0];
  if (!pathPart) return null;
  const local = pathPart.match(/^https?:\/\/tauri\.localhost\/(.*)$/i);
  if (local) return joinWithCurrentDir(safeDecodeURIComponent(local[1]).replace(/\//g, "\\"));
  if (/^[A-Za-z]:[\\/]/.test(pathPart)) return safeDecodeURIComponent(pathPart).replace(/\//g, "\\");
  if (hasUriScheme(pathPart) || pathPart.startsWith("//")) return null;
  if (!currentFile || looksLikeEmail(href)) return null;
  const decodedHref = safeDecodeURIComponent(pathPart);
  if (isViewerFile(decodedHref)) return joinWithCurrentDir(decodedHref.replace(/\//g, "\\"));
  if (looksLikeWebUrl(href)) return null;
  return joinWithCurrentDir(decodedHref.replace(/\//g, "\\"));
}

function setLinkHref(anchor, href) {
  anchor.setAttribute("href", href);
  anchor.href = href;
}

function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function joinWithCurrentDir(path) {
  if (/^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\")) return path;
  const dir = currentFile.replace(/[\\/][^\\/]*$/, "");
  return `${dir}\\${path}`;
}

function fileUrl(path) {
  const normalized = path.replace(/\\/g, "/");
  if (/^[A-Za-z]:\//.test(normalized)) {
    const drive = normalized.slice(0, 2);
    const rest = normalized.slice(3).split("/").map(encodeURIComponent).join("/");
    return `file:///${drive}/${rest}`;
  }
  return `file://${normalized.split("/").map(encodeURIComponent).join("/")}`;
}

function isViewerFile(path) {
  return /\.(md|markdown|html?|txt|docx|hwp|hwpx)$/i.test(path);
}

function hasUriScheme(value) {
  return /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value);
}

function looksLikeEmail(value) {
  return !/[\s/]/.test(value) && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value);
}

function looksLikeWebUrl(value) {
  if (/[\s\\@]/.test(value)) return false;
  const host = value.split(/[/?#]/)[0];
  return host.startsWith("www.") || /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(host);
}

function friendlyError(err, path) {
  const msg = String(err);
  if (/Corrupted zip|End of data reached/i.test(msg)) {
    return `이 파일은 컨테이너가 손상되어 열 수 없습니다. (원본이 손상되었거나 전송 중 잘려진 가능성)\n파일: ${path}`;
  }
  if (/password|encrypted/i.test(msg)) {
    return `비밀번호로 보호된 문서는 지원되지 않습니다.\n파일: ${path}`;
  }
  if (/deflate|압축 해제 실패|Section 스트림/i.test(msg)) {
    return `이 .hwp 파일은 마이두 뷰어의 현재 hwp 파서로는 본문을 추출하지 못하는 변형입니다. 한컴오피스에서 열거나, .hwpx 로 변환 후 다시 시도해 주세요. (개인 보유 hwp 일부에서 발생 — v0.3 에서 다른 hwp 파서로 도전 예정입니다.)\n\n파일: ${path}`;
  }
  if (/Unsupported file/i.test(msg)) {
    return `지원하지 않는 확장자입니다.\n파일: ${path}`;
  }
  return `파일을 열 수 없음: ${msg}`;
}

function renderFile(file) {
  viewer.classList.remove("empty", "plain");
  const { kind, content } = file;

  if (kind === "markdown") {
    const html = marked.parse(content);
    viewer.innerHTML = DOMPurify.sanitize(html, { ADD_ATTR: ["target"] });
    normalizeViewerLinks();
    renderMermaidBlocks();
    return;
  }
  if (kind === "html") {
    viewer.innerHTML = DOMPurify.sanitize(content, {
      ADD_ATTR: ["target"],
      FORBID_TAGS: ["script", "iframe", "object", "embed", "link"],
      FORBID_ATTR: ["onerror", "onload", "onclick"],
    });
    normalizeViewerLinks();
    return;
  }
  if (kind === "text") {
    viewer.classList.add("plain");
    viewer.innerHTML = "";
    const pre = document.createElement("pre");
    pre.textContent = content;
    viewer.appendChild(pre);
    return;
  }
  if (kind === "docx-html") {
    viewer.innerHTML = DOMPurify.sanitize(content);
    normalizeViewerLinks();
    return;
  }
  if (kind === "hwpx") {
    // hwpx는 표준 포맷 — 원본 서식(색·배경·이미지·폰트)을 풀로 살린다.
    // 본문 영역은 항상 라이트(흰 배경 + 어두운 글자)로 강제해 hwpx 안 색이
    // 다크 셸과 충돌하지 않게 한다 (워드/한컴/구글닥스 패턴).
    const sanitized = DOMPurify.sanitize(content, {
      ADD_ATTR: ["target"],
      FORBID_TAGS: ["script", "iframe", "object", "embed", "link"],
      FORBID_ATTR: ["onerror", "onload", "onclick"],
    });
    const tmp = document.createElement("div");
    tmp.innerHTML = sanitized;

    // hwpx 가 만드는 빈 단락/빈 셀/빈 행 정리 (시각적 공백 누적 방지) —
    // 색이나 인라인 스타일은 건드리지 않는다.
    const hasContent = (el) =>
      !!el.textContent.trim() || !!el.querySelector("img");
    tmp.querySelectorAll("p").forEach((p) => {
      if (!hasContent(p)) p.remove();
    });
    tmp.querySelectorAll("tr").forEach((tr) => {
      const cells = Array.from(tr.children);
      if (cells.length > 0 && cells.every((c) => !hasContent(c))) {
        tr.remove();
      }
    });
    tmp.querySelectorAll("td, th").forEach((c) => {
      if (!hasContent(c)) c.innerHTML = "&nbsp;";
    });

    // hwpx 본문 컨테이너로 감싸 라이트 배경 영역으로 명확히 격리
    viewer.innerHTML = `<div class="hwpx-doc">${tmp.innerHTML}</div>`;
    normalizeViewerLinks();
    return;
  }
  if (kind === "hwp") {
    // hwp 구형: Rust 텍스트 추출 결과를 모노스페이스로 (서식 v0.3에서 보강)
    viewer.classList.add("plain");
    viewer.innerHTML = "";
    const pre = document.createElement("pre");
    pre.textContent = content;
    viewer.appendChild(pre);
    return;
  }
  showError(`알 수 없는 포맷: ${kind}`);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function renderMermaidBlocks() {
  if (!window.mermaid) return;
  const blocks = viewer.querySelectorAll("pre > code.language-mermaid");
  if (!blocks.length) return;

  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: mermaidTheme(),
  });

  for (const code of blocks) {
    const container = document.createElement("div");
    container.className = "mermaid";
    container.textContent = code.textContent;
    code.parentElement.replaceWith(container);
  }

  try {
    await mermaid.run({ nodes: viewer.querySelectorAll(".mermaid") });
  } catch (err) {
    console.error("Mermaid 렌더링 실패:", err);
  }
}

function baseName(p) {
  return p.replace(/\\/g, "/").split("/").pop();
}

function showError(msg) {
  clearOutline();
  resetDocumentFind();
  viewer.classList.remove("empty", "plain");
  viewer.innerHTML = `<div class="error">${escapeHtml(msg)}</div>`;
}

function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function highlightInTree(path) {
  for (const li of tree.querySelectorAll("li")) {
    if (li.dataset.path === path) {
      markActive(li);
      li.scrollIntoView({ block: "nearest" });
      break;
    }
  }
}

async function loadHome({ fallbackToDrives = false } = {}) {
  const requestId = ++directoryRequestId;
  try {
    const home = await invoke("home_dir");
    if (requestId !== directoryRequestId) return;
    if (home) await loadDir(home);
    else if (fallbackToDrives) await loadDrives();
    else showSidebarError("홈 폴더를 확인할 수 없습니다.");
  } catch (err) {
    if (requestId === directoryRequestId) showSidebarError(`홈 폴더를 확인할 수 없음: ${err}`);
  }
}

async function openSidebarWithDefault() {
  // 사이드바 열릴 때 기본 진입점 — 홈
  if (!currentDir) await loadHome({ fallbackToDrives: true });
}

// 헤더 버튼 — 사이드바 토글
$("#btn-toggle-sidebar").addEventListener("click", async () => {
  const closed = document.body.classList.toggle("no-sidebar");
  if (!closed) await openSidebarWithDefault();
});

// 사이드바 내부 버튼
$("#btn-home").addEventListener("click", () => loadHome());

$("#btn-drives").addEventListener("click", () => loadDrives());

$("#btn-up").addEventListener("click", async () => {
  if (!currentDir) return;
  const directory = currentDir;
  const requestId = ++directoryRequestId;
  try {
    const parent = await invoke("parent_dir", { path: directory });
    if (requestId !== directoryRequestId) return;
    if (parent && parent !== directory) await loadDir(parent);
    else await loadDrives();
  } catch (err) {
    if (requestId === directoryRequestId) showSidebarError(`상위 폴더를 확인할 수 없음: ${err}`);
  }
});

// 사이드바 리사이즈 핸들
const MIN_W = 160;
const MAX_W = 600;
const savedW = parseInt(localStorage.getItem("sidebar-w") || "", 10);
if (savedW >= MIN_W && savedW <= MAX_W) {
  document.documentElement.style.setProperty("--sidebar-w", `${savedW}px`);
}
{
  const handle = $("#resize-handle");
  let dragging = false;
  handle.addEventListener("mousedown", (e) => {
    e.preventDefault();
    dragging = true;
    handle.classList.add("dragging");
    document.body.classList.add("resizing");
  });
  document.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    const w = Math.min(MAX_W, Math.max(MIN_W, e.clientX));
    document.documentElement.style.setProperty("--sidebar-w", `${w}px`);
  });
  document.addEventListener("mouseup", () => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove("dragging");
    document.body.classList.remove("resizing");
    const w = parseInt(
      getComputedStyle(document.documentElement).getPropertyValue("--sidebar-w"),
      10,
    );
    if (w >= MIN_W && w <= MAX_W) localStorage.setItem("sidebar-w", String(w));
  });
}

// 테마 토글
function currentTheme() {
  if (document.body.classList.contains("theme-dark")) return "dark";
  if (document.body.classList.contains("theme-light")) return "light";
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}
function mermaidTheme() {
  return currentTheme() === "dark" ? "dark" : "default";
}
function applyTheme(theme) {
  document.body.classList.remove("theme-light", "theme-dark");
  if (theme === "light") document.body.classList.add("theme-light");
  else if (theme === "dark") document.body.classList.add("theme-dark");
  $("#btn-theme").textContent = currentTheme() === "dark" ? "☀️" : "🌙";
}
applyTheme(localStorage.getItem("theme"));
$("#btn-theme").addEventListener("click", () => {
  const next = currentTheme() === "dark" ? "light" : "dark";
  localStorage.setItem("theme", next);
  applyTheme(next);
});

function handleViewerLinkOpen(e) {
  if (e.button !== 0) return;
  const anchor = e.target.closest("a[href]");
  if (!anchor || !viewer.contains(anchor)) return;
  e.preventDefault();
  openExternalLink(anchor);
}

viewer.addEventListener("click", handleViewerLinkOpen);
viewer.addEventListener("contextmenu", (e) => {
  const anchor = e.target.closest("a[href]");
  if (!anchor || !viewer.contains(anchor)) {
    hideLinkMenu();
    return;
  }
  e.preventDefault();
  contextLink = anchor;
  showLinkMenu(e.clientX, e.clientY);
});

linkMenuOpen.addEventListener("click", () => {
  if (contextLink) openExternalLink(contextLink);
  hideLinkMenu();
});

linkMenuCopy.addEventListener("click", async () => {
  if (!contextLink) return;
  await navigator.clipboard.writeText(contextLink.href);
  hideLinkMenu();
  showToast("링크를 복사했습니다.");
});

document.addEventListener("click", (e) => {
  if (!linkMenu.hidden && !linkMenu.contains(e.target)) hideLinkMenu();
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") hideLinkMenu();
});

// 문서 확대/축소: 탐색기와 도구 모음 크기는 유지한다.
const MIN_ZOOM = 50;
const MAX_ZOOM = 200;
const ZOOM_STEP = 10;
let documentZoom = 100;
function applyDocumentZoom(value, persist = true) {
  documentZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
  viewer.style.zoom = String(documentZoom / 100);
  const reset = $("#btn-zoom-reset");
  reset.textContent = `${documentZoom}%`;
  reset.ariaLabel = `현재 문서 크기 ${documentZoom}%, 원래 크기로 재설정`;
  $("#btn-zoom-out").disabled = documentZoom === MIN_ZOOM;
  $("#btn-zoom-in").disabled = documentZoom === MAX_ZOOM;
  if (persist) {
    try { localStorage.setItem("document-zoom", String(documentZoom)); }
    catch { /* 저장 불가 시에도 현재 확대/축소는 유지한다. */ }
  }
}
function restoreDocumentZoom() {
  let saved = 100;
  try {
    const value = Number(localStorage.getItem("document-zoom"));
    if (Number.isInteger(value) && value >= MIN_ZOOM && value <= MAX_ZOOM && value % ZOOM_STEP === 0) {
      saved = value;
    }
  } catch { /* 초기화 기본값 유지 */ }
  applyDocumentZoom(saved, false);
}
restoreDocumentZoom();
$("#btn-zoom-out").addEventListener("click", () => applyDocumentZoom(documentZoom - ZOOM_STEP));
$("#btn-zoom-in").addEventListener("click", () => applyDocumentZoom(documentZoom + ZOOM_STEP));
$("#btn-zoom-reset").addEventListener("click", () => applyDocumentZoom(100));

// Some WebViews expose keyCode 229 when the IME consumes a key even
// without isComposing. Do not turn a candidate-selection key into navigation.
function composingKey(e) {
  return e.isComposing || e.keyCode === 229 || (findComposing && e.target === findInput);
}
// 키바인딩
document.addEventListener("keydown", (e) => {
  if (e.defaultPrevented || composingKey(e)) return;
  const ctrl = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (!e.altKey && ((ctrl && key === "g") || (!ctrl && key === "f3"))) {
    if (repeatFind(e.shiftKey ? -1 : 1)) e.preventDefault();
    return;
  }
  if (!ctrl) return;
  if (!e.altKey && key === "f") {
    if (!findButton.disabled && !openingFile) {
      e.preventDefault();
      openFind();
    }
  } else if (!e.altKey && (e.key === "+" || e.key === "=")) {
    e.preventDefault();
    applyDocumentZoom(documentZoom + ZOOM_STEP);
  } else if (!e.altKey && e.key === "-") {
    e.preventDefault();
    applyDocumentZoom(documentZoom - ZOOM_STEP);
  } else if (!e.altKey && e.key === "0") {
    e.preventDefault();
    applyDocumentZoom(100);
  } else if (e.key.toLowerCase() === "b") {
    e.preventDefault();
    $("#btn-toggle-sidebar").click();
  }
});

// Find uses ranges in the existing, sanitized document. It never wraps or
// rewrites rendered HTML, and does not search the surrounding application UI.
function supportsRangeHighlights() {
  return typeof CSS !== "undefined" && CSS.highlights && typeof Highlight === "function";
}
function clearAllFindHighlights() {
  if (typeof CSS !== "undefined" && CSS.highlights) CSS.highlights.delete("mydoo-find-all");
}
function updateAllFindHighlights() {
  clearAllFindHighlights();
  if (!supportsRangeHighlights() || !findHighlightAll.checked || findPanel.hidden || !findMatches.length) return;
  CSS.highlights.set("mydoo-find-all", new Highlight(...findMatches));
  // Keep the current result above the other matches even if the user
  // turns on Highlight All after navigating. Do not change the range,
  // current index or scrolling on this visual-only toggle.
  const current = CSS.highlights.get("mydoo-find");
  if (current) {
    CSS.highlights.delete("mydoo-find");
    CSS.highlights.set("mydoo-find", current);
  }
}
function clearFindHighlight() {
  if (typeof CSS !== "undefined" && CSS.highlights) CSS.highlights.delete("mydoo-find");
  if (findSelection) {
    const selection = window.getSelection?.();
    if (selection?.rangeCount) {
      const selected = selection.getRangeAt(0);
      if (selected.startContainer === findSelection.startContainer &&
          selected.startOffset === findSelection.startOffset &&
          selected.endContainer === findSelection.endContainer &&
          selected.endOffset === findSelection.endOffset) selection.removeAllRanges();
    }
    findSelection = null;
  }
}
function clearFindMatches() {
  clearFindHighlight();
  clearAllFindHighlights();
  findMatches = [];
  findIndex = -1;
  findCapped = false;
  findPrev.disabled = findNext.disabled = true;
  findStatus.textContent = "";
}
function findOptions() {
  return {
    query: findInput.value.trim(),
    matchCase: !!findMatchCase.checked,
    wholeWord: !!findWholeWord.checked,
  };
}
// Media queries and responsive container layouts can change which text
// is visible. Watch only the open search; coalesce a resize drag into
// one rescan after the viewport settles, with no idle polling.
function currentFindLayout() {
  return [window.innerWidth, window.innerHeight, window.devicePixelRatio,
    viewer.clientWidth, viewer.clientHeight].join(":");
}
function cancelFindLayoutRefresh() {
  if (findLayoutTimer !== null) clearTimeout(findLayoutTimer);
  findLayoutTimer = null;
}
function scheduleFindLayoutRefresh() {
  if (findPanel.hidden || findButton.disabled || !findInput.value.trim()) return;
  // Avoid reading clientWidth/clientHeight during a resize drag: it
  // can force layout on every event. Measure once after the debounce.
  cancelFindLayoutRefresh();
  const request = fileRequestId;
  findLayoutTimer = setTimeout(() => {
    findLayoutTimer = null;
    if (request !== fileRequestId || findPanel.hidden || findButton.disabled ||
        !findInput.value.trim() || currentFindLayout() === findLayoutSize) return;
    runFind({ initialIndex: findIndex, scroll: false, preferredRange: findMatches[findIndex] });
  }, 120);
}
function closeFind(restoreFocus = false, clearQuery = false) {
  findComposing = false;
  committedFindValue = null;
  cancelFindLayoutRefresh();
  if (outlinePanel.hidden) findLayoutObserver?.disconnect();
  findLayoutSize = null;
  if (clearQuery) closedFind = null;
  else if (!findPanel.hidden) {
    // Keep only the ordinal and query/options, never a DOM range after close.
    closedFind = findIndex >= 0 ? { ...findOptions(), index: findIndex } : null;
  }
  clearFindMatches();
  findPanel.hidden = true;
  findButton.setAttribute("aria-expanded", "false");
  if (clearQuery) findInput.value = "";
  if (restoreFocus && !findButton.disabled) findButton.focus();
}
function resetDocumentFind() {
  closeFind(false, true);
  findButton.disabled = true;
}
function openFind({ direction = 0, focus = true } = {}) {
  if (findButton.disabled || openingFile) return;
  const wasHidden = findPanel.hidden;
  findPanel.hidden = false;
  findButton.setAttribute("aria-expanded", "true");
  if (wasHidden) {
    lastOpenedReaderPanel = findPanel;
    findLayoutObserver?.observe(viewer);
  }
  if (focus) {
    findInput.focus();
    findInput.select?.();
  }
  // Ctrl+F while already open is just a focus action. Input/options and
  // document refresh have their own search paths; do not discard the range.
  if (!wasHidden) return;
  const options = findOptions();
  if (!options.query) return;
  const remembered = closedFind && closedFind.query === options.query &&
    closedFind.matchCase === options.matchCase && closedFind.wholeWord === options.wholeWord;
  if (remembered && direction) {
    // Rebuild ranges once and clamp the retained ordinal on a changed
    // document before stepping. Only the final result scrolls.
    runFind({ initialIndex: closedFind.index, scroll: false });
    if (findMatches.length) showFindMatch(findIndex + direction);
  } else {
    runFind({ initialIndex: remembered ? closedFind.index : direction < 0 ? FIND_LIMIT - 1 : 0 });
  }
}
function repeatFind(direction) {
  if (findButton.disabled || openingFile || !findInput.value.trim()) return false;
  if (findPanel.hidden) openFind({ direction, focus: false });
  else if (findMatches.length) showFindMatch(findIndex + direction);
  return true;
}
const hiddenFindSelector = "[hidden],script,style,template,svg,.mermaid";
function visibleTextNode(node, layoutProbe) {
  const parent = node.parentElement;
  if (!parent || !node.data || (layoutProbe.checkExcluded && parent.closest(hiddenFindSelector))) return false;
  // Ordinary elements use their existing layout box. A display:contents
  // wrapper has no box of its own, but its text can still occupy layout.
  if (parent.getClientRects().length > 0) {
    const style = getComputedStyle(parent);
    layoutProbe.display = style.display;
    return style.visibility === "visible";
  }
  // When supported, reject a hidden containing box before probing text.
  // A boxless ancestor may itself be display:contents, so keep walking it.
  let ancestor = parent.parentElement;
  while (ancestor && ancestor !== viewer && typeof ancestor.checkVisibility === "function" && !ancestor.checkVisibility()) {
    if (getComputedStyle(ancestor).display !== "contents") return false;
    ancestor = ancestor.parentElement;
  }
  const style = getComputedStyle(parent);
  if (style.display !== "contents" || style.visibility !== "visible") return false;
  layoutProbe.display = style.display;
  const range = layoutProbe.range ??= document.createRange();
  range.selectNodeContents(node);
  return range.getClientRects().length > 0;
}
// Search phrases follow rendered block boundaries, not tag names: a DIV
// made inline/contents does not break a phrase, whereas a block SPAN does.
// Cache only the current scan's nearest layout boundary per element.
function isFindBlockDisplay(display) {
  if (display === "inline" || display === "contents") return false;
  return display === "block" || display === "flow-root" || display === "flex" ||
    display === "grid" || display === "list-item" || display === "table" ||
    display.startsWith("table-") || display.startsWith("block ") ||
    (display.endsWith("list-item") && !display.startsWith("inline"));
}
function findTextBlock(parent, probe) {
  let block = probe.blocks.get(parent);
  if (block) return block;
  if (isFindBlockDisplay(probe.display)) {
    probe.blocks.set(parent, parent);
    return parent;
  }
  let element = parent.parentElement;
  while (element && element !== viewer) {
    const known = probe.blocks.get(element);
    if (known) { block = known; break; }
    if (isFindBlockDisplay(getComputedStyle(element).display)) {
      block = element;
      probe.blocks.set(element, element);
      break;
    }
    element = element.parentElement;
  }
  block ||= viewer;
  probe.blocks.set(parent, block);
  return block;
}
function layoutLineBreak(node, checkDetails, checkExcluded) {
  // visibility:hidden still occupies layout and separates the lines;
  // hidden/display:none or a collapsed disclosure does not.
  if ((checkExcluded && node.closest(hiddenFindSelector)) || (checkDetails && isHiddenByDetails(node))) return false;
  // Default checkVisibility ignores visibility:hidden, just as required for
  // a real layout break, and avoids fetching the rectangle when available.
  return typeof node.checkVisibility === "function" ? node.checkVisibility() : node.getClientRects().length > 0;
}
// A word constituent includes Unicode letters, marks, numbers, connector
// punctuation and join controls. Inspect whole code points, not UTF-16
// halves, so non-BMP letters and combining marks are not mistaken for gaps.
const findWordCharacter = /[\p{L}\p{M}\p{N}\p{Pc}\u200c\u200d]/u;
function isFindWordCharacterAt(text, index) {
  if (index < 0 || index >= text.length) return false;
  const unit = text.charCodeAt(index);
  if (index > 0 && unit >= 0xdc00 && unit <= 0xdfff) {
    const previous = text.charCodeAt(index - 1);
    if (previous >= 0xd800 && previous <= 0xdbff) index--;
  }
  return findWordCharacter.test(String.fromCodePoint(text.codePointAt(index)));
}
function runFind({ initialIndex = 0, scroll = true, preferredRange = null } = {}) {
  if (findComposing) return;
  cancelFindLayoutRefresh();
  clearFindMatches();
  if (findButton.disabled || findPanel.hidden) return;
  findLayoutSize = currentFindLayout();
  const query = findInput.value.trim();
  if (!query) { findStatus.textContent = "검색어를 입력하세요."; return; }
  if (query.length > 200) { findStatus.textContent = "검색어는 최대 200자입니다."; return; }
  const escaped = Array.from(query, ch => "\\^$.*+?()[]{}|".includes(ch) ? "\\" + ch : ch).join("");
  const pattern = new RegExp(escaped, findMatchCase.checked ? "gu" : "giu");
  const wholeWord = findWholeWord.checked;
  // Ordinary documents need no per-node disclosure ancestor walk.
  const checkDetails = viewer.querySelector("details:not([open])") !== null;
  const visible = checkDetails
    ? (node, probe) => !isHiddenByDetails(node) && visibleTextNode(node, probe)
    : visibleTextNode;
  // Avoid an ancestor selector search for every text node/break when
  // the document contains none of the excluded element types.
  const checkExcluded = viewer.closest(hiddenFindSelector) !== null ||
    viewer.querySelector(hiddenFindSelector) !== null;
  const layoutProbe = {range: null, checkExcluded, display: "", blocks: new WeakMap()};
  // A disclosure changes the visible match order but not the document.
  // Snapshot the current range endpoints once; compare against the
  // already-calculated text offsets while rebuilding matches.
  const preferredStart = preferredRange?.startContainer;
  const preferredStartOffset = preferredRange?.startOffset;
  const preferredEnd = preferredRange?.endContainer;
  const preferredEndOffset = preferredRange?.endOffset;
  let preferredIndex = -1;
  let block = null;
  let parts = [], segments = [], length = 0;
  const scanBlock = () => {
    if (!segments.length) return;
    const text = parts.join("");
    pattern.lastIndex = 0;
    let match, startIndex = 0, endIndex = 0;
    while ((match = pattern.exec(text))) {
      const start = match.index, end = start + match[0].length;
      if (wholeWord &&
          (isFindWordCharacterAt(text, start - 1) || isFindWordCharacterAt(text, end))) {
        // A rejected occurrence must not hide an overlapping valid one.
        pattern.lastIndex = start + (text.codePointAt(start) > 0xffff ? 2 : 1);
        continue;
      }
      if (findMatches.length === FIND_LIMIT) { findCapped = true; break; }
      while (startIndex + 1 < segments.length && start >= segments[startIndex].end) startIndex++;
      endIndex = Math.max(endIndex, startIndex);
      while (endIndex + 1 < segments.length && end > segments[endIndex].end) endIndex++;
      const first = segments[startIndex], last = segments[endIndex];
      const startOffset = start - first.start, endOffset = end - last.start;
      if (first.node === preferredStart && startOffset === preferredStartOffset &&
          last.node === preferredEnd && endOffset === preferredEndOffset) {
        preferredIndex = findMatches.length;
      }
      const range = document.createRange();
      range.setStart(first.node, startOffset);
      range.setEnd(last.node, endOffset);
      findMatches.push(range);
    }
    parts = []; segments = []; length = 0;
  };
  const walker = document.createTreeWalker(viewer, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node && !findCapped; node = walker.nextNode()) {
    if (node.nodeType === 1) {
      if (node.tagName === "BR" && layoutLineBreak(node, checkDetails, checkExcluded)) { scanBlock(); block = null; }
      continue;
    }
    if (!visible(node, layoutProbe)) continue;
    const nextBlock = findTextBlock(node.parentElement, layoutProbe);
    if (nextBlock !== block) { scanBlock(); block = nextBlock; }
    if (findCapped) break;
    segments.push({node, start:length, end:length + node.data.length});
    length += node.data.length;
    parts.push(node.data);
  }
  if (!findCapped) scanBlock();
  if (!findMatches.length) { findStatus.textContent = "일치 항목 없음"; return; }
  findPrev.disabled = findNext.disabled = false;
  updateAllFindHighlights();
  // If the old match is no longer visible, retain the clamped ordinal
  // fallback. Ordinary input and document replacement have no preferred range.
  showFindMatch(preferredIndex >= 0 ? preferredIndex :
    Math.max(0, Math.min(initialIndex, findMatches.length - 1)), { scroll });
}
function showFindMatch(index, { scroll = true } = {}) {
  if (!findMatches.length) return;
  clearFindHighlight();
  findIndex = (index + findMatches.length) % findMatches.length;
  const range = findMatches[findIndex];
  if (supportsRangeHighlights()) {
    const current = new Highlight(range);
    current.priority = 1;
    CSS.highlights.set("mydoo-find", current);
  } else {
    const selection = window.getSelection?.();
    if (selection) { selection.removeAllRanges(); selection.addRange(range); findSelection = range; }
  }
  findStatus.textContent = `${findIndex + 1} / ${findMatches.length}${findCapped ? "+" : ""}`;
  if (!scroll) return;
  const rect = range.getBoundingClientRect(), bounds = viewer.getBoundingClientRect();
  // Scroll the document, not the search field or outside application chrome.
  const zoom = documentZoom / 100;
  viewer.scrollBy({
    top: rect.top < bounds.top || rect.bottom > bounds.bottom ? (rect.top - bounds.top - 16) / zoom : 0,
    left: rect.left < bounds.left || rect.right > bounds.right ? (rect.left - bounds.left - 16) / zoom : 0,
    behavior:"auto",
  });
}

resetDocumentFind();
if (typeof ResizeObserver === "function") {
  findLayoutObserver = new ResizeObserver(() => { scheduleFindLayoutRefresh(); scheduleOutlineLocation(); });
}
window.addEventListener("resize", () => { scheduleFindLayoutRefresh(); scheduleOutlineLocation(); });
findHighlightAll.disabled = !supportsRangeHighlights();
if (findHighlightAll.disabled) findHighlightAll.title = "이 환경에서는 전체 강조를 지원하지 않습니다.";
findHighlightAll.addEventListener("change", updateAllFindHighlights);
findButton.addEventListener("click", () => findPanel.hidden ? openFind() : closeFind(true));
// IME preedit (for example Korean, Chinese and Japanese) is transient.
// Keep the existing result and avoid a DOM walk on every partial syllable.
findInput.addEventListener("compositionstart", () => {
  findComposing = true;
  committedFindValue = null;
});
findInput.addEventListener("compositionend", () => {
  if (!findComposing) return;
  findComposing = false;
  committedFindValue = findInput.value;
  runFind();
});
findInput.addEventListener("input", e => {
  if (findComposing || e?.isComposing) return;
  // Depending on the engine, commit may also dispatch an input event
  // with the same value. Search only once for that committed text.
  const repeatedCommit = committedFindValue === findInput.value;
  committedFindValue = null;
  if (!repeatedCommit) runFind();
});
findMatchCase.addEventListener("change", runFind);
findWholeWord.addEventListener("change", runFind);
// HTML details can change which text is visible without replacing the
// document. Keep current results accurate without making focus a rescan.
viewer.addEventListener("toggle", e => {
  if (e.target.tagName !== "DETAILS") return;
  scheduleOutlineLocation();
  if (!findPanel.hidden && !findButton.disabled) {
    runFind({ initialIndex: findIndex, scroll: false, preferredRange: findMatches[findIndex] });
  }
}, true);
findInput.addEventListener("keydown", e => {
  if (e.key === "Enter" && !e.defaultPrevented && !findComposing && !composingKey(e)) { e.preventDefault(); showFindMatch(findIndex + (e.shiftKey ? -1 : 1)); }
});
findPrev.addEventListener("click", () => showFindMatch(findIndex - 1));
findNext.addEventListener("click", () => showFindMatch(findIndex + 1));
$("#find-close").addEventListener("click", () => closeFind(true));

// Build a local document outline from the sanitized, displayed headings.
function closeOutline(restoreFocus = false) {
  if (outlineLocationTimer !== null) clearTimeout(outlineLocationTimer);
  outlineLocationTimer = null;
  outlineItems = null;
  outlineCurrentItem = null;
  if (findPanel.hidden) findLayoutObserver?.disconnect();
  outlinePanel.hidden = true;
  outlinePanel.textContent = "";
  outlineButton.setAttribute("aria-expanded", "false");
  if (restoreFocus && !outlineButton.disabled) outlineButton.focus();
}

function clearOutline() {
  outlineEntries = [];
  outlineKind = null;
  outlineButton.disabled = true;
  closeOutline();
}

function refreshOutline(kind) {
  clearOutline();
  outlineKind = kind;
  for (const heading of viewer.querySelectorAll("h1,h2,h3,h4,h5,h6")) {
    const label = heading.textContent.trim().replace(/\s+/g, " ");
    if (!label) continue;
    outlineEntries.push({ heading, label, level: Number(heading.tagName.slice(1)) });
  }
  outlineButton.disabled = outlineEntries.length === 0;
}

// Identify the reading location before the outline changes the viewer's
// layout. Choose the nearest heading at/above the top of the document pane.
function currentOutlineHeading() {
  const top = viewer.getBoundingClientRect().top + 16;
  const checkDetails = viewer.querySelector("details:not([open])") !== null;
  let first = null, current = null;
  for (const { heading } of outlineEntries) {
    if ((checkDetails && isHiddenByDetails(heading)) || !heading.getClientRects().length || getComputedStyle(heading).visibility !== "visible") continue;
    if (!first) first = heading;
    if (heading.getBoundingClientRect().top <= top) current = heading;
  }
  return current || first;
}

// Keep the location marker accurate when readers scroll or reflow an
// open document. Coalesce a scroll/resize burst into one geometry scan;
// do not poll, rebuild buttons, move keyboard focus or scroll the panel.
function scheduleOutlineLocation() {
  if (outlinePanel.hidden || !outlineItems) return;
  if (outlineLocationTimer !== null) clearTimeout(outlineLocationTimer);
  const items = outlineItems;
  outlineLocationTimer = setTimeout(() => {
    outlineLocationTimer = null;
    if (outlinePanel.hidden || outlineItems !== items) return;
    const current = items.get(currentOutlineHeading()) || null;
    if (current === outlineCurrentItem) return;
    outlineCurrentItem?.removeAttribute("aria-current");
    current?.setAttribute("aria-current", "location");
    outlineCurrentItem = current;
  }, 80);
}

function toggleOutline() {
  if (!outlinePanel.hidden) {
    closeOutline(true);
    return;
  }
  if (outlineButton.disabled) return;
  const currentHeading = currentOutlineHeading();
  outlineItems = new Map();
  let currentItem = null;
  for (const { heading, label, level } of outlineEntries) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "outline-entry";
    item.textContent = label;
    item.title = label;
    item.style.paddingInlineStart = `${8 + (level - 1) * 12}px`;
    if (heading === currentHeading) {
      item.setAttribute("aria-current", "location");
      currentItem = item;
    }
    item.addEventListener("click", () => {
      // The heading must belong to the currently displayed document, even
      // while a same-file refresh is pending or has failed.
      if (outlinePanel.hidden || !viewer.contains(heading)) return;
      // A chosen location enters the document's keyboard reading order.
      // Unlike dismissing the outline, it must not strand focus in chrome.
      closeOutline();
      revealDocumentTarget(heading);
      focusDocumentTarget(heading);
      if (document.activeElement !== heading && !outlineButton.disabled) outlineButton.focus();
      heading.scrollIntoView({ block: "start", inline: "nearest" });
    });
    outlineItems.set(heading, item);
    outlinePanel.appendChild(item);
  }
  outlineCurrentItem = currentItem;
  outlinePanel.hidden = false;
  findLayoutObserver?.observe(viewer);
  lastOpenedReaderPanel = outlinePanel;
  outlineButton.setAttribute("aria-expanded", "true");
  (currentItem || outlinePanel.children[0])?.focus();
}

clearOutline();
outlineButton.addEventListener("click", toggleOutline);
viewer.addEventListener("scroll", scheduleOutlineLocation, { passive: true });
// Native buttons remain in the Tab order; the optional list navigation
// shortcuts move focus only, leaving activation to Enter/Space. Use
// sibling pointers rather than enumerating a potentially long outline.
outlinePanel.addEventListener("keydown", e => {
  if (outlinePanel.hidden || e.defaultPrevented || e.isComposing ||
      e.ctrlKey || e.metaKey || e.altKey || e.shiftKey ||
      e.target?.parentElement !== outlinePanel) return;
  const item = e.target;
  let next;
  switch (e.key) {
    case "ArrowDown": next = item.nextElementSibling || item; break;
    case "ArrowUp": next = item.previousElementSibling || item; break;
    case "Home": next = outlinePanel.firstElementChild; break;
    case "End": next = outlinePanel.lastElementChild; break;
    default: return;
  }
  e.preventDefault();
  next?.focus();
});

// Search and outline can be open together. Dismiss only the focused
// panel (or the last opened one when focus is elsewhere), preserving the
// other panel's query, highlights and navigation state.
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || e.defaultPrevented || composingKey(e) ||
      (findPanel.hidden && outlinePanel.hidden)) return;
  const target = e.target;
  const inFind = !findPanel.hidden && target &&
    (target === findButton || findPanel.contains(target));
  const inOutline = !outlinePanel.hidden && target &&
    (target === outlineButton || outlinePanel.contains(target));
  e.preventDefault();
  if (inFind || (!findPanel.hidden && !inOutline &&
      (outlinePanel.hidden || lastOpenedReaderPanel === findPanel))) {
    closeFind(true);
  } else {
    closeOutline(true);
  }
});

function showLinkMenu(x, y) {
  linkMenu.hidden = false;
  const rect = linkMenu.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - rect.width - 8);
  const top = Math.min(y, window.innerHeight - rect.height - 8);
  linkMenu.style.left = `${Math.max(8, left)}px`;
  linkMenu.style.top = `${Math.max(8, top)}px`;
}

function hideLinkMenu() {
  linkMenu.hidden = true;
  contextLink = null;
}

window.addEventListener("focus", reloadFileIfChanged);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) reloadFileIfChanged();
});
window.addEventListener("popstate", async (e) => {
  const path = e.state?.file;
  if (!path || (!openingFile && path === currentFile)) return;
  const requestId = fileRequestId + 1;
  await openFile(path);
  if (requestId === fileRequestId && currentFile === path) highlightInTree(path);
});

// 시작: 더블클릭으로 들어온 파일을 탐색기와 별개로 연다. 상위 폴더
// 확인에 실패하거나 시간이 걸려도 문서 열기를 막지 않는다.
(async () => {
  const initialFileRequest = fileRequestId;
  const initialDirectoryRequest = directoryRequestId;
  let initial;
  try {
    initial = await invoke("initial_file");
  } catch (err) {
    if (initialFileRequest === fileRequestId) showToast(`시작 파일을 확인할 수 없음: ${err}`);
    return;
  }
  if (!initial || initialFileRequest !== fileRequestId) return;
  document.body.classList.remove("no-sidebar");
  const openingRequest = fileRequestId + 1;
  const documentReady = openFile(initial, { replaceHistory: true });
  const explorerReady = (async () => {
    if (initialDirectoryRequest !== directoryRequestId) return;
    const requestId = ++directoryRequestId;
    try {
      const parent = await invoke("parent_dir", { path: initial });
      if (requestId !== directoryRequestId || openingRequest !== fileRequestId) return;
      if (parent) await loadDir(parent);
    } catch (err) {
      if (requestId === directoryRequestId && openingRequest === fileRequestId) {
        showSidebarError(`상위 폴더를 확인할 수 없음: ${err}`);
      }
    }
  })();
  await Promise.all([documentReady, explorerReady]);
  if (openingRequest === fileRequestId && currentFile === initial) highlightInTree(initial);
})();
