// Shared lightweight DOM stub for Discover node:vm unit tests.
export function makeFragment() {
    return {
        tagName: "#fragment",
        _isFrag: true,
        children: [],
        appendChild(child) {
            if (child) this.children.push(child);
            return child;
        }
    };
}

export function makeEl(tag, id = "") {
    const attrs = Object.create(null);
    const listeners = [];
    const live = (type) => listeners.filter((l) => l.type === type && !(l.signal && l.signal.aborted));
    const el = {
        tagName: String(tag || "div").toUpperCase(),
        id,
        className: "",
        textContent: "",
        value: "",
        hidden: false,
        disabled: false,
        type: "",
        style: {},
        children: [],
        classList: {
            add() {},
            remove() {},
            toggle() {},
            contains() { return false; }
        },
        get firstChild() { return el.children[0] || null; },
        setAttribute(k, v) { attrs[k] = String(v); },
        getAttribute(k) { return k in attrs ? attrs[k] : null; },
        removeAttribute(k) { delete attrs[k]; },
        appendChild(child) {
            if (!child) return child;
            if (child._isFrag || child.tagName === "#fragment") {
                const items = child.children.splice(0);
                items.forEach((c) => { c.parentElement = el; el.children.push(c); });
                return child;
            }
            child.parentElement = el;
            el.children.push(child);
            return child;
        },
        insertBefore(child, ref) {
            if (!child) return child;
            const idx = ref === undefined ? 0 : el.children.indexOf(ref);
            if (idx === -1) return el.appendChild(child);
            if (child._isFrag || child.tagName === "#fragment") {
                const items = child.children.splice(0);
                items.forEach((c) => { c.parentElement = el; });
                el.children.splice(idx, 0, ...items);
                return child;
            }
            child.parentElement = el;
            el.children.splice(idx, 0, child);
            return child;
        },
        removeChild(child) {
            const idx = el.children.indexOf(child);
            if (idx !== -1) el.children.splice(idx, 1);
            return child;
        },
        addEventListener(type, fn, opts) {
            listeners.push({ type, fn, signal: opts && opts.signal ? opts.signal : null });
        },
        removeEventListener(type, fn) {
            const idx = listeners.findIndex((l) => l.type === type && l.fn === fn);
            if (idx !== -1) listeners.splice(idx, 1);
        },
        listenerCount: (type) => live(type).length,
        dispatch(type, event) { live(type).forEach((l) => l.fn(event)); }
    };
    return el;
}
