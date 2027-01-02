const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { test } = require("node:test");
const path = require("node:path");

const source = process.env.MYDOO_TEST_SOURCE
  ? process.env.MYDOO_TEST_SOURCE
  : fs.readFileSync(path.join(__dirname, "../src/main.js"), "utf8");

function harness(initialStorage = {}, {rangeHighlights = true, initialFile = null} = {}) {
  const saved = new Map(Object.entries(initialStorage));
  const historyWrites = [];
  const calls = [];
  const highlights = new Map();
  const documentHandlers = new Map();
  const windowHandlers = new Map();
  const pending = new Map();
  const timers = new Map();
  let timerId = 0, resizeCallback = null;
  const nodes = new Map();
  function element(tagName = "") {
    return {
      tagName: tagName.toUpperCase(), dataset: {}, style: { zoom: "" },
      disabled: false, hidden: false, children: [], headings: [], links: [], attributes: {},
      classList: { add() {}, remove() {}, contains() { return false; } },
      addEventListener(type, handler) { this[type] = handler; },
      querySelectorAll(selector) {
        if (selector === "h1,h2,h3,h4,h5,h6") return this.headings;
        if (selector === "a[href]") return this.links;
        if (selector === "[id],a[name]") return this.headings.filter(el => el.getAttribute("id") || el.getAttribute("name"));
        return [];
      },
      querySelector(selector) {
        if (selector === "details:not([open])") return this.disclosures?.find(item => !item.open) ?? null;
        if (selector.startsWith("[hidden]")) return this.searchNodes?.find(node =>
          node.nodeType === 3 ? node.parentElement?.closest(selector) : node.closest?.(selector)
        ) ?? null;
        return this.querySelectorAll(selector)[0] ?? null;
      },
      closest() { return null; },
      contains(item) { return this.headings.includes(item) || !item?.tagName; },
      setAttribute(name, value) { this.attributes[name] = value; },
      getAttribute(name) { return this.attributes[name] ?? null; },
      removeAttribute(name) { delete this.attributes[name]; },
      hasAttribute(name) { return Object.hasOwn(this.attributes, name); },
      focus() { this.focused = true; document.activeElement = this; },
      select() {},
      getBoundingClientRect() { return {top:0,bottom:600,left:0,right:800}; },
      getClientRects() { return [{}]; },
      scrollBy(options) { this.lastScroll = options; },
      scrollIntoView(options) { this.scrolled = options; },
      get textContent() {
        return (this._text || "") + this.children.map(child => child.textContent).join("");
      },
      set textContent(value) { this.writes = (this.writes || 0) + 1; this._text = value; this.children = []; this.headings = []; if (!this.deferScrollLayout) this.scrollTop = this.scrollLeft = 0; },
      set innerHTML(value) {
        this.textContent = value;
        // Synthetic fixture headings only; native rendering remains a separate check.
        for (const match of value.matchAll(/<h([1-6])>([^<]*)<\/h\1>/gi)) {
          const heading = element("h" + match[1]);
          heading.textContent = match[2];
          this.headings.push(heading);
        }
      },
      appendChild(child) { this.children.push(child); }
    };
  }
  const document = {
    querySelector(key) { if (!nodes.has(key)) nodes.set(key, element()); return nodes.get(key); },
    createElement: element,
    createTreeWalker(root) { root.findWalks=(root.findWalks||0)+1; let index=0; return {nextNode:()=>root.searchNodes?.[index++] || null}; },
    createRange() { return {
      setStart(node, offset) { this.startContainer=node; this.startOffset=offset; },
      setEnd(node, offset) { this.endContainer=node; this.endOffset=offset; },
      selectNodeContents(node) { this.probedNode=node; },
      getClientRects() { return this.probedNode?.hasTextRects === false ? [] : [{}]; },
      getBoundingClientRect() { return {top:700,bottom:720,left:0,right:100}; },
    }; },
    addEventListener(type, handler) {
      if (!documentHandlers.has(type)) documentHandlers.set(type, []);
      documentHandlers.get(type).push(handler);
    }, body: element()
  };
  const context = vm.createContext({
    document, window: {
      __TAURI__: { core: { invoke(command, args = {}) {
        calls.push({ command, args });
        if (command === "initial_file") return Promise.resolve(initialFile);
        return new Promise((resolve, reject) => pending.set(command + ":" + args.path, { resolve, reject }));
      } } },
      addEventListener(type, handler) { windowHandlers.set(type, handler); }, matchMedia() { return { matches: false }; }
    },
    marked: { setOptions() {}, parse(value) { return value; } },
    localStorage: { getItem(key) { return saved.get(key) ?? null; },
      setItem(key, value) { saved.set(key, value); } },
    history: { state: null, replaceState(value) { this.state = value; historyWrites.push(value.file); }, pushState(value) { this.state = value; historyWrites.push(value.file); } },
    Uint8Array, atob,
    setTimeout(callback, delay) { const id = ++timerId; timers.set(id, {callback, delay}); return id; },
    clearTimeout(id) { timers.delete(id); },
    ResizeObserver: class {
      constructor(callback) { this.callback = callback; }
      observe() { resizeCallback = this.callback; }
      disconnect() { resizeCallback = null; }
    },
    NodeFilter:{SHOW_TEXT:4,SHOW_ELEMENT:1},
    CSS:rangeHighlights ? {highlights} : undefined,
    Highlight:rangeHighlights ? class { constructor(...ranges){this.range=ranges[0];this.ranges=ranges;} } : undefined,
    getComputedStyle:element=>({visibility:element.computedVisibility ?? "visible",display:element.computedDisplay ?? (["SPAN","B","EM","A"].includes(element.tagName) ? "inline" : "block")}),
    mammoth: { convertToHtml() { return new Promise((resolve, reject) => pending.set("docx", { resolve, reject })); } },
    DOMPurify: { sanitize(value) { return value; } },
  });
  vm.runInContext(source, context);
  return { context, pending, read: () => document.querySelector("#viewer").textContent,
    open: (name, options = {}) => vm.runInContext("openFile(" + JSON.stringify(name) + "," + JSON.stringify(options) + ")", context),
    link: (href, dataset = {}) => { context.testAnchor = { dataset, getAttribute: () => href }; return vm.runInContext("openExternalLink(testAnchor)", context); },
    normalize: (raw, resolved, dataset = {}) => {
      const anchor = { dataset, href: resolved, getAttribute: () => raw,
        setAttribute(_name, value) { this.link = value; } };
      document.querySelector("#viewer").links = [anchor];
      vm.runInContext("normalizeViewerLinks()", context);
      document.querySelector("#viewer").links = [];
      return anchor;
    },
    calls,
    activeElement: () => document.activeElement,
    resize(width, height = 600, observer = false) {
      context.window.innerWidth = width; context.window.innerHeight = height;
      const viewer = document.querySelector("#viewer");
      viewer.clientWidth = width; viewer.clientHeight = height;
      if (observer) resizeCallback?.([]);
      else windowHandlers.get("resize")?.();
    },
    flushResize() {
      for (const [id, timer] of [...timers]) if (timer.delay === 120) { timers.delete(id); timer.callback(); }
    },
    pendingResize: () => [...timers.values()].filter(timer => timer.delay === 120).length,
    flushOutline() {
      for (const [id, timer] of [...timers]) if (timer.delay === 80) { timers.delete(id); timer.callback(); }
    },
    pendingOutline: () => [...timers.values()].filter(timer => timer.delay === 80).length,
    textGroups(groups) {
      const nodes=[];
      for(const group of groups){
        const block=element("p");
        block.parentElement=document.querySelector("#viewer");
        for(const value of group){
          if(value===null){
            const br=element("br");
            br.nodeType=1;
            br.parentElement=block;
            br.closest=()=>null;
            nodes.push(br);
            continue;
          }
          const text=typeof value==="string"?value:value.text;
          const parent=element("span");
          parent.parentElement=block;
          parent.closest=selector=>selector.includes("[hidden]")?(value.hidden?parent:null):block;
          nodes.push({nodeType:3,data:text,parentElement:parent});
        }
      }
      document.querySelector("#viewer").searchNodes=nodes;
      return nodes;
    },
    highlight:()=>highlights.get("mydoo-find")?.range,
    allHighlights:()=>highlights.get("mydoo-find-all"),
    historyWrites,
    pop: file => windowHandlers.get("popstate")({ state: { file } }),
    current: () => vm.runInContext("currentFile", context),
    reload: () => vm.runInContext("reloadFileIfChanged()", context),
    directory: name => vm.runInContext("loadDir(" + JSON.stringify(name) + ")", context),
    drives: () => vm.runInContext("loadDrives()", context),
    currentDir: () => vm.runInContext("currentDir", context),
    sidebarPath: () => document.querySelector("#sidebar-path").textContent,
    click: id => document.querySelector(id).click(),
    node: id => document.querySelector(id),
    saved,
    key(key, options = {}) {
      const event = { key, ctrlKey: true, defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; }, ...options };
      for (const handler of documentHandlers.get("keydown") ?? []) handler(event);
      return event.defaultPrevented;
    } };
}
const text = content => ({ kind: "text", content, stamp: { modified_ms: 1, size: 1 } });
test("late reads cannot overwrite the more recently selected document", async () => {
  const h = harness();
  const a = h.open("a.txt");
  const b = h.open("b.txt");
  h.pending.get("read_file:b.txt").resolve(text("B"));
  await b;
  h.pending.get("read_file:a.txt").resolve(text("A"));
  await a;
  assert.equal(h.read(), "B");
  assert.equal(h.current(), "b.txt");
});
test("late read failures cannot replace a newer document with an error", async () => {
  const h = harness();
  const a = h.open("a.txt");
  const b = h.open("b.txt");
  h.pending.get("read_file:b.txt").resolve(text("B"));
  await b;
  h.pending.get("read_file:a.txt").reject(new Error("old failure"));
  await a;
  assert.equal(h.read(), "B");
  assert.equal(h.current(), "b.txt");
});
test("late DOCX conversion cannot replace a newer document", async () => {
  const h = harness();
  const a = h.open("a.docx");
  h.pending.get("read_file:a.docx").resolve({ ...text(""), kind: "docx" });
  await new Promise(setImmediate);
  const b = h.open("b.txt");
  h.pending.get("read_file:b.txt").resolve(text("B"));
  await b;
  h.pending.get("docx").resolve({ value: "A" });
  await a;
  await Promise.resolve();
  assert.equal(h.read(), "B");
  assert.equal(h.current(), "b.txt");
});
test("a focus-triggered stamp lookup cannot re-open an older file", async () => {
  const h = harness();
  const a = h.open("a.txt");
  h.pending.get("read_file:a.txt").resolve(text("A"));
  await a;
  const reload = h.reload();
  const b = h.open("b.txt");
  h.pending.get("read_file:b.txt").resolve(text("B"));
  await b;
  h.pending.get("file_stamp:a.txt").resolve({ modified_ms: 2, size: 1 });
  await reload;
  assert.equal(h.read(), "B");
  assert.equal(h.current(), "b.txt");
});
test("focus while another file is opening does not check the previous document", async () => {
  const h = harness();
  const a = h.open("a.txt");
  h.pending.get("read_file:a.txt").resolve(text("A"));
  await a;
  const b = h.open("b.txt");
  await h.reload();
  assert.equal(h.pending.has("file_stamp:a.txt"), false);
  h.pending.get("read_file:b.txt").resolve(text("B"));
  await b;
  assert.equal(h.read(), "B");
});

