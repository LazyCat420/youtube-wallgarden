// ============================================================
//  Wallgarden Era Window
//  Parses YouTube-ish `before:YYYY` / `after:YYYY` search tokens into
//  the scraper's published_after / published_before params.
//
//  Classic script, no DOM access, no side effects at load.
//  One global namespace: WGEraWindow.
// ============================================================
(function (root) {
    "use strict";

    // A candidate token: keyword, optional spaces, colon, then a run of
    // non-space characters (delimiters trimmed by the date parser).
    // Anything that does not parse as a supported date stays in the text.
    const TOKEN_RE = /\b(before|after)\s*:\s*([^\s,;)\]]+)/gi;
    const DATE_RE = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/;
    const MIN_YEAR = 1800;
    const MAX_YEAR_AHEAD = 2;
    const PAD = (n) => (n < 10 ? "0" + n : String(n));

    function currentYear(nowMs) {
        const t = typeof nowMs === "number" && isFinite(nowMs) ? nowMs : Date.now();
        return new Date(t).getUTCFullYear();
    }

    function validYear(year, nowMs) {
        return year >= MIN_YEAR && year <= currentYear(nowMs) + MAX_YEAR_AHEAD;
    }

    function daysInMonth(year, month) {
        return new Date(Date.UTC(year, month, 0)).getUTCDate();
    }

    // Returns YYYYMMDD or null. `bound` is "after" (start of period) or
    // "before" (end of period).
    function tokenToStamp(dateText, bound, nowMs) {
        const m = DATE_RE.exec(dateText);
        if (!m) return null;
        const year = Number(m[1]);
        if (!validYear(year, nowMs)) return null;
        let month = m[2] === undefined ? null : Number(m[2]);
        let day = m[3] === undefined ? null : Number(m[3]);

        if (month !== null && (month < 1 || month > 12)) return null;

        if (month === null) {
            // Bare year: whole-year window.
            return bound === "after" ? `${year}0101` : `${year}1231`;
        }
        if (day === null) {
            // Year-month: first or last day of that month.
            return bound === "after"
                ? `${year}${PAD(month)}01`
                : `${year}${PAD(month)}${PAD(daysInMonth(year, month))}`;
        }
        // Full date: inclusive on both ends.
        if (day < 1 || day > daysInMonth(year, month)) return null;
        return `${year}${PAD(month)}${PAD(day)}`;
    }

    // YYYYMMDD string or null.
    function normalizeStamp(value) {
        if (typeof value !== "string") return null;
        const v = value.replace(/-/g, "");
        if (!/^\d{8}$/.test(v)) return null;
        const y = Number(v.slice(0, 4));
        const mo = Number(v.slice(4, 6));
        const d = Number(v.slice(6, 8));
        if (mo < 1 || mo > 12) return null;
        if (d < 1 || d > daysInMonth(y, mo)) return null;
        return v;
    }

    function parse(text, nowMs) {
        const input = typeof text === "string" ? text : (text == null ? "" : String(text));
        let after = null;
        let before = null;

        const out = input.replace(TOKEN_RE, (whole, keyword, dateText) => {
            const bound = keyword.toLowerCase();
            const stamp = tokenToStamp(dateText, bound, nowMs);
            if (stamp === null) return whole; // invalid -> untouched
            if (bound === "after") after = stamp;
            else before = stamp;
            return " ";
        });

        return {
            text: out.replace(/\s+/g, " ").trim(),
            after,
            before,
        };
    }

    function rangeFrom(raw) {
        const src = raw && typeof raw === "object" ? raw : {};
        let after = normalizeStamp(src.after);
        let before = normalizeStamp(src.before);
        if (after && before && after > before) {
            const swap = after;
            after = before;
            before = swap;
        }
        return { after, before };
    }

    function isActive(range) {
        if (!range || typeof range !== "object") return false;
        const r = rangeFrom(range);
        return !!(r.after || r.before);
    }

    function describe(range) {
        const r = rangeFrom(range);
        if (!r.after && !r.before) return "";
        if (r.after && r.before) {
            const ay = r.after.slice(0, 4);
            const by = r.before.slice(0, 4);
            return ay === by ? ay : `${ay} \u2014 ${by}`;
        }
        if (r.before) return `before ${r.before.slice(0, 4)}`;
        return `after ${r.after.slice(0, 4)}`;
    }

    function applyToBody(body, range) {
        const out = Object.assign({}, body && typeof body === "object" ? body : {});
        const r = rangeFrom(range);
        if (r.after) out.published_after = r.after;
        if (r.before) out.published_before = r.before;
        return out;
    }

    // Date -> YYYYMMDD, or null when the value carries no usable date.
    function publishedStamp(value) {
        if (typeof value === "number") {
            if (!isFinite(value)) return null;
            const d = new Date(value);
            if (!isFinite(d.getTime())) return null;
            return `${d.getUTCFullYear()}${PAD(d.getUTCMonth() + 1)}${PAD(d.getUTCDate())}`;
        }
        if (typeof value !== "string") return null;
        const s = value.trim();
        if (!s) return null;
        const plain = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
        if (plain) {
            const y = Number(plain[1]);
            const mo = Number(plain[2]);
            const d = Number(plain[3]);
            if (mo < 1 || mo > 12) return null;
            if (d < 1 || d > daysInMonth(y, mo)) return null;
            return `${plain[1]}${plain[2]}${plain[3]}`;
        }
        const t = Date.parse(s);
        if (!isFinite(t)) return null;
        const d = new Date(t);
        return `${d.getUTCFullYear()}${PAD(d.getUTCMonth() + 1)}${PAD(d.getUTCDate())}`;
    }

    function matches(publishedIso, range) {
        const r = rangeFrom(range);
        if (!r.after && !r.before) return true;
        const stamp = publishedStamp(publishedIso);
        if (stamp === null) return false;
        if (r.after && stamp < r.after) return false;
        if (r.before && stamp > r.before) return false;
        return true;
    }

    const api = {
        parse,
        rangeFrom,
        isActive,
        describe,
        applyToBody,
        matches,
    };

    if (typeof root !== "undefined" && root) root.WGEraWindow = api;
    if (typeof globalThis !== "undefined") globalThis.WGEraWindow = api;
})(typeof window !== "undefined" ? window : undefined);
