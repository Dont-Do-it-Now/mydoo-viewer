const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { test } = require("node:test");
const path = require("node:path");

const source = process.env.MYDOO_TEST_SOURCE
  ? process.env.MYDOO_TEST_SOURCE
  : fs.readFileSync(path.join(__dirname, "../src/main.js"), "utf8");

function harness() {
  const pending = new Map();
  const nodes = new Map();
  function element() {
    return { dataset: {}, classList: { add() {}, remove() {}, contains() { return false; } },
      addEventListener(type, handler) { this[type] = handler; }, querySelectorAll() { return []; },
      set innerHTML(value) { this.textContent = value; },
      appendChild(child) { this.textContent = child.textContent; } };
  }
  const document = {
    querySelector(key) { if (!nodes.has(key)) nodes.set(key, element()); return nodes.get(key); },
    createElement: element, addEventListener() {}, body: element()
  };
  const context = vm.createContext({
    document, window: {
      __TAURI__: { core: { invoke(command, args = {}) {
        if (command === "initial_file") return Promise.resolve(null);
        return new Promise((resolve, reject) => pending.set(command + ":" + args.path, { resolve, reject }));
      } } },
      addEventListener() {}, matchMedia() { return { matches: false }; }
    },
    marked: { setOptions() {} },
    localStorage: { getItem() { return null; } },
    history: { state: null, replaceState() {}, pushState() {} },
    Uint8Array, atob,
    mammoth: { convertToHtml() { return new Promise((resolve, reject) => pending.set("docx", { resolve, reject })); } },
    DOMPurify: { sanitize(value) { return value; } },
  });
  vm.runInContext(source, context);
  return { context, pending, read: () => document.querySelector("#viewer").textContent,
    open: name => vm.runInContext("openFile(" + JSON.stringify(name) + ")", context),
    current: () => vm.runInContext("currentFile", context),
    reload: () => vm.runInContext("reloadFileIfChanged()", context),
    directory: name => vm.runInContext("loadDir(" + JSON.stringify(name) + ")", context),
    drives: () => vm.runInContext("loadDrives()", context),
    currentDir: () => vm.runInContext("currentDir", context),
    sidebarPath: () => document.querySelector("#sidebar-path").textContent,
    click: id => document.querySelector(id).click() };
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
  await a;
  const b = h.open("b.txt");
  h.pending.get("read_file:b.txt").resolve(text("B"));
  await b;
  h.pending.get("docx").resolve({ value: "A" });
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