test("late folder listings cannot replace a newer folder selection", async () => {
  const h = harness();
  const a = h.directory("old");
  const b = h.directory("new");
  h.pending.get("list_dir:new").resolve([]);
  await b;
  h.pending.get("list_dir:old").resolve([]);
  await a;
  assert.equal(h.currentDir(), "new");
  assert.equal(h.sidebarPath(), "new");
});
test("late folder failure cannot overwrite the current document", async () => {
  const h = harness();
  const doc = h.open("b.txt");
  h.pending.get("read_file:b.txt").resolve(text("B"));
  await doc;
  const a = h.directory("old");
  const b = h.directory("new");
  h.pending.get("list_dir:new").resolve([]);
  await b;
  h.pending.get("list_dir:old").reject(new Error("old failure"));
  await a;
  assert.equal(h.read(), "B");
  assert.equal(h.currentDir(), "new");
});
test("late drive list cannot replace a newer folder selection", async () => {
  const h = harness();
  const a = h.drives();
  const b = h.directory("new");
  h.pending.get("list_dir:new").resolve([]);
  await b;
  h.pending.get("list_drives:undefined").resolve([]);
  await a;
  assert.equal(h.currentDir(), "new");
  assert.equal(h.sidebarPath(), "new");
});
test("late home lookup cannot override a newer folder selection", async () => {
  const h = harness();
  const a = h.click("#btn-home");
  const b = h.directory("new");
  h.pending.get("list_dir:new").resolve([]);
  await b;
  h.pending.get("home_dir:undefined").resolve("old-home");
  await a;
  assert.equal(h.pending.has("list_dir:old-home"), false);
  assert.equal(h.currentDir(), "new");
});
test("late parent lookup cannot override a newer folder selection", async () => {
  const h = harness();
  const first = h.directory("old-child");
  h.pending.get("list_dir:old-child").resolve([]);
  await first;
  const a = h.click("#btn-up");
  const b = h.directory("new");
  h.pending.get("list_dir:new").resolve([]);
  await b;
  h.pending.get("parent_dir:old-child").resolve("old-parent");
  await a;
  assert.equal(h.pending.has("list_dir:old-parent"), false);
  assert.equal(h.currentDir(), "new");
});
test("newer drive selection wins against a late folder listing", async () => {
  const h = harness();
  const a = h.directory("old");
  const b = h.drives();
  h.pending.get("list_drives:undefined").resolve([]);
  await b;
  h.pending.get("list_dir:old").resolve([]);
  await a;
  assert.equal(h.currentDir(), null);
  assert.equal(h.sidebarPath(), "내 PC");
});
test("late drive failure is ignored after a successful folder selection", async () => {
  const h = harness();
  const doc = h.open("b.txt");
  h.pending.get("read_file:b.txt").resolve(text("B"));
  await doc;
  const a = h.drives();
  const b = h.directory("new");
  h.pending.get("list_dir:new").resolve([]);
  await b;
  h.pending.get("list_drives:undefined").reject(new Error("old failure"));
  await a;
  assert.equal(h.read(), "B");
  assert.equal(h.currentDir(), "new");
});

test("zoom buttons change only the document, update status and save the level", async () => {
  const h = harness();
  assert.equal(h.node("#btn-zoom-reset").textContent, "100%");
  h.click("#btn-zoom-in");
  assert.equal(h.node("#viewer").style.zoom, "1.1");
  assert.equal(h.node("#btn-zoom-reset").textContent, "110%");
  assert.equal(h.saved.get("document-zoom"), "110");
  assert.equal(h.node("#sidebar").style.zoom, "");
  const a = h.open("a.txt");
  h.pending.get("read_file:a.txt").resolve(text("A"));
  await a;
  assert.equal(h.node("#viewer").style.zoom, "1.1");
  h.click("#btn-zoom-out");
  assert.equal(h.node("#viewer").style.zoom, "1");
});
test("document zoom restores valid settings and bounds repeated keyboard/button actions", () => {
  const h = harness({ "document-zoom": "190" });
  assert.equal(h.node("#viewer").style.zoom, "1.9");
  assert.equal(h.key("+"), true);
  assert.equal(h.node("#viewer").style.zoom, "2");
  assert.equal(h.node("#btn-zoom-in").disabled, true);
  h.click("#btn-zoom-in");
  assert.equal(h.saved.get("document-zoom"), "200");
  for (let i = 0; i < 25; i++) assert.equal(h.key("-"), true);
  assert.equal(h.node("#viewer").style.zoom, "0.5");
  assert.equal(h.node("#btn-zoom-out").disabled, true);
  assert.equal(h.key("0"), true);
  assert.equal(h.node("#viewer").style.zoom, "1");
  assert.equal(h.node("#btn-zoom-in").disabled, false);
  assert.equal(h.node("#btn-zoom-out").disabled, false);
});
test("invalid persisted values fall back safely and the reset control restores 100%", () => {
  for (const invalid of ["0", "210", "NaN", "125", "100foo", "Infinity", ""]) {
    const h = harness({ "document-zoom": invalid });
    assert.equal(h.node("#btn-zoom-reset").textContent, "100%");
    assert.equal(h.node("#viewer").style.zoom, "1");
  }
  const h = harness({ "document-zoom": "80" });
  h.click("#btn-zoom-reset");
  assert.equal(h.saved.get("document-zoom"), "100");
  assert.equal(h.node("#viewer").style.zoom, "1");
});
test("zoom ignores unmodified and unrelated shortcuts but handles Ctrl equals and Meta minus", () => {
  const h = harness();
  assert.equal(h.key("+", { ctrlKey: false }), false);
  assert.equal(h.key("0", { altKey: true }), false);
  assert.equal(h.key("f"), false);
  assert.equal(h.key("="), true);
  assert.equal(h.node("#viewer").style.zoom, "1.1");
  assert.equal(h.key("-", { ctrlKey: false, metaKey: true }), true);
  assert.equal(h.node("#viewer").style.zoom, "1");
});

test("switching to a new document removes old content while its read is pending", async () => {
  const h = harness();
  const a = h.open("old.txt");
  h.pending.get("read_file:old.txt").resolve(text("OLD"));
  await a;
  const b = h.open("new.txt");
  assert.notEqual(h.read(), "OLD");
  h.pending.get("read_file:new.txt").resolve(text("NEW"));
  await b;
  assert.equal(h.read(), "NEW");
});

test("DOCX conversion remains pending until content is ready and does not enter history early", async () => {
  const h = harness();
  const a = h.open("old.txt", { pushHistory: true });
  h.pending.get("read_file:old.txt").resolve(text("OLD"));
  await a;
  const b = h.open("new.docx", { pushHistory: true });
  h.pending.get("read_file:new.docx").resolve({ ...text(""), kind: "docx" });
  await new Promise(setImmediate);
  assert.deepEqual(h.historyWrites, ["old.txt"]);
  assert.notEqual(h.read(), "OLD");
  await h.reload();
  assert.equal(h.pending.has("file_stamp:new.docx"), false);
  h.pending.get("docx").resolve({ value: "NEW DOC" });
  await b;
  assert.equal(h.read(), "NEW DOC");
  assert.deepEqual(h.historyWrites, ["old.txt", "new.docx"]);
});

test("a delayed native local link cannot replace a more recently selected document", async () => {
  const h = harness();
  const a = h.open("old.txt");
  h.pending.get("read_file:old.txt").resolve(text("OLD"));
  await a;
  const link = h.link("relative.txt");
  const b = h.open("new.txt");
  h.pending.get("read_file:new.txt").resolve(text("NEW"));
  await b;
  h.pending.get("open_external_link:undefined").resolve({ action: "view", path: "relative.txt" });
  await new Promise(setImmediate);
  const stale = h.pending.get("read_file:relative.txt");
  if (stale) stale.resolve(text("STALE"));
  await link;
  assert.equal(h.read(), "NEW");
  assert.equal(h.current(), "new.txt");
});

test("history back during an unfinished new read supersedes that read", async () => {
  const h = harness();
  const a = h.open("old.txt");
  h.pending.get("read_file:old.txt").resolve(text("OLD"));
  await a;
  const oldRead = h.pending.get("read_file:old.txt");
  const b = h.open("new.txt");
  const back = h.pop("old.txt");
  const nextRead = h.pending.get("read_file:old.txt");
  assert.notEqual(nextRead, oldRead);
  nextRead.resolve(text("OLD AGAIN"));
  await back;
  h.pending.get("read_file:new.txt").resolve(text("NEW"));
  await b;
  assert.equal(h.read(), "OLD AGAIN");
  assert.equal(h.current(), "old.txt");
});

test("failed DOCX conversion does not add history or leave a loaded document", async () => {
  const h = harness();
  const a = h.open("old.txt", { pushHistory: true });
  h.pending.get("read_file:old.txt").resolve(text("OLD"));
  await a;
  const b = h.open("broken.docx", { pushHistory: true });
  h.pending.get("read_file:broken.docx").resolve({ ...text(""), kind: "docx" });
  await new Promise(setImmediate);
  h.pending.get("docx").reject(new Error("synthetic conversion failure"));
  await b;
  await new Promise(setImmediate);
  assert.deepEqual(h.historyWrites, ["old.txt"]);
  assert.match(h.read(), /docx 변환 실패/);
  assert.equal(h.current(), null);
});


const html = content => ({ ...text(content), kind: "html" });
test("document outline lists real nonempty headings in order and navigates duplicate labels independently", async () => {
  const h = harness();
  const button = h.node("#btn-outline");
  assert.equal(button.disabled, true);
  const open = h.open("test.html");
  h.pending.get("read_file:test.html").resolve(html(
    "<h1>Start</h1><h2>Repeated</h2><h3> </h3><h2>Repeated</h2>"
  ));
  await open;
  assert.equal(button.disabled, false);
  const panel = h.node("#document-outline");
  assert.equal(panel.hidden, true);
  h.click("#btn-outline");
  assert.equal(panel.hidden, false);
  assert.equal(button.attributes["aria-expanded"], "true");
  assert.deepEqual(panel.children.map(item => item.textContent), ["Start", "Repeated", "Repeated"]);
  assert.notEqual(panel.children[0].style.paddingInlineStart, panel.children[1].style.paddingInlineStart);
  const headings = h.node("#viewer").headings;
  panel.children[2].click();
  assert.equal(headings[3].scrolled.block, "start");
  assert.equal(headings[1].scrolled, undefined);
  assert.equal(panel.hidden, true);
  assert.equal(button.attributes["aria-expanded"], "false");
});

test("document changes and errors discard old outline callbacks and headings", async () => {
  const h = harness();
  const a = h.open("a.html");
  h.pending.get("read_file:a.html").resolve(html("<h1>Old</h1>"));
  await a;
  h.click("#btn-outline");
  const panel = h.node("#document-outline");
  const oldButton = panel.children[0];
  const oldHeading = h.node("#viewer").headings[0];
  const b = h.open("b.txt");
  assert.equal(panel.hidden, true);
  assert.equal(h.node("#btn-outline").disabled, true);
  assert.equal(panel.children.length, 0);
  oldButton.click();
  assert.equal(oldHeading.scrolled, undefined);
  h.pending.get("read_file:b.txt").resolve(text("No headings"));
  await b;
  assert.equal(h.node("#btn-outline").disabled, true);
  const c = h.open("c.html");
  h.pending.get("read_file:c.html").resolve(html("<h1>New</h1>"));
  await c;
  h.click("#btn-outline");
  assert.deepEqual(panel.children.map(item => item.textContent), ["New"]);
  const d = h.open("broken.html");
  h.pending.get("read_file:broken.html").reject(new Error("synthetic"));
  await d;
  assert.equal(h.node("#btn-outline").disabled, true);
  assert.equal(panel.children.length, 0);
});

test("outline Escape closes the panel and returns focus without native access", async () => {
  const h = harness();
  const a = h.open("test.html");
  h.pending.get("read_file:test.html").resolve(html("<h1>Heading</h1>"));
  await a;
  const pendingCount = h.pending.size;
  h.click("#btn-outline");
  assert.equal(h.node("#document-outline").hidden, false);
  h.key("Escape", { ctrlKey: false });
  assert.equal(h.node("#document-outline").hidden, true);
  assert.equal(h.node("#btn-outline").focused, true);
  assert.equal(h.pending.size, pendingCount);
});

