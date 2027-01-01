const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { test } = require("node:test");
const path = require("node:path");

const source = process.env.MYDOO_TEST_SOURCE
  ? process.env.MYDOO_TEST_SOURCE
  : fs.readFileSync(path.join(__dirname, "../src/main.js"), "utf8");

function harness(initialStorage = {}) {
  const saved = new Map(Object.entries(initialStorage));
  const historyWrites = [];
  const documentHandlers = new Map();
  const windowHandlers = new Map();
  const pending = new Map();
  const nodes = new Map();
  function element() {
    return { dataset: {}, style: { zoom: "" }, disabled: false, classList: { add() {}, remove() {}, contains() { return false; } },
      addEventListener(type, handler) { this[type] = handler; }, querySelectorAll() { return []; }, contains() { return true; },
      set innerHTML(value) { this.textContent = value; },
      appendChild(child) { this.textContent = child.textContent; } };
  }
  const document = {
    querySelector(key) { if (!nodes.has(key)) nodes.set(key, element()); return nodes.get(key); },
    createElement: element, addEventListener(type, handler) {
      if (!documentHandlers.has(type)) documentHandlers.set(type, []);
      documentHandlers.get(type).push(handler);
    }, body: element()
  };
  const context = vm.createContext({
    document, window: {
      __TAURI__: { core: { invoke(command, args = {}) {
        if (command === "initial_file") return Promise.resolve(null);
        return new Promise((resolve, reject) => pending.set(command + ":" + args.path, { resolve, reject }));
      } } },
      addEventListener(type, handler) { windowHandlers.set(type, handler); }, matchMedia() { return { matches: false }; }
    },
    marked: { setOptions() {} },
    localStorage: { getItem(key) { return saved.get(key) ?? null; },
      setItem(key, value) { saved.set(key, value); } },
    history: { state: null, replaceState(value) { this.state = value; historyWrites.push(value.file); }, pushState(value) { this.state = value; historyWrites.push(value.file); } },
    Uint8Array, atob,
    mammoth: { convertToHtml() { return new Promise((resolve, reject) => pending.set("docx", { resolve, reject })); } },
    DOMPurify: { sanitize(value) { return value; } },
  });
  vm.runInContext(source, context);
  return { context, pending, read: () => document.querySelector("#viewer").textContent,
    open: (name, options = {}) => vm.runInContext("openFile(" + JSON.stringify(name) + "," + JSON.stringify(options) + ")", context),
    link: href => { context.testAnchor = { dataset: {}, getAttribute: () => href }; return vm.runInContext("openExternalLink(testAnchor)", context); },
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
