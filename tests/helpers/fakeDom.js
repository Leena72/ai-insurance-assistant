// A tiny fake browser DOM, just big enough to run public/chat.js in Node.
// TEST DOUBLE: it is not a real browser. It cannot check layout, CSS or the
// Content-Security-Policy; those need a real browser (see the manual checklist).

class FakeNode {
  constructor(tagName) {
    this.tagName = tagName;
    this.children = [];
    this.parentNode = null;
    this.className = "";
    this._text = "";
    this.attrs = {};
    this.listeners = {};
    this.value = "";
    this.disabled = false;
    this.scrollTop = 0;
    this.scrollHeight = 0;
    this.type = "";
  }
  get firstChild() {
    return this.children[0] || null;
  }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index === -1) throw new Error("removeChild: not a child");
    this.children.splice(index, 1);
    child.parentNode = null;
    return child;
  }
  replaceChild(newChild, oldChild) {
    const index = this.children.indexOf(oldChild);
    if (index === -1) throw new Error("replaceChild: not a child");
    if (newChild.parentNode) newChild.parentNode.removeChild(newChild);
    const at = this.children.indexOf(oldChild);
    this.children[at] = newChild;
    newChild.parentNode = this;
    oldChild.parentNode = null;
    return oldChild;
  }
  set textContent(value) {
    this.children.forEach((c) => (c.parentNode = null));
    this.children = [];
    this._text = String(value);
  }
  get textContent() {
    return this._text + this.children.map((c) => c.textContent).join("");
  }
  setAttribute(name, value) {
    this.attrs[name] = String(value);
  }
  getAttribute(name) {
    return this.attrs[name] ?? null;
  }
  addEventListener(type, fn) {
    (this.listeners[type] = this.listeners[type] || []).push(fn);
  }
  dispatch(type, event = {}) {
    const e = { preventDefault() { this.defaultPrevented = true; }, ...event };
    for (const fn of this.listeners[type] || []) fn(e);
    return e;
  }
  focus() {
    FakeNode.focused = this;
  }
  // test helpers
  find(predicate, found = []) {
    if (predicate(this)) found.push(this);
    this.children.forEach((c) => c.find(predicate, found));
    return found;
  }
  hasClass(name) {
    return this.className.split(/\s+/).includes(name);
  }
}

function createFakePage() {
  const byId = {};
  const make = (id, tag = "div") => {
    const node = new FakeNode(tag);
    node.id = id;
    byId[id] = node;
    return node;
  };

  const form = make("ask-form", "form");
  make("question", "textarea");
  make("send", "button").textContent = "Ask";
  make("counter", "span");
  const log = make("log");
  const empty = make("empty", "p");
  empty.textContent = "empty";
  log.appendChild(empty);
  const team = make("team", "select");
  team.options = [
    { value: "hr", text: "HR" },
    { value: "finance", text: "Finance" },
    { value: "general", text: "General" },
  ];
  team.selectedIndex = 2;
  team.value = "general";
  make("apikey", "input");
  make("key-status", "p");
  make("clear-keys", "button");
  make("clear-chat", "button");
  make("examples", "ul");
  void form;

  const document = {
    getElementById: (id) => byId[id] || null,
    createElement: (tag) => new FakeNode(tag),
    createTextNode: (text) => {
      const node = new FakeNode("#text");
      node._text = String(text);
      return node;
    },
  };
  const selectTeam = (value) => {
    team.selectedIndex = team.options.findIndex((o) => o.value === value);
    team.value = value;
    team.dispatch("change");
  };
  return { document, byId, selectTeam };
}

module.exports = { FakeNode, createFakePage };