test("late HTML load cannot replace the current document outline", async () => {
  const h = harness();
  const old = h.open("old.html");
  const recent = h.open("recent.html");
  h.pending.get("read_file:recent.html").resolve(html("<h2>Current</h2>"));
  await recent;
  h.pending.get("read_file:old.html").resolve(html("<h1>Stale</h1>"));
  await old;
  h.click("#btn-outline");
  assert.deepEqual(h.node("#document-outline").children.map(item => item.textContent), ["Current"]);
});

test("outline controls exist outside the document viewer and start disabled and hidden", () => {
  const page = fs.readFileSync(path.join(__dirname, "../src/index.html"), "utf8");
  assert.match(page, /<button id="btn-outline"[^>]*aria-controls="document-outline"[^>]*aria-expanded="false"[^>]*disabled/);
  assert.match(page, /<nav id="document-outline"[^>]*hidden><\/nav>\s*<article id="viewer"/);
});

test("document pointer interactions remain enabled except while resizing", () => {
  const css = fs.readFileSync(path.join(__dirname, "../src/styles.css"), "utf8");
  assert.doesNotMatch(css, /(?:^|\})\s*#viewer\s*\{[^}]*pointer-events:\s*none/m);
  assert.match(css, /body\.resizing #viewer\s*\{[^}]*pointer-events:\s*none/);
});

test("local fragment links scroll and focus a sanitized document target without native access", async () => {
  const h = harness();
  const opened = h.open("fixture.html");
  h.pending.get("read_file:fixture.html").resolve(html("<h1>첫 제목</h1><h2>목표</h2>"));
  await opened;
  const target = h.node("#viewer").headings[1];
  target.setAttribute("id", "두 번째");
  const before = h.pending.size;
  await h.link("#%EB%91%90%20%EB%B2%88%EC%A7%B8");
  assert.equal(target.scrolled.block, "start");
  assert.equal(target.focused, true);
  assert.equal(target.attributes.tabindex, "-1");
  assert.equal(h.pending.size, before);
  assert.deepEqual(h.historyWrites, []);
});

test("Markdown fragment headings resolve case-normalized Unicode slugs and duplicate suffixes", async () => {
  const h = harness();
  const opened = h.open("fixture.md");
  h.pending.get("read_file:fixture.md").resolve({ ...text("<h1>제목 One!</h1><h2>제목 One!</h2>"), kind: "markdown" });
  await opened;
  const headings = h.node("#viewer").headings;
  await h.link("#%EC%A0%9C%EB%AA%A9-one-1");
  assert.equal(headings[1].scrolled.block, "start");
  assert.equal(headings[0].scrolled, undefined);
  await h.link("#%EC%A0%9C%EB%AA%A9-one");
  assert.equal(headings[0].scrolled.block, "start");
});

test("empty fragment returns to document top and missing fragments never invoke native routing", async () => {
  const h = harness();
  const opened = h.open("fixture.html");
  h.pending.get("read_file:fixture.html").resolve(html("<h2>Local</h2>"));
  await opened;
  const viewer = h.node("#viewer");
  viewer.scrollTop = 225;
  const before = h.pending.size;
  await h.link("#");
  assert.equal(viewer.scrollTop, 0);
  await h.link("#outside-viewer");
  assert.match(h.node("#toast").textContent, /문서/);
  assert.equal(h.pending.size, before);
});

test("Markdown fragments do not retain previous document headings", async () => {
  const h = harness();
  const a = h.open("a.md");
  h.pending.get("read_file:a.md").resolve({ ...text("<h1>Old</h1>"), kind: "markdown" });
  await a;
  const prior = h.node("#viewer").headings[0];
  const b = h.open("b.html");
  h.pending.get("read_file:b.html").resolve(html("<h2>New</h2>"));
  await b;
  await h.link("#old");
  assert.equal(prior.scrolled, undefined);
  assert.match(h.node("#toast").textContent, /문서/);
});

test("explicit sanitized IDs take precedence over Markdown generated heading slugs", async () => {
  const h = harness();
  const opened = h.open("fixture.md");
  h.pending.get("read_file:fixture.md").resolve({ ...text("<h1>Section</h1><h2>Explicit</h2>"), kind: "markdown" });
  await opened;
  const headings = h.node("#viewer").headings;
  headings[1].setAttribute("id", "section");
  await h.link("#section");
  assert.equal(headings[1].scrolled.block, "start");
  assert.equal(headings[0].scrolled, undefined);
  await h.link("#section-1");
  assert.equal(headings[0].scrolled.block, "start");
});

test("malformed percent escape in a local fragment fails locally", async () => {
  const h = harness();
  const opened = h.open("fixture.html");
  h.pending.get("read_file:fixture.html").resolve(html("<h2>Target</h2>"));
  await opened;
  const before = h.pending.size;
  await h.link("#%invalid");
  assert.match(h.node("#toast").textContent, /문서/);
  assert.equal(h.pending.size, before);
});

test("bare email and website are not mistaken for local paths by resolved Tauri URL", async () => {
  const h = harness();
  const opened = h.open("C:\\docs\\fixture.html");
  h.pending.get("read_file:C:\\docs\\fixture.html").resolve(html("<h1>Fixture</h1>"));
  await opened;
  const email = h.normalize("reader@example.test", "http://tauri.localhost/reader@example.test");
  assert.equal(email.link, "mailto:reader@example.test");
  const web = h.normalize("www.example.test", "http://tauri.localhost/www.example.test");
  assert.equal(web.link, "https://www.example.test");
});

test("local document links preserve literal encoded filename and heading fragment separately", async () => {
  const h = harness();
  const opened = h.open("C:\\docs\\fixture.html");
  h.pending.get("read_file:C:\\docs\\fixture.html").resolve(html("<h1>Fixture</h1>"));
  await opened;
  const a = h.normalize("next%20%23part.md#heading", "http://tauri.localhost/next%20%23part.md#heading");
  assert.equal(a.link, "file:///C:/docs/next%20%23part.md#heading");
});

test("malformed percent escape in a Tauri-local href cannot break document rendering", async () => {
  const h = harness();
  const opened = h.open("C:\\docs\\fixture.html");
  h.pending.get("read_file:C:\\docs\\fixture.html").resolve(html("<h1>Fixture</h1>"));
  await opened;
  assert.doesNotThrow(() => h.normalize("http://tauri.localhost/bad%escape.md", ""));
  assert.equal(h.current(), "C:\\docs\\fixture.html");
});

test("document-supplied local-path data cannot bypass the native link validator", async () => {
  const h = harness();
  const opened = h.open("fixture.html");
  h.pending.get("read_file:fixture.html").resolve(html("<h1>Fixture</h1>"));
  await opened;
  const call = h.link("file:////synthetic.invalid/share/test.md", { localPath: "\\\\synthetic.invalid\\share\\test.md" });
  // No real native command is executed: the harness records invocations only.
  const native = h.pending.get("open_external_link:undefined");
  if (native) native.reject(new Error("network path denied"));
  const bypass = h.pending.get("read_file:\\\\synthetic.invalid\\share\\test.md");
  if (bypass) bypass.resolve(text("unexpected synthetic read"));
  await call;
  assert.ok(native, "native link validation must be used");
  assert.ok(!bypass, "direct document-supplied path read must not occur");
  assert.equal(h.current(), "fixture.html");
});

test("validated local document link applies its heading fragment after rendering", async () => {
  const h = harness();
  const opened = h.open("fixture.html");
  h.pending.get("read_file:fixture.html").resolve(html("<h1>Fixture</h1>"));
  await opened;
  const call = h.link("file:///C:/docs/next.md#next-heading");
  h.pending.get("open_external_link:undefined").resolve({ action: "view", path: "next.md" });
  await new Promise(setImmediate);
  h.pending.get("read_file:next.md").resolve({ ...text("<h2>Next Heading</h2>"), kind: "markdown" });
  await call;
  assert.equal(h.current(), "next.md");
  const heading = h.node("#viewer").headings[0];
  assert.equal(heading.scrolled.block, "start");
  assert.equal(heading.focused, true);
});

test("Ctrl+F searches literal text across inline nodes and navigates matches without altering markup", async () => {
  const h=harness();
  const opened=h.open("fixture.html");
  h.pending.get("read_file:fixture.html").resolve(html("<p>Fixture</p>"));
  await opened;
  const nodes=h.textGroups([["Find ", "한글+"],["find 한글+"]]);
  assert.equal(h.key("f"),true);
  assert.equal(h.node("#find-panel").hidden,false);
  h.node("#find-query").value="FIND 한글+";
  h.node("#find-query").input();
  assert.equal(h.node("#find-status").textContent,"1 / 2");
  assert.equal(h.highlight().startContainer,nodes[0]);
  assert.equal(h.highlight().endContainer,nodes[1]);
  h.click("#find-next");
  assert.equal(h.node("#find-status").textContent,"2 / 2");
  h.click("#find-next");
  assert.equal(h.node("#find-status").textContent,"1 / 2");
  h.click("#find-prev");
  assert.equal(h.node("#find-status").textContent,"2 / 2");
  h.node("#find-query").keydown({key:"Enter",shiftKey:false,preventDefault(){}});
  assert.equal(h.node("#find-status").textContent,"1 / 2");
  h.node("#find-query").keydown({key:"Enter",shiftKey:true,preventDefault(){}});
  assert.equal(h.node("#find-status").textContent,"2 / 2");
  assert.equal(nodes[0].data,"Find ");
});

test("case-sensitive find changes literal matches and restores case-insensitive search", async () => {
  const h=harness();
  const opened=h.open("fixture.html");
  h.pending.get("read_file:fixture.html").resolve(html("<p>Fixture</p>"));
  await opened;
  const nodes=h.textGroups([["Alpha", "+"],["alpha+"],["ALPHA+"]]);
  h.key("f");
  const caseOption=h.node("#find-match-case");
  caseOption.checked=true;
  h.node("#find-query").value="Alpha+";
  h.node("#find-query").input();
  assert.equal(h.node("#find-status").textContent,"1 / 1");
  assert.equal(h.highlight().startContainer,nodes[0]);
  assert.equal(h.highlight().endContainer,nodes[1]);
  caseOption.checked=false;
  caseOption.change();
  assert.equal(h.node("#find-status").textContent,"1 / 3");
  h.click("#find-next");
  assert.equal(h.highlight().startContainer,nodes[2]);
  caseOption.checked=true;
  caseOption.change();
  assert.equal(h.node("#find-status").textContent,"1 / 1");
  assert.equal(h.highlight().startContainer,nodes[0]);
  h.key("Escape",{ctrlKey:false});
  h.key("f");
  assert.equal(h.node("#find-status").textContent,"1 / 1");
  h.node("#find-query").value="aLpHa+";
  h.node("#find-query").input();
  assert.match(h.node("#find-status").textContent,/없음/);
  assert.equal(h.highlight(),undefined);
  assert.equal(h.node("#find-next").disabled,true);
  caseOption.checked=false;
  caseOption.change();
  assert.equal(h.node("#find-status").textContent,"1 / 3");
});

test("whole-word find excludes Unicode letter, mark, number and connector neighbors", async () => {
  const h=harness();
  const opened=h.open("fixture.html");
  h.pending.get("read_file:fixture.html").resolve(html("<p>Fixture</p>"));
  await opened;
  const nodes=h.textGroups([["cat","alog"],["CAT"],["cat_2"],["cat!"],["𐐀cat"],["cat\u0301"],["cat"]]);
  h.key("f");
  h.node("#find-query").value="cat";
  h.node("#find-query").input();
  assert.equal(h.node("#find-status").textContent,"1 / 7");
  const option=h.node("#find-whole-word");
  option.checked=true;
  // Running the same query after checking must skip prefix/embedded words.
  h.node("#find-query").input();
  assert.equal(h.node("#find-status").textContent,"1 / 3");
  assert.equal(h.highlight().startContainer,nodes[2]);
  h.click("#find-next");
  assert.equal(h.highlight().startContainer,nodes[4]);
  h.node("#find-match-case").checked=true;
  h.node("#find-match-case").change();
  assert.equal(h.node("#find-status").textContent,"1 / 2");
  assert.equal(h.highlight().startContainer,nodes[4]);
  option.checked=false;option.change();
  assert.equal(h.node("#find-status").textContent,"1 / 6");
});

test("whole-word find handles Korean inline text and overlapping rejected candidates", async () => {
  const h=harness();
  const opened=h.open("fixture.html");
  h.pending.get("read_file:fixture.html").resolve(html("<p>Fixture</p>"));
  await opened;
  const nodes=h.textGroups([["한","글"],["한글테스트"],["한글."],["앞한글"],["한글_파일"],["xa a a"]]);
  h.key("f");
  const option=h.node("#find-whole-word");
  option.checked=true;
  h.node("#find-query").value="한글";h.node("#find-query").input();
  assert.equal(h.node("#find-status").textContent,"1 / 2");
  assert.equal(h.highlight().startContainer,nodes[0]);
  assert.equal(h.highlight().endContainer,nodes[1]);
  h.node("#find-query").value="a a";h.node("#find-query").input();
  assert.equal(h.node("#find-status").textContent,"1 / 1");
  assert.equal(h.highlight().startOffset,3);
});

test("whole-word match cap counts accepted words, not rejected substrings", async () => {
  const h=harness();
  const opened=h.open("fixture.txt");
  h.pending.get("read_file:fixture.txt").resolve(text("fixture"));
  await opened;
  h.textGroups([["catalog ".repeat(1100)+"cat"]]);
  h.key("f");h.node("#find-query").value="cat";h.node("#find-query").input();
  assert.match(h.node("#find-status").textContent,/1000\+/);
  h.node("#find-whole-word").checked=true;
  h.node("#find-query").input();
  assert.equal(h.node("#find-status").textContent,"1 / 1");
  h.node("#find-highlight-all").checked=true;h.node("#find-highlight-all").change();
  assert.equal(h.allHighlights().ranges.length,1);
});

test("highlight-all search keeps current result distinct and does not rerun on toggle", async () => {
  const h=harness();
  const opened=h.open("fixture.html");
  h.pending.get("read_file:fixture.html").resolve(html("<p>Fixture</p>"));
  await opened;
  const nodes=h.textGroups([["first target"],["target"],["hidden",{text:"target",hidden:true}],["target"]]);
  h.key("f");
  const all=h.node("#find-highlight-all");
  all.checked=true;
  h.node("#find-query").value="target";
  h.node("#find-query").input();
  assert.equal(h.node("#find-status").textContent,"1 / 3");
  const highlighted=h.allHighlights();
  assert.equal(highlighted.ranges.length,3);
  assert.equal(h.highlight().startContainer,nodes[0]);
  h.click("#find-next");
  assert.equal(h.allHighlights(),highlighted);
  assert.equal(h.highlight().startContainer,nodes[1]);
  const current=h.highlight();
  const scroll=h.node("#viewer").lastScroll;
  all.checked=false;all.change();
  assert.equal(h.allHighlights(),undefined);
  assert.equal(h.highlight(),current);
  all.checked=true;all.change();
  assert.equal(h.allHighlights().ranges.length,3);
  assert.equal(h.highlight(),current);
  assert.equal(h.node("#viewer").lastScroll,scroll);
  h.node("#find-query").value="missing";h.node("#find-query").input();
  assert.equal(h.allHighlights(),undefined);
  assert.equal(h.highlight(),undefined);
  h.node("#find-query").value="target";h.node("#find-query").input();
  assert.ok(h.allHighlights());
  h.key("Escape",{ctrlKey:false});
  assert.equal(h.allHighlights(),undefined);
  assert.equal(h.highlight(),undefined);
});

test("highlight-all is disabled if range highlights are unsupported", () => {
  const h=harness({}, {rangeHighlights:false});
  assert.equal(h.node("#find-highlight-all").disabled,true);
});

test("find ignores hidden text and does not join separate blocks or line breaks", async () => {
  const h=harness();
  const opened=h.open("fixture.html");
  h.pending.get("read_file:fixture.html").resolve(html("<p>Fixture</p>"));
  await opened;
  h.textGroups([["foo"],["bar"],["foo",null,"bar"],[{text:"foobar",hidden:true}]]);
  h.key("f");
  h.node("#find-query").value="foobar";
  h.node("#find-query").input();
  assert.match(h.node("#find-status").textContent,/없음/);
  assert.equal(h.highlight(),undefined);
  assert.equal(h.node("#find-next").disabled,true);
});

test("opening a new document clears old find results and closes the toolbar", async () => {
  const h=harness();
  const a=h.open("a.txt");
  h.pending.get("read_file:a.txt").resolve(text("old"));
  await a;h.textGroups([["old"]]);h.key("f");
  h.node("#find-highlight-all").checked=true;
  h.node("#find-query").value="old";h.node("#find-query").input();
  assert.ok(h.highlight());
  assert.ok(h.allHighlights());
  const b=h.open("b.txt");
  assert.equal(h.node("#find-panel").hidden,true);
  assert.equal(h.highlight(),undefined);
  assert.equal(h.allHighlights(),undefined);
  assert.equal(h.node("#find-query").value,"");
  h.pending.get("read_file:b.txt").resolve(text("new"));
  await b;
  assert.equal(h.node("#btn-find").disabled,false);
});

test("find caps retained matches and escape closes without a native action", async () => {
  const h=harness();
  const opened=h.open("fixture.txt");
  h.pending.get("read_file:fixture.txt").resolve(text("fixture"));
  await opened;
  h.textGroups([["a ".repeat(1005)]]);
  const calls=h.calls.length;
  h.key("f");h.node("#find-highlight-all").checked=true;h.node("#find-query").value="a";h.node("#find-query").input();
  assert.match(h.node("#find-status").textContent,/1000\+/);
  assert.equal(h.allHighlights().ranges.length,1000);
  h.key("Escape",{ctrlKey:false});
  assert.equal(h.node("#find-panel").hidden,true);
  assert.equal(h.highlight(),undefined);
  assert.equal(h.allHighlights(),undefined);
  assert.equal(h.calls.length,calls);
});


test("same-document refresh retains rendered content and the latest reading position until replacement succeeds", async () => {
  const h = harness();
  const initial = h.open("fixture.txt", { pushHistory: true });
  h.pending.get("read_file:fixture.txt").resolve(text("OLD"));
  await initial;
  const viewer = h.node("#viewer");
  viewer.scrollTop = 300;
  viewer.scrollLeft = 45;
  const reload = h.reload();
  h.pending.get("file_stamp:fixture.txt").resolve({ modified_ms: 2, size: 2 });
  await new Promise(setImmediate);
  assert.equal(h.read(), "OLD");
  assert.equal(viewer.scrollTop, 300);
  // Reader may continue scrolling while a slow local read is pending.
  viewer.scrollTop = 450;
  viewer.scrollLeft = 70;
  h.pending.get("read_file:fixture.txt").resolve({ ...text("UPDATED"), stamp: { modified_ms: 2, size: 2 } });
  await reload;
  assert.equal(h.read(), "UPDATED");
  assert.equal(viewer.scrollTop, 450);
  assert.equal(viewer.scrollLeft, 70);
  assert.deepEqual(h.historyWrites, ["fixture.txt"]);
});
test("late same-document refresh does not apply its viewport to a new selection", async () => {
  const h = harness();
  const original = h.open("fixture.txt");
  h.pending.get("read_file:fixture.txt").resolve(text("OLD"));
  await original;
  h.node("#viewer").scrollTop = 500;
  const reload = h.reload();
  h.pending.get("file_stamp:fixture.txt").resolve({ modified_ms: 2, size: 2 });
  await new Promise(setImmediate);
  const newer = h.open("new.txt");
  h.pending.get("read_file:new.txt").resolve(text("NEW"));
  await newer;
  h.node("#viewer").scrollTop = 20;
  h.pending.get("read_file:fixture.txt").resolve({ ...text("LATE"), stamp: { modified_ms: 2, size: 2 } });
  await reload;
  assert.equal(h.read(), "NEW");
  assert.equal(h.node("#viewer").scrollTop, 20);
});

test("a new document starts at the top even when browser layout has not yet clamped the old scroll", async () => {
  const h = harness();
  const initial = h.open("fixture.txt");
  h.pending.get("read_file:fixture.txt").resolve(text("OLD"));
  await initial;
  const viewer = h.node("#viewer");
  viewer.deferScrollLayout = true;
  viewer.scrollTop = 420;
  viewer.scrollLeft = 50;
  const newer = h.open("new.txt");
  h.pending.get("read_file:new.txt").resolve(text("NEW"));
  await newer;
  assert.equal(viewer.scrollTop, 0);
  assert.equal(viewer.scrollLeft, 0);
});

test("failed stamp lookup keeps the readable document and marks it stale until a successful check", async () => {
  const h = harness();
  const initial = h.open("fixture.txt", { pushHistory: true });
  h.pending.get("read_file:fixture.txt").resolve(text("OLD"));
  await initial;
  h.node("#viewer").scrollTop = 300;
  const failure = h.reload();
  h.pending.get("file_stamp:fixture.txt").reject(new Error("synthetic locked file"));
  await failure;
  assert.equal(h.read(), "OLD");
  assert.equal(h.current(), "fixture.txt");
  assert.equal(h.node("#viewer").scrollTop, 300);
  assert.equal(h.node("#btn-find").disabled, false);
  assert.match(h.node("#current-file").textContent, /이전 내용/);
  assert.match(h.node("#toast").textContent, /실패/);
  const retry = h.reload();
  h.pending.get("file_stamp:fixture.txt").resolve({modified_ms:1,size:1});
  await retry;
  assert.equal(h.node("#current-file").textContent, "fixture.txt");
  assert.deepEqual(h.historyWrites, ["fixture.txt"]);
});

test("failed refresh read retains the previous file and can retry instead of showing false success", async () => {
  const h = harness();
  const initial = h.open("fixture.txt", { pushHistory: true });
  h.pending.get("read_file:fixture.txt").resolve(text("OLD"));
  await initial;
  h.node("#viewer").scrollTop = 300;
  const failure = h.reload();
  h.pending.get("file_stamp:fixture.txt").resolve({modified_ms:2,size:2});
  await new Promise(setImmediate);
  h.pending.get("read_file:fixture.txt").reject(new Error("synthetic locked file"));
  await failure;
  assert.equal(h.read(), "OLD");
  assert.equal(h.current(), "fixture.txt");
  assert.equal(h.node("#viewer").scrollTop, 300);
  assert.match(h.node("#current-file").textContent, /이전 내용/);
  assert.match(h.node("#toast").textContent, /실패/);
  const retry = h.reload();
  h.pending.get("file_stamp:fixture.txt").resolve({modified_ms:2,size:2});
  await new Promise(setImmediate);
  h.pending.get("read_file:fixture.txt").resolve({...text("NEW"),stamp:{modified_ms:2,size:2}});
  await retry;
  assert.equal(h.read(), "NEW");
  assert.equal(h.node("#current-file").textContent, "fixture.txt");
  assert.match(h.node("#toast").textContent, /다시 불러왔습니다/);
  assert.deepEqual(h.historyWrites, ["fixture.txt"]);
});

test("failed DOCX refresh conversion retains the old outline and document", async () => {
  const h = harness();
  const initial = h.open("fixture.docx");
  h.pending.get("read_file:fixture.docx").resolve({...text(""),kind:"docx"});
  await new Promise(setImmediate);
  h.pending.get("docx").resolve({value:"<h1>OLD</h1>"});
  await initial;
  h.click("#btn-outline");
  const entry = h.node("#document-outline").children[0];
  const heading = h.node("#viewer").headings[0];
  const failure = h.reload();
  h.pending.get("file_stamp:fixture.docx").resolve({modified_ms:2,size:2});
  await new Promise(setImmediate);
  h.pending.get("read_file:fixture.docx").resolve({...text(""),kind:"docx",stamp:{modified_ms:2,size:2}});
  await new Promise(setImmediate);
  h.pending.get("docx").reject(new Error("synthetic incomplete zip"));
  await failure;
  assert.equal(h.read(), "<h1>OLD</h1>");
  assert.equal(h.current(), "fixture.docx");
  assert.match(h.node("#current-file").textContent, /이전 내용/);
  entry.click();
  assert.ok(heading.scrolled);
});

test("late failed refresh does not mark a newer selected file as stale", async () => {
  const h = harness();
  const initial = h.open("old.txt");
  h.pending.get("read_file:old.txt").resolve(text("OLD"));
  await initial;
  const failure = h.reload();
  h.pending.get("file_stamp:old.txt").resolve({modified_ms:2,size:2});
  await new Promise(setImmediate);
  const newer = h.open("new.txt");
  h.pending.get("read_file:new.txt").resolve(text("NEW"));
  await newer;
  h.pending.get("read_file:old.txt").reject(new Error("synthetic obsolete failure"));
  await failure;
  assert.equal(h.read(), "NEW");
  assert.equal(h.node("#current-file").textContent, "new.txt");
  assert.doesNotMatch(h.node("#toast").textContent, /실패/);
});

test("opening outline identifies and focuses the current reading heading rather than the first", async () => {
  const h = harness();
  const opened = h.open("fixture.html");
  h.pending.get("read_file:fixture.html").resolve(html("<h1>First</h1><h2>Current</h2><h2>Next</h2>"));
  await opened;
  const headings = h.node("#viewer").headings;
  for (const [heading, top] of headings.map((heading, i) => [heading, [-800, -20, 500][i]])) {
    heading.getBoundingClientRect = () => ({top});
  }
  h.node("#viewer").scrollTop = 800;
  h.click("#btn-outline");
  const items = h.node("#document-outline").children;
  assert.equal(items[1].attributes["aria-current"], "location");
  assert.equal(items[1].focused, true);
  assert.equal(items[0].attributes["aria-current"], undefined);
  assert.equal(items[2].attributes["aria-current"], undefined);
  assert.equal(h.node("#viewer").scrollTop, 800);
  assert.equal(headings[1].scrolled, undefined);
});

test("same-file refresh keeps an open find query and rebuilds ranges without jumping the viewport", async () => {
  const h = harness();
  const initial = h.open("fixture.txt");
  h.pending.get("read_file:fixture.txt").resolve(text("OLD"));
  await initial;
  const oldNodes = h.textGroups([["cat"],["cat"],["cat"]]);
  h.key("f");
  h.node("#find-query").value = "cat";
  h.node("#find-highlight-all").checked = true;
  h.node("#find-query").input();
  h.click("#find-next");
  h.click("#find-next");
  assert.equal(h.highlight().startContainer, oldNodes[2]);
  const viewer = h.node("#viewer");
  viewer.scrollTop = 450;
  viewer.scrollLeft = 70;
  const reload = h.reload();
  h.pending.get("file_stamp:fixture.txt").resolve({modified_ms:2,size:2});
  await new Promise(setImmediate);
  assert.equal(h.highlight().startContainer, oldNodes[2]);
  const newNodes = h.textGroups([["cat and"],["cat"]]);
  viewer.lastScroll = undefined;
  h.pending.get("read_file:fixture.txt").resolve({...text("UPDATED"),stamp:{modified_ms:2,size:2}});
  await reload;
  assert.equal(h.node("#find-panel").hidden, false);
  assert.equal(h.node("#find-query").value, "cat");
  assert.equal(h.node("#find-status").textContent, "2 / 2");
  assert.equal(h.highlight().startContainer, newNodes[1]);
  assert.equal(h.allHighlights().ranges.length, 2);
  assert.equal(viewer.scrollTop, 450);
  assert.equal(viewer.scrollLeft, 70);
  assert.equal(viewer.lastScroll, undefined);
  h.click("#find-next");
  assert.equal(h.highlight().startContainer, newNodes[0]);
});

test("a closed find query remains available after same-file refresh", async () => {
  const h = harness();
  const initial = h.open("fixture.txt");
  h.pending.get("read_file:fixture.txt").resolve(text("OLD"));
  await initial;
  h.textGroups([["keep"]]);
  h.key("f");
  h.node("#find-query").value = "keep";
  h.node("#find-query").input();
  h.key("Escape", {ctrlKey:false});
  const reload = h.reload();
  h.pending.get("file_stamp:fixture.txt").resolve({modified_ms:2,size:2});
  await new Promise(setImmediate);
  const newNodes = h.textGroups([["keep"]]);
  h.pending.get("read_file:fixture.txt").resolve({...text("UPDATED"),stamp:{modified_ms:2,size:2}});
  await reload;
  assert.equal(h.node("#find-panel").hidden, true);
  assert.equal(h.highlight(), undefined);
  h.key("f");
  assert.equal(h.node("#find-status").textContent, "1 / 1");
  assert.equal(h.highlight().startContainer, newNodes[0]);
});

test("a failed refresh leaves existing find ranges and query intact", async () => {
  const h = harness();
  const initial = h.open("fixture.txt");
  h.pending.get("read_file:fixture.txt").resolve(text("OLD"));
  await initial;
  const nodes = h.textGroups([["keep"]]);
  h.key("f");
  h.node("#find-query").value = "keep";
  h.node("#find-query").input();
  const reload = h.reload();
  h.pending.get("file_stamp:fixture.txt").resolve({modified_ms:2,size:2});
  await new Promise(setImmediate);
  h.pending.get("read_file:fixture.txt").reject(new Error("synthetic lock"));
  await reload;
  assert.equal(h.node("#find-panel").hidden, false);
  assert.equal(h.node("#find-query").value, "keep");
  assert.equal(h.highlight().startContainer, nodes[0]);
});

test("refresh uses the latest search text and clears stale ranges when replacements do not match", async () => {
  const h = harness();
  const initial = h.open("fixture.txt");
  h.pending.get("read_file:fixture.txt").resolve(text("OLD"));
  await initial;
  h.textGroups([["first"],["second"]]);
  h.key("f");
  h.node("#find-query").value = "first";
  h.node("#find-query").input();
  const reload = h.reload();
  h.pending.get("file_stamp:fixture.txt").resolve({modified_ms:2,size:2});
  await new Promise(setImmediate);
  h.node("#find-query").value = "second";
  h.node("#find-query").input();
  h.textGroups([["first only"]]);
  h.pending.get("read_file:fixture.txt").resolve({...text("UPDATED"),stamp:{modified_ms:2,size:2}});
  await reload;
  assert.equal(h.node("#find-panel").hidden, false);
  assert.equal(h.node("#find-query").value, "second");
  assert.match(h.node("#find-status").textContent, /없음/);
  assert.equal(h.highlight(), undefined);
  assert.equal(h.allHighlights(), undefined);
  assert.equal(h.node("#find-next").disabled, true);
});


test("a current folder failure retains the document, listing, and active find range", async () => {
  const h = harness();
  const doc = h.open("synthetic.html");
  h.pending.get("read_file:synthetic.html").resolve(html("<h1>Heading</h1><p>marker</p>"));
  await doc;
  h.textGroups([["marker marker"]]);
  h.key("f");
  h.node("#find-query").value = "marker";
  h.node("#find-query").input();
  h.click("#find-next");
  const range = h.highlight();
  const position = h.node("#find-status").textContent;
  const read = h.read();
  const listing = h.directory("available");
  h.pending.get("list_dir:available").resolve([{path:"available/synthetic.html", name:"synthetic.html", is_dir:false}]);
  await listing;
  const row = h.node("#tree").children[0];

  const failed = h.directory("inaccessible");
  h.pending.get("list_dir:inaccessible").reject(new Error("synthetic <failure>"));
  await failed;
  assert.equal(h.read(), read);
  assert.equal(h.current(), "synthetic.html");
  assert.equal(h.currentDir(), "available");
  assert.equal(h.node("#tree").children[0], row);
  assert.equal(h.node("#btn-outline").disabled, false);
  assert.equal(h.node("#find-panel").hidden, false);
  assert.equal(h.node("#find-status").textContent, position);
  assert.equal(h.highlight(), range);
  assert.equal(h.node("#sidebar-error").hidden, false);
  assert.match(h.node("#sidebar-error").textContent, /synthetic <failure>/);

  const retry = h.directory("inaccessible");
  h.pending.get("list_dir:inaccessible").resolve([]);
  await retry;
  assert.equal(h.node("#sidebar-error").hidden, true);
  assert.equal(h.node("#sidebar-error").textContent, "");
  assert.equal(h.currentDir(), "inaccessible");
  assert.equal(h.read(), read);
});

test("current drive listing failure is contained in the sidebar", async () => {
  const h = harness();
  const doc = h.open("synthetic.txt");
  h.pending.get("read_file:synthetic.txt").resolve(text("Keep reading"));
  await doc;
  const failed = h.drives();
  h.pending.get("list_drives:undefined").reject(new Error("drive unavailable"));
  await failed;
  assert.equal(h.read(), "Keep reading");
  assert.equal(h.current(), "synthetic.txt");
  assert.match(h.node("#sidebar-error").textContent, /drive unavailable/);
  assert.equal(h.node("#sidebar-error").hidden, false);
});

test("home and parent lookup rejection both remain recoverable navigation errors", async () => {
  const h = harness();
  const doc = h.open("synthetic.txt");
  h.pending.get("read_file:synthetic.txt").resolve(text("Keep reading"));
  await doc;
  const home = h.click("#btn-home");
  h.pending.get("home_dir:undefined").reject(new Error("home unavailable"));
  await home;
  assert.match(h.node("#sidebar-error").textContent, /home unavailable/);
  const folder = h.directory("child");
  h.pending.get("list_dir:child").resolve([]);
  await folder;
  assert.equal(h.node("#sidebar-error").hidden, true);
  const up = h.click("#btn-up");
  h.pending.get("parent_dir:child").reject(new Error("parent unavailable"));
  await up;
  assert.match(h.node("#sidebar-error").textContent, /parent unavailable/);
  assert.equal(h.currentDir(), "child");
  assert.equal(h.read(), "Keep reading");
});

test("a superseded navigation error does not clear or overwrite a newer sidebar error", async () => {
  const h = harness();
  const old = h.click("#btn-home");
  const recent = h.directory("new");
  h.pending.get("list_dir:new").reject(new Error("new failure"));
  await recent;
  h.pending.get("home_dir:undefined").reject(new Error("old failure"));
  await old;
  assert.match(h.node("#sidebar-error").textContent, /new failure/);
  assert.doesNotMatch(h.node("#sidebar-error").textContent, /old failure/);
});

test("startup document opens even when its parent-folder lookup fails", async () => {
  const h = harness({}, {initialFile:"startup.txt"});
  await new Promise(resolve => setImmediate(resolve));
  // The initial file read is independent of optional explorer navigation.
  assert.ok(h.pending.has("read_file:startup.txt"));
  h.pending.get("parent_dir:startup.txt").reject(new Error("parent unavailable"));
  h.pending.get("read_file:startup.txt").resolve(text("Startup document"));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.read(), "Startup document");
  assert.equal(h.current(), "startup.txt");
  assert.match(h.node("#sidebar-error").textContent, /parent unavailable/);
});

