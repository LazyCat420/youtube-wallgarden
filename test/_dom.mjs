// Shared lightweight DOM element stub for node:vm playback & UI tests.
export class FakeDOMElement {
  constructor(tagName = "div") {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.classList = {
      _classes: new Set(),
      add: (...cls) => cls.forEach(c => this.classList._classes.add(c)),
      remove: (...cls) => cls.forEach(c => this.classList._classes.delete(c)),
      toggle: (c, force) => {
        if (force === undefined) {
          if (this.classList._classes.has(c)) this.classList._classes.delete(c);
          else this.classList._classes.add(c);
        } else if (force) this.classList._classes.add(c);
        else this.classList._classes.delete(c);
      },
      contains: c => this.classList._classes.has(c)
    };
    this.style = {};
    this.dataset = {};
    this.textContent = "";
    this._innerHTML = "";
    this.listeners = new Map();
    this.paused = false;
    this.src = "";
  }

  get innerHTML() { return this._innerHTML; }
  set innerHTML(val) {
    this._innerHTML = String(val);
    this.children.forEach(c => { c.parentNode = null; });
    this.children = [];
    if (!this._innerHTML) return;

    const tagRegex = /<([a-z0-9-]+)([^>]*)>/gi;
    let match;
    while ((match = tagRegex.exec(this._innerHTML)) !== null) {
      const tagName = match[1].toLowerCase();
      if (["svg", "path", "circle", "polyline", "line", "rect", "polygon", "br", "hr"].includes(tagName)) continue;
      const attrsStr = match[2] || "";
      const child = new FakeDOMElement(tagName);
      const classMatch = attrsStr.match(/class=["']([^"']+)["']/);
      if (classMatch) classMatch[1].split(/\s+/).filter(Boolean).forEach(c => child.classList.add(c));
      const idMatch = attrsStr.match(/id=["']([^"']+)["']/);
      if (idMatch) child.id = idMatch[1];
      const srcMatch = attrsStr.match(/src=["']([^"']+)["']/);
      if (srcMatch) { child.src = srcMatch[1]; child.attributes.set("src", srcMatch[1]); }
      const vdMatch = attrsStr.match(/data-video-id=["']([^"']+)["']/);
      if (vdMatch) child.dataset.videoId = vdMatch[1];
      this.appendChild(child);
    }
  }

  get id() { return this.attributes.get("id") || ""; }
  set id(val) { this.attributes.set("id", String(val)); }

  get className() { return Array.from(this.classList._classes).join(" "); }
  set className(val) {
    this.classList._classes.clear();
    if (val) String(val).split(/\s+/).filter(Boolean).forEach(c => this.classList._classes.add(c));
  }

  get firstElementChild() { return this.children[0] || null; }

  setAttribute(k, v) {
    this.attributes.set(k, String(v));
    if (k === "class") this.className = String(v);
  }
  getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
  hasAttribute(k) { return this.attributes.has(k); }
  removeAttribute(k) { this.attributes.delete(k); }

  contains(target) {
    let curr = target;
    while (curr) {
      if (curr === this) return true;
      curr = curr.parentNode;
    }
    return false;
  }

  appendChild(child) {
    if (child && child._frag) {
      child.children.slice().forEach(x => this.appendChild(x));
      child.children = [];
      return child;
    }
    if (child.parentNode && child.parentNode !== this) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  insertBefore(newChild, refChild) {
    if (newChild && newChild._frag) {
      newChild.children.slice().forEach(x => this.insertBefore(x, refChild));
      newChild.children = [];
      return newChild;
    }
    const idx = this.children.indexOf(refChild);
    newChild.parentNode = this;
    if (idx >= 0) this.children.splice(idx, 0, newChild);
    else this.children.push(newChild);
    return newChild;
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      child.parentNode = null;
      this.children.splice(idx, 1);
    }
    return child;
  }

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  addEventListener(evt, fn) {
    if (!this.listeners.has(evt)) this.listeners.set(evt, []);
    this.listeners.get(evt).push(fn);
  }

  dispatchEvent(event) {
    const fns = this.listeners.get(event.type) || [];
    fns.forEach(fn => fn(event));
  }

  click() {
    this.dispatchEvent({ type: "click", stopPropagation() {}, preventDefault() {} });
  }

  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }

  querySelectorAll(sel) {
    const parts = sel.split(",").map(s => s.trim()).filter(Boolean);
    const matches = [];
    const matchSingle = (node, s) => {
      if (s.startsWith(".")) return node.classList.contains(s.slice(1));
      if (s.startsWith("#")) return node.id === s.slice(1);
      const m = s.match(/^([a-z0-9-]+)?(\.[a-z0-9_-]+)?(?:\[data-video-id="([^"]+)"\])?$/i);
      if (m && (m[1] || m[2] || m[3])) {
        if (m[1] && node.tagName.toLowerCase() !== m[1].toLowerCase()) return false;
        if (m[2] && !node.classList.contains(m[2].slice(1))) return false;
        if (m[3] && node.dataset.videoId !== m[3]) return false;
        return true;
      }
      return node.tagName.toLowerCase() === s.toLowerCase();
    };
    const walk = (node) => {
      if (node !== this && parts.some(p => matchSingle(node, p))) matches.push(node);
      for (const child of node.children) walk(child);
    };
    walk(this);
    return matches;
  }

  closest(sel) {
    let curr = this;
    while (curr) {
      if (sel === "button" && curr.tagName === "BUTTON") return curr;
      if (sel === "a" && curr.tagName === "A") return curr;
      if (sel.startsWith(".") && curr.classList.contains(sel.slice(1))) return curr;
      curr = curr.parentNode;
    }
    return null;
  }

  play() { this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
  load() {}
  focus() {}
  scrollTo() {}
  scrollIntoView() {}
}