test("sidebar error status is separate from the document and hidden by default", () => {
  const page = fs.readFileSync(path.join(__dirname, "../src/index.html"), "utf8");
  assert.match(page, /<aside id="sidebar"[\s\S]*<div id="sidebar-error"[^>]*role="status"[^>]*hidden><\/div>[\s\S]*<\/aside>/);
});


test("a later file selection wins while startup parent resolution is pending", async () => {
  const h = harness({}, {initialFile:"initial.txt"});
  await new Promise(resolve => setImmediate(resolve));
  const initialRead = h.pending.get("read_file:initial.txt");
  assert.ok(initialRead);
  const newer = h.open("newer.txt");
  h.pending.get("read_file:newer.txt").resolve(text("Newer document"));
  await newer;
  h.pending.get("parent_dir:initial.txt").resolve("initial-parent");
  initialRead.resolve(text("Old startup document"));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.pending.has("list_dir:initial-parent"), false);
  assert.equal(h.read(), "Newer document");
  assert.equal(h.current(), "newer.txt");
});

test("100 synthetic explorer failures perform no document rewrites or extra document reads", async () => {
  const h = harness();
  const doc = h.open("synthetic.txt");
  h.pending.get("read_file:synthetic.txt").resolve(text("Reading"));
  await doc;
  const before = h.node("#viewer").writes;
  for (let i = 0; i < 100; i++) {
    const query = h.directory("blocked-" + i);
    h.pending.get("list_dir:blocked-" + i).reject(new Error("synthetic failure " + i));
    await query;
  }
  assert.equal(h.node("#viewer").writes, before);
  assert.equal(h.calls.filter(call => call.command === "read_file").length, 1);
  assert.equal(h.read(), "Reading");
  assert.match(h.node("#sidebar-error").textContent, /synthetic failure 99/);
});


test("repeated Ctrl+F only focuses the current search and never rescans or jumps", async () => {
  const h = harness();
  const doc = h.open("synthetic.txt");
  h.pending.get("read_file:synthetic.txt").resolve(text("Synthetic"));
  await doc;
  h.textGroups([["match match match"]]);
  h.key("f");
  h.node("#find-query").value = "match";
  h.node("#find-query").input();
  h.click("#find-next");
  const match = h.highlight();
  const viewer = h.node("#viewer");
  const walks = viewer.findWalks;
  viewer.lastScroll = null;
  h.node("#find-query").focused = false;
  for (let i = 0; i < 100; i++) assert.equal(h.key("f"), true);
  assert.equal(h.node("#find-query").focused, true);
  assert.equal(viewer.findWalks, walks);
  assert.equal(h.highlight(), match);
  assert.equal(viewer.lastScroll, null);
  assert.equal(h.node("#find-status").textContent, "2 / 3");
});

test("Ctrl/Meta+G and F3 repeat find forward and backward without scanning again", async () => {
  const h = harness();
  const doc = h.open("synthetic.txt");
  h.pending.get("read_file:synthetic.txt").resolve(text("Synthetic"));
  await doc;
  h.textGroups([["match match match"]]);
  h.key("f");
  h.node("#find-query").value = "match";
  h.node("#find-query").input();
  const walks = h.node("#viewer").findWalks;
  h.node("#find-query").focused = false;
  assert.equal(h.key("g"), true);
  assert.equal(h.node("#find-status").textContent, "2 / 3");
  assert.equal(h.key("g", {ctrlKey:false,metaKey:true}), true);
  assert.equal(h.node("#find-status").textContent, "3 / 3");
  assert.equal(h.key("F3", {ctrlKey:false}), true);
  assert.equal(h.node("#find-status").textContent, "1 / 3");
  assert.equal(h.key("F3", {ctrlKey:false,shiftKey:true}), true);
  assert.equal(h.node("#find-status").textContent, "3 / 3");
  assert.equal(h.key("g", {shiftKey:true}), true);
  assert.equal(h.node("#find-status").textContent, "2 / 3");
  assert.equal(h.node("#viewer").findWalks, walks);
  assert.equal(h.node("#find-query").focused, false);
});

test("closed search resumes the same ordinal or advances exactly once with repeat shortcut", async () => {
  const h = harness();
  const doc = h.open("synthetic.txt");
  h.pending.get("read_file:synthetic.txt").resolve(text("Synthetic"));
  await doc;
  h.textGroups([["match match match"]]);
  h.key("f");
  h.node("#find-query").value = "match";
  h.node("#find-query").input();
  h.click("#find-next");
  h.click("#find-next");
  assert.equal(h.node("#find-status").textContent, "3 / 3");
  h.key("Escape", {ctrlKey:false});
  assert.equal(h.key("f"), true);
  assert.equal(h.node("#find-status").textContent, "3 / 3");
  h.key("Escape", {ctrlKey:false});
  const walks = h.node("#viewer").findWalks;
  assert.equal(h.key("F3", {ctrlKey:false}), true);
  assert.equal(h.node("#find-status").textContent, "1 / 3");
  assert.equal(h.node("#viewer").findWalks, walks+1);
  h.key("Escape", {ctrlKey:false});
  assert.equal(h.key("g", {shiftKey:true}), true);
  assert.equal(h.node("#find-status").textContent, "3 / 3");
});

test("repeat shortcuts do not hijack other modifiers or a missing or new document query", async () => {
  const h = harness();
  assert.equal(h.key("g"), false);
  assert.equal(h.key("F3", {ctrlKey:false}), false);
  let doc = h.open("synthetic.txt");
  h.pending.get("read_file:synthetic.txt").resolve(text("Synthetic"));
  await doc;
  assert.equal(h.key("F3", {ctrlKey:false}), false);
  h.textGroups([["match match"]]);
  h.key("f");
  h.node("#find-query").value = "match";
  h.node("#find-query").input();
  assert.equal(h.key("g", {altKey:true}), false);
  assert.equal(h.key("F3", {ctrlKey:true}), false);
  assert.equal(h.key("F3", {ctrlKey:false,altKey:true}), false);
  assert.equal(h.node("#find-status").textContent, "1 / 2");
  assert.equal(h.key("g"), true);
  h.key("Escape", {ctrlKey:false});
  doc = h.open("new.txt");
  h.pending.get("read_file:new.txt").resolve(text("New"));
  await doc;
  assert.equal(h.node("#find-query").value, "");
  assert.equal(h.key("g"), false);
  assert.equal(h.key("F3", {ctrlKey:false}), false);
  assert.equal(h.node("#find-panel").hidden, true);
});

test("closed ordinal is clamped to newly refreshed matches when reopened", async () => {
  const h = harness();
  let doc = h.open("synthetic.txt");
  h.pending.get("read_file:synthetic.txt").resolve(text("Synthetic"));
  await doc;
  h.textGroups([["match match match match"]]);
  h.key("f");
  h.node("#find-query").value = "match";
  h.node("#find-query").input();
  h.click("#find-prev");
  assert.equal(h.node("#find-status").textContent, "4 / 4");
  h.key("Escape", {ctrlKey:false});
  const reload = h.reload();
  h.pending.get("file_stamp:synthetic.txt").resolve({modified_ms:2,size:2});
  await new Promise(setImmediate);
  h.textGroups([["match match"]]);
  h.pending.get("read_file:synthetic.txt").resolve({...text("Updated"), stamp:{modified_ms:2,size:2}});
  await reload;
  h.key("f");
  assert.equal(h.node("#find-status").textContent, "2 / 2");
});


test("details visibility change refreshes visible find results without jumping", async () => {
  const h = harness();
  const doc = h.open("synthetic.html");
  h.pending.get("read_file:synthetic.html").resolve(html("<p>Fixture</p>"));
  await doc;
  h.textGroups([["match"], [{text:"match", hidden:true}]]);
  h.key("f");
  h.node("#find-query").value = "match";
  h.node("#find-query").input();
  assert.equal(h.node("#find-status").textContent, "1 / 1");
  const viewer = h.node("#viewer");
  const walks = viewer.findWalks;
  viewer.lastScroll = null;
  h.textGroups([["match"], ["match"]]);
  viewer.toggle({target:{tagName:"DETAILS"}});
  assert.equal(viewer.findWalks, walks+1);
  assert.equal(h.node("#find-status").textContent, "1 / 2");
  assert.equal(viewer.lastScroll, null);
});


test("repeating a closed search after a shrinking refresh advances from the clamped ordinal", async () => {
  const h = harness();
  const doc = h.open("synthetic.txt");
  h.pending.get("read_file:synthetic.txt").resolve(text("Synthetic"));
  await doc;
  h.textGroups([["match match match match match"]]);
  h.key("f");
  h.node("#find-query").value = "match";
  h.node("#find-query").input();
  h.click("#find-prev");
  assert.equal(h.node("#find-status").textContent, "5 / 5");
  h.key("Escape", {ctrlKey:false});
  const reload = h.reload();
  h.pending.get("file_stamp:synthetic.txt").resolve({modified_ms:2,size:2});
  await new Promise(setImmediate);
  h.textGroups([["match match"]]);
  h.pending.get("read_file:synthetic.txt").resolve({...text("Updated"), stamp:{modified_ms:2,size:2}});
  await reload;
  assert.equal(h.key("F3", {ctrlKey:false}), true);
  assert.equal(h.node("#find-status").textContent, "1 / 2");
});

test("local fragment reveals only containing collapsed details before focus and scroll", async () => {
  const h = harness();
  const opened = h.open("fixture.html");
  h.pending.get("read_file:fixture.html").resolve(html("<h1>Visible</h1><h2>Nested</h2><h3>Summary</h3>"));
  await opened;
  const viewer = h.node("#viewer");
  const [, target, summaryTarget] = viewer.headings;
  target.setAttribute("id", "nested");
  summaryTarget.setAttribute("id", "summary");
  const outer = {tagName:"DETAILS", open:false, parentElement:viewer, children:[]};
  const inner = {tagName:"DETAILS", open:false, parentElement:outer, children:[]};
  const unrelated = {tagName:"DETAILS", open:false, parentElement:viewer, children:[]};
  const summaryDetails = {tagName:"DETAILS", open:false, parentElement:viewer, children:[]};
  const summary = {tagName:"SUMMARY", parentElement:summaryDetails};
  summaryDetails.children = [summary];
  summaryTarget.parentElement = summary;
  target.parentElement = inner;
  outer.children = [inner];
  inner.children = [target];
  const order = [];
  for (const [name, details] of [["outer",outer],["inner",inner]]) {
    let open = false;
    Object.defineProperty(details, "open", {get:()=>open,set:value=>{open=value;order.push(name);}});
  }
  target.focus = () => {order.push("focus");};
  target.scrollIntoView = () => {order.push("scroll");};
  const before = h.calls.length;
  await h.link("#nested");
  assert.deepEqual(order, ["outer","inner","focus","scroll"]);
  assert.equal(unrelated.open, false);
  await h.link("#summary");
  assert.equal(summaryDetails.open, false, "a visible first summary needs no expansion");
  assert.equal(summaryTarget.focused, true);
  assert.equal(h.calls.length, before);
});

test("outline reveals collapsed heading without opening unrelated details", async () => {
  const h = harness();
  const opened = h.open("fixture.html");
  h.pending.get("read_file:fixture.html").resolve(html("<h1>Visible</h1><h2>Nested</h2>"));
  await opened;
  const viewer = h.node("#viewer");
  const target = viewer.headings[1];
  const details = {tagName:"DETAILS", open:false, parentElement:viewer, children:[target]};
  target.parentElement = details;
  target.scrollIntoView = () => assert.equal(details.open, true, "heading must be visible when scrolled");
  const before = h.calls.length;
  h.click("#btn-outline");
  h.node("#document-outline").children[1].click();
  assert.equal(details.open, true);
  assert.equal(h.node("#document-outline").hidden, true);
  assert.equal(h.calls.length, before);
});

test("find excludes collapsed disclosure content even when layout rects exist", async () => {
  const h = harness();
  const opened = h.open("fixture.html");
  h.pending.get("read_file:fixture.html").resolve(html("<p>Fixture</p>"));
  await opened;
  const viewer = h.node("#viewer");
  const [outside, outerSummary, direct, paragraph, innerSummary, innerDirect,
    deeper, secondarySummary, openSummary, openBody] = h.textGroups(
    ["outside", "outer summary", "direct", "paragraph", "inner summary",
      "inner direct", "deeper", "secondary summary", "open summary", "open body"]
      .map(label => ["needle " + label])
  );
  // Chrome can expose layout rects for descendants of closed details.
  function element(id, tagName, parentElement, open = false) {
    const item = h.node(id);
    item.tagName = tagName;
    item.parentElement = parentElement;
    item.open = open;
    item.closest = selector => selector.includes("[hidden]") ? null : item;
    return item;
  }
  const outer = element("#outer-details", "DETAILS", viewer);
  const first = element("#outer-summary", "SUMMARY", outer);
  const second = element("#outer-secondary-summary", "SUMMARY", outer);
  const inner = element("#inner-details", "DETAILS", outer);
  const innerFirst = element("#inner-summary", "SUMMARY", inner);
  const open = element("#open-details", "DETAILS", viewer, true);
  const openFirst = element("#open-summary", "SUMMARY", open);
  viewer.disclosures = [outer, inner, open];
  outer.children = [first, direct, paragraph.parentElement, inner, second];
  inner.children = [innerFirst, innerDirect, deeper.parentElement];
  open.children = [openFirst, openBody.parentElement];
  outside.parentElement.parentElement = viewer;
  outerSummary.parentElement.parentElement = first;
  direct.parentElement = outer;
  paragraph.parentElement.parentElement = outer;
  innerSummary.parentElement.parentElement = innerFirst;
  innerDirect.parentElement = inner;
  deeper.parentElement.parentElement = inner;
  secondarySummary.parentElement.parentElement = second;
  openSummary.parentElement.parentElement = openFirst;
  openBody.parentElement.parentElement = open;

  h.key("f");
  h.node("#find-highlight-all").checked = true;
  h.node("#find-query").value = "needle";
  h.node("#find-query").input();
  assert.equal(h.node("#find-status").textContent, "1 / 4");
  assert.deepEqual(Array.from(h.allHighlights().ranges, range => range.startContainer.data),
    ["needle outside", "needle outer summary", "needle open summary", "needle open body"]);
  viewer.lastScroll = null;
  outer.open = true;
  viewer.toggle({target:outer});
  assert.equal(h.node("#find-status").textContent, "1 / 8");
  inner.open = true;
  viewer.toggle({target:inner});
  assert.equal(h.node("#find-status").textContent, "1 / 10");
  outer.open = false;
  viewer.toggle({target:outer});
  assert.equal(h.node("#find-status").textContent, "1 / 4");
  assert.equal(viewer.lastScroll, null);
});

test("outline current location does not select a hidden disclosure heading", async () => {
  const h = harness();
  const opened = h.open("fixture.html");
  h.pending.get("read_file:fixture.html").resolve(html("<h1>Visible</h1><h2>Hidden</h2>"));
  await opened;
  const viewer = h.node("#viewer");
  const [visible, hidden] = viewer.headings;
  visible.parentElement = viewer;
  const details = {tagName:"DETAILS",open:false,parentElement:viewer,children:[hidden]};
  viewer.disclosures = [details];
  hidden.parentElement = details;
  visible.getBoundingClientRect = () => ({top:-20});
  hidden.getBoundingClientRect = () => ({top:0});
  h.click("#btn-outline");
  const panel = h.node("#document-outline");
  assert.equal(panel.children[0].attributes["aria-current"], "location");
  assert.equal(panel.children[1].attributes["aria-current"], undefined);
  // Hidden headings remain explicit navigation targets.
  panel.children[1].click();
  assert.equal(details.open, true);
});

test("find includes visible text in boxless display-contents wrappers", async () => {
  const h = harness();
  const opened = h.open("synthetic.html");
  h.pending.get("read_file:synthetic.html").resolve(html("<p>Fixture</p>"));
  await opened;
  const nodes = h.textGroups([["alpha","beta","gamma"],["actual","hidden","end"]]);
  for (const node of [nodes[1], nodes[4]]) {
    node.parentElement.computedDisplay = "contents";
    node.parentElement.getClientRects = () => [];
  }
  // A transparent wrapper under display:none has no text range layout.
  nodes[4].hasTextRects = false;
  h.key("f");
  const query = h.node("#find-query");
  query.value = "alphabetagamma";
  query.input();
  assert.equal(h.node("#find-status").textContent, "1 / 1");
  assert.equal(h.highlight().startContainer, nodes[0]);
  assert.equal(h.highlight().endContainer, nodes[2]);
  query.value = "actualhiddenend";
  query.input();
  assert.match(h.node("#find-status").textContent, /없음/);
  query.value = "actualend";
  query.input();
  assert.equal(h.node("#find-status").textContent, "1 / 1");
});

test("find joins around non-layout breaks but not visible or layout-only line breaks", async () => {
  const h = harness();
  const opened = h.open("synthetic.html");
  h.pending.get("read_file:synthetic.html").resolve(html("<p>Fixture</p>"));
  await opened;
  const nodes = h.textGroups([
    ["left",null,"right"], ["line",null,"break"],
    ["style",null,"none"], ["layout",null,"break"],
  ]);
  nodes[1].closest = selector => selector.includes("[hidden]") ? nodes[1] : null;
  nodes[1].getClientRects = () => [];
  nodes[7].getClientRects = () => [];
  nodes[10].computedVisibility = "hidden"; // visibility:hidden still makes a layout line break
  h.key("f");
  const query = h.node("#find-query");
  for (const value of ["leftright","stylenone"]) {
    query.value = value;
    query.input();
    assert.equal(h.node("#find-status").textContent, "1 / 1");
  }
  for (const value of ["linebreak","layoutbreak"]) {
    query.value = value;
    query.input();
    assert.match(h.node("#find-status").textContent, /없음/);
  }
});

test("find uses rendered block boundaries rather than the original tag name", async () => {
  const h = harness();
  const opened = h.open("synthetic.html");
  h.pending.get("read_file:synthetic.html").resolve(html("<p>Fixture</p>"));
  await opened;
  const nodes = h.textGroups([["alpha","beta","gamma"],["left","middle","right"],["first","second","third"],["one"],["two"],["plain ","inline"," text"]]);
  for (const [index, display] of [[1,"contents"],[4,"inline"]]) {
    const parent = nodes[index].parentElement;
    parent.tagName = "DIV";
    parent.computedDisplay = display;
    parent.closest = selector => selector.includes("[hidden]") ? null : parent;
    if (display === "contents") parent.getClientRects = () => [];
  }
  nodes[7].parentElement.computedDisplay = "block";
  h.key("f");
  const query = h.node("#find-query");
  for (const [value, start, end] of [["alphabetagamma",0,2],["leftmiddleright",3,5],["plain inline text",11,13]]) {
    query.value = value;
    query.input();
    assert.equal(h.node("#find-status").textContent, "1 / 1", value);
    assert.equal(h.highlight().startContainer, nodes[start]);
    assert.equal(h.highlight().endContainer, nodes[end]);
  }
  for (const value of ["firstsecond","secondthird","onetwo"]) {
    query.value = value;
    query.input();
    assert.match(h.node("#find-status").textContent, /없음/, value);
  }
});

test("opening earlier disclosures keeps the same visible match and updates its ordinal", async () => {
  const h = harness();
  const doc = h.open("synthetic.html");
  h.pending.get("read_file:synthetic.html").resolve(html("<p>Fixture</p>"));
  await doc;
  const nodes = h.textGroups([[{text:"match", hidden:true}], ["match match"], ["match"]]);
  h.key("f");
  h.node("#find-query").value = "match";
  h.node("#find-query").input();
  h.click("#find-next");
  assert.equal(h.node("#find-status").textContent, "2 / 3");
  assert.equal(h.highlight().startContainer, nodes[1]);
  assert.equal(h.highlight().startOffset, 6);
  const viewer = h.node("#viewer");
  viewer.lastScroll = null;
  const oldClosest = nodes[0].parentElement.closest;
  nodes[0].parentElement.closest = selector => selector.includes("[hidden]") ? null : oldClosest(selector);
  viewer.toggle({target:{tagName:"DETAILS"}});
  assert.equal(h.node("#find-status").textContent, "3 / 4");
  assert.equal(h.highlight().startContainer, nodes[1]);
  assert.equal(h.highlight().startOffset, 6);
  assert.equal(viewer.lastScroll, null);
  nodes[0].parentElement.closest = oldClosest;
  viewer.toggle({target:{tagName:"DETAILS"}});
  assert.equal(h.node("#find-status").textContent, "2 / 3");
  assert.equal(h.highlight().startContainer, nodes[1]);
  assert.equal(h.highlight().startOffset, 6);
  const chosen = nodes[1].parentElement.closest;
  nodes[1].parentElement.closest = selector => selector.includes("[hidden]") ? nodes[1].parentElement : chosen(selector);
  viewer.toggle({target:{tagName:"DETAILS"}});
  assert.equal(h.node("#find-status").textContent, "1 / 1");
  assert.equal(h.highlight().startContainer, nodes[2]);
  assert.equal(viewer.lastScroll, null);
});

test("responsive resize refreshes find once, preserves current range, and stops on close", async () => {
  const h = harness();
  h.resize(800);
  const doc = h.open("synthetic.html");
  h.pending.get("read_file:synthetic.html").resolve(html("<p>Fixture</p>"));
  await doc;
  const nodes = h.textGroups([[{text:"match", hidden:true}], ["match match"]]);
  h.key("f");
  h.node("#find-query").value = "match";
  h.node("#find-query").input();
  h.click("#find-next");
  const viewer = h.node("#viewer");
  const oldClosest = nodes[0].parentElement.closest;
  nodes[0].parentElement.closest = selector => selector.includes("[hidden]") ? null : oldClosest(selector);
  const walks = viewer.findWalks;
  viewer.lastScroll = null;
  h.resize(900);
  h.resize(950, 600, true);
  h.resize(980);
  assert.equal(viewer.findWalks, walks);
  assert.equal(h.pendingResize(), 1);
  h.flushResize();
  assert.equal(viewer.findWalks, walks + 1);
  assert.equal(h.node("#find-status").textContent, "3 / 3");
  assert.equal(h.highlight().startContainer, nodes[1]);
  assert.equal(h.highlight().startOffset, 6);
  assert.equal(viewer.lastScroll, null);
  h.resize(980);
  h.flushResize();
  assert.equal(viewer.findWalks, walks + 1);
  assert.equal(h.pendingResize(), 0);
  h.resize(800);
  assert.equal(h.pendingResize(), 1);
  h.key("Escape", {ctrlKey:false});
  assert.equal(h.pendingResize(), 0);
  h.resize(700);
  h.flushResize();
  assert.equal(viewer.findWalks, walks + 1);
});

test("Escape closes only the focused reader panel and preserves the other", async () => {
  const h = harness();
  const loaded = h.open("synthetic.html");
  h.pending.get("read_file:synthetic.html").resolve(html("<h1>Match</h1><h2>Match</h2>"));
  await loaded;
  h.textGroups([["match match"]]);
  h.key("f");
  const query = h.node("#find-query");
  query.value = "match";
  query.input();
  h.key("F3", {ctrlKey:false});
  h.click("#btn-outline");
  const outline = h.node("#document-outline"), find = h.node("#find-panel");
  const item = outline.children[0];
  // Model exact membership for these two independent chrome panels.
  outline.contains = node => outline.children.includes(node);
  find.contains = node => node === query;
  assert.equal(h.key("Escape", {ctrlKey:false,target:item,isComposing:true}), false);
  assert.equal(outline.hidden, false);
  assert.equal(find.hidden, false);
  assert.equal(h.key("Escape", {ctrlKey:false,target:item}), true);
  assert.equal(outline.hidden, true);
  assert.equal(find.hidden, false);
  assert.equal(h.node("#find-status").textContent, "2 / 2");
  assert.equal(h.node("#btn-outline").focused, true);
  h.click("#btn-outline");
  assert.equal(h.key("Escape", {ctrlKey:false,target:query}), true);
  assert.equal(find.hidden, true);
  assert.equal(outline.hidden, false);
  assert.equal(h.node("#btn-find").focused, true);
  assert.equal(h.key("Escape", {ctrlKey:false,target:h.node("#viewer")}), true);
  assert.equal(outline.hidden, true);
  assert.equal(h.key("Escape", {ctrlKey:false,target:h.node("#viewer")}), false);
});

test("Escape outside both panels dismisses the most recently opened panel first", async () => {
  const h = harness();
  const loaded = h.open("synthetic.html");
  h.pending.get("read_file:synthetic.html").resolve(html("<h1>Heading</h1>"));
  await loaded;
  const viewer = h.node("#viewer");
  const find = h.node("#find-panel"), outline = h.node("#document-outline");
  find.contains = outline.contains = () => false;
  h.click("#btn-outline");
  h.key("f");
  assert.equal(h.key("Escape", {ctrlKey:false,target:viewer}), true);
  assert.equal(find.hidden, true);
  assert.equal(outline.hidden, false);
  h.key("f");
  h.click("#btn-outline"); // close then reopen above the existing search
  h.click("#btn-outline");
  assert.equal(h.key("Escape", {ctrlKey:false,target:viewer}), true);
  assert.equal(outline.hidden, true);
  assert.equal(find.hidden, false);
});

test("outline activation transfers keyboard focus to the revealed document heading", async () => {
  const h = harness();
  const loaded = h.open("synthetic.html");
  h.pending.get("read_file:synthetic.html").resolve(html("<h1>First</h1><h2>Second</h2>"));
  await loaded;
  const heading = h.node("#viewer").headings[1];
  heading.setAttribute("tabindex", "0");
  const details = {tagName:"DETAILS",open:false,parentElement:h.node("#viewer"),children:[heading]};
  heading.parentElement = details;
  let focusedWhenVisible = false;
  heading.focus = options => {
    focusedWhenVisible = details.open && options.preventScroll;
    h.context.document.activeElement = heading;
  };
  h.click("#btn-outline");
  h.node("#document-outline").children[1].click();
  assert.equal(h.node("#document-outline").hidden,true);
  assert.equal(focusedWhenVisible,true);
  assert.equal(h.activeElement(),heading);
  assert.equal(heading.getAttribute("tabindex"),"0");
  assert.equal(heading.scrolled.block,"start");
  assert.equal(heading.scrolled.inline,"nearest");
});

test("outline activation returns focus to toggle when a target cannot receive focus", async () => {
  const h = harness();
  const loaded = h.open("synthetic.html");
  h.pending.get("read_file:synthetic.html").resolve(html("<h1>Heading</h1>"));
  await loaded;
  const target = h.node("#viewer").headings[0];
  target.focus = () => {}; // a CSS-hidden or otherwise unfocusable target
  h.click("#btn-outline");
  h.node("#document-outline").children[0].click();
  assert.equal(h.activeElement(),h.node("#btn-outline"));
});

test("outline supports arrow and Home/End keyboard focus without changing the reading location", async () => {
  const h = harness();
  const opened = h.open("synthetic.html");
  h.pending.get("read_file:synthetic.html").resolve(html("<h1>First</h1><h2>Second</h2><h2>Third</h2>"));
  await opened;
  h.node("#viewer").headings.forEach((heading,i)=>heading.getBoundingClientRect=()=>({top:i*100}));
  h.click("#btn-outline");
  const panel=h.node("#document-outline"), items=panel.children;
  panel.firstElementChild=items[0]; panel.lastElementChild=items[2];
  for(let i=0;i<items.length;i++){
    const item=items[i];
    item.parentElement=panel;
    item.previousElementSibling=items[i-1]??null;
    item.nextElementSibling=items[i+1]??null;
  }
  const dispatch=(key,target= h.activeElement(), options={})=>{
    const e={key,target,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},...options};
    panel.keydown?.(e);
    return e.defaultPrevented;
  };
  items[0].focus();
  assert.equal(dispatch("ArrowDown"),true);
  assert.equal(h.activeElement(),items[1]);
  assert.equal(dispatch("End"),true);
  assert.equal(h.activeElement(),items[2]);
  assert.equal(dispatch("ArrowDown"),true);
  assert.equal(h.activeElement(),items[2],"boundary clamps");
  assert.equal(dispatch("ArrowUp"),true);
  assert.equal(h.activeElement(),items[1]);
  assert.equal(dispatch("Home"),true);
  assert.equal(h.activeElement(),items[0]);
  assert.equal(dispatch("ArrowUp"),true);
  assert.equal(h.activeElement(),items[0]);
  assert.equal(panel.hidden,false);
  assert.equal(items[0].attributes["aria-current"],"location");
  assert.equal(items[1].attributes["aria-current"],undefined);
  assert.equal(h.node("#viewer").headings[1].scrolled,undefined);
  for(const opt of [{ctrlKey:true},{metaKey:true},{altKey:true},{shiftKey:true},{isComposing:true}]){
    assert.equal(dispatch("ArrowDown",items[0],opt),false);
    assert.equal(h.activeElement(),items[0]);
  }
  assert.equal(dispatch("Tab"),false);
  assert.equal(dispatch("Enter"),false);
  assert.equal(dispatch("ArrowDown",h.node("#find-query")),false);
  h.key("Escape",{ctrlKey:false,target:items[0]});
  assert.equal(panel.hidden,true);
  assert.equal(dispatch("ArrowDown",items[0]),false);
  const page=fs.readFileSync(path.join(__dirname,"../src/index.html"),"utf8");
  assert.match(page, /id="btn-outline"[^>]*title="[^"]*Home\/End/);
});

test("IME preedit does not search or hijack the Enter key that commits text", async () => {
  const h=harness();
  const opened=h.open("fixture.html");
  h.pending.get("read_file:fixture.html").resolve(html("<p>Fixture</p>"));
  await opened;
  h.textGroups([["한글 한글"],["문서 문서"]]);
  h.key("f");
  const input=h.node("#find-query"), status=h.node("#find-status"), viewer=h.node("#viewer");
  input.value="한글"; input.input();
  h.click("#find-next");
  assert.equal(status.textContent,"2 / 2");
  const before=viewer.findWalks;
  input.compositionstart?.({});
  input.value="ㅁ"; input.input({isComposing:true});
  input.value="무"; input.input({isComposing:true});
  input.value="문서"; input.input({isComposing:true});
  assert.equal(viewer.findWalks,before,"preedit must not walk the whole document");
  assert.equal(status.textContent,"2 / 2");
  let prevented=false;
  input.keydown({key:"Enter",isComposing:true,preventDefault(){prevented=true;}});
  assert.equal(prevented,false);
  assert.equal(h.key("g",{target:input,isComposing:true}),false);
  assert.equal(h.key("Escape",{ctrlKey:false,target:input,isComposing:true}),false);
  input.compositionend?.({});
  assert.equal(viewer.findWalks,before+1);
  assert.equal(status.textContent,"1 / 2");
  input.input({isComposing:false}); // engines with a final input after compositionend
  assert.equal(viewer.findWalks,before+1);
  input.keydown({key:"Enter",preventDefault(){prevented=true;}});
  assert.equal(prevented,true);
  assert.equal(status.textContent,"2 / 2");
  input.value="한글";input.input();
  assert.equal(viewer.findWalks,before+2);
  assert.equal(status.textContent,"1 / 2");
});

test("IME Enter and document keys respect already-handled and legacy composing events", async () => {
  const h=harness();
  const opened=h.open("fixture.html");
  h.pending.get("read_file:fixture.html").resolve(html("<p>Fixture</p>"));
  await opened;
  h.textGroups([["한글 한글"]]);
  h.key("f");
  const input=h.node("#find-query"), status=h.node("#find-status");
  input.value="한글";input.input();
  let prevented=false;
  for(const options of [{isComposing:true},{keyCode:229},{defaultPrevented:true}]){
    input.keydown({key:"Enter",...options,preventDefault(){prevented=true;}});
    assert.equal(prevented,false);
    assert.equal(status.textContent,"1 / 2");
    assert.equal(h.key("g",{target:input,...options}),!!options.defaultPrevented);
    assert.equal(status.textContent,"1 / 2");
  }
  assert.equal(h.key("Escape",{ctrlKey:false,target:input,keyCode:229}),false);
  assert.equal(h.node("#find-panel").hidden,false);
});


test("open outline updates the reading marker after a scroll burst without moving keyboard focus", async () => {
  const h=harness();
  const opened=h.open("synthetic.html");
  h.pending.get("read_file:synthetic.html").resolve(html("<h1>First</h1><h2>Second</h2><h2>Third</h2>"));
  await opened;
  const viewer=h.node("#viewer");
  let offset=0, reads=0;
  viewer.headings.forEach((heading,i)=>heading.getBoundingClientRect=()=>{reads++;return {top:i*100-offset};});
  h.click("#btn-outline");
  const outline=h.node("#document-outline"), [first,second,third]=outline.children;
  assert.equal(first.getAttribute("aria-current"),"location");
  first.focus();
  const initialReads=reads;
  offset=205;
  for(let i=0;i<30;i++)viewer.scroll?.({});
  assert.equal(reads,initialReads,"scroll burst must not scan synchronously");
  assert.equal(h.pendingOutline(),1,"one settled update only");
  h.flushOutline();
  assert.equal(third.getAttribute("aria-current"),"location");
  assert.equal(first.getAttribute("aria-current"),null);
  assert.equal(second.getAttribute("aria-current"),null);
  assert.equal(h.activeElement(),first);
  assert.equal(reads,initialReads+3);
  offset=102;viewer.scroll?.({});h.flushOutline();
  assert.equal(second.getAttribute("aria-current"),"location");
  assert.equal(third.getAttribute("aria-current"),null);
  assert.equal(h.activeElement(),first);
  offset=0;viewer.scroll?.({});
  h.click("#btn-outline");
  assert.equal(h.pendingOutline(),0);
  const afterClose=reads;
  viewer.scroll?.({});h.flushOutline();
  assert.equal(reads,afterClose,"closed outline has no scroll scanning");
});

test("outline marker refresh excludes collapsed headings and cancels stale document work", async () => {
  const h=harness();
  const opened=h.open("synthetic.html");
  h.pending.get("read_file:synthetic.html").resolve(html("<h1>Visible</h1><h2>Disclosure</h2>"));
  await opened;
  const viewer=h.node("#viewer"), [visible,hidden]=viewer.headings;
  const details={tagName:"DETAILS",open:true,parentElement:viewer,children:[hidden]};
  viewer.disclosures=[details];hidden.parentElement=details;
  visible.getBoundingClientRect=()=>({top:-100});
  hidden.getBoundingClientRect=()=>({top:-10});
  h.click("#btn-outline");
  const outline=h.node("#document-outline"), [first,second]=outline.children;
  assert.equal(second.getAttribute("aria-current"),"location");
  details.open=false;viewer.toggle?.({target:details});
  h.flushOutline();
  assert.equal(first.getAttribute("aria-current"),"location");
  assert.equal(second.getAttribute("aria-current"),null);
  viewer.scroll?.({});
  const replacement=h.open("next.html");
  assert.equal(h.pendingOutline(),0);
  h.pending.get("read_file:next.html").resolve(html("<h1>New</h1>"));
  await replacement;
  h.flushOutline();
  assert.equal(outline.hidden,true);
});

test("shared resize observation remains active until the last reader panel closes", async () => {
  const h=harness();
  const opened=h.open("synthetic.html");
  h.pending.get("read_file:synthetic.html").resolve(html("<h1>First</h1><h2>Second</h2>"));
  await opened;
  const viewer=h.node("#viewer");
  let offset=0;
  viewer.headings.forEach((heading,i)=>heading.getBoundingClientRect=()=>({top:i*100-offset}));
  h.textGroups([["word word"]]);
  h.click("#btn-outline");
  h.key("f");
  h.node("#find-query").value="word";h.node("#find-query").input();
  h.click("#find-close");
  offset=101;
  h.resize(800,600,true);
  assert.equal(h.pendingOutline(),1);
  h.flushOutline();
  assert.equal(h.node("#document-outline").children[1].getAttribute("aria-current"),"location");
  h.key("f");
  h.click("#btn-outline");
  h.resize(700,600,true);
  assert.equal(h.pendingOutline(),0);
  assert.equal(h.pendingResize(),1);
  h.flushResize();
  assert.equal(h.node("#find-status").textContent,"1 / 2");
  h.click("#find-close");
  h.resize(600,600,true);
  assert.equal(h.pendingResize(),0);
});
