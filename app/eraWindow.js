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

    // Pure Gregorian month length (avoids Date.UTC's 0-99 -> 1900-1999 year
    // mapping for compact stamps with tiny years).
    function isLeapYear(year) {
        return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    }

    function daysInMonth(year, month) {
        if (month === 2) return isLeapYear(year) ? 29 : 28;
        return [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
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

    const STAMP_RE = /^(\d{4})(\d{2})(\d{2})$/;
    const DASHED_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
    const INSTANT_RE = /^(\d{4})-(\d{2})-(\d{2})[Tt ]\d{2}:\d{2}/;
    // Below this magnitude a number is epoch seconds, above it epoch ms.
    const EPOCH_MS_FLOOR = 1e11;

    function validDate(y, mo, d) {
        return mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
    }

    function utcStamp(ms) {
        const d = new Date(ms);
        if (!isFinite(d.getTime())) return null;
        const y = d.getUTCFullYear();
        if (y < 0 || y > 9999) return null;
        return `${String(y).padStart(4, "0")}${PAD(d.getUTCMonth() + 1)}${PAD(d.getUTCDate())}`;
    }

    // Accepts YYYYMMDD, YYYY-MM-DD, a full ISO instant (its UTC date) or an
    // epoch number in ms or seconds. Returns YYYYMMDD, or null for anything else.
    function normalizeStamp(value) {
        if (typeof value === "number") {
            if (!isFinite(value)) return null;
            return utcStamp(Math.abs(value) < EPOCH_MS_FLOOR ? value * 1000 : value);
        }
        if (typeof value !== "string") return null;
        const v = value.trim();
        const plain = STAMP_RE.exec(v) || DASHED_RE.exec(v);
        if (plain) {
            if (!validDate(Number(plain[1]), Number(plain[2]), Number(plain[3]))) return null;
            return `${plain[1]}${plain[2]}${plain[3]}`;
        }
        const instant = INSTANT_RE.exec(v);
        if (!instant) return null;
        if (!validDate(Number(instant[1]), Number(instant[2]), Number(instant[3]))) return null;
        const t = Date.parse(v);
        return isFinite(t) ? utcStamp(t) : null;
    }

    // Removes every valid before:/after: token from `text` and returns
    // { text, after, before } where bounds are inclusive YYYYMMDD stamps and
    // the last token per bound wins. Invalid tokens are left in `text`.
    function parse(text, nowMs) {
        const input = typeof text === "string" ? text : (text == null ? "" : String(text));
        let after = null;
        let before = null;
        let afterToken = null;
        let beforeToken = null;

        const out = input.replace(TOKEN_RE, (whole, keyword, dateText) => {
            const bound = keyword.toLowerCase();
            const stamp = tokenToStamp(dateText, bound, nowMs);
            if (stamp === null) return whole; // invalid -> untouched
            if (bound === "after") {
                after = stamp;
                afterToken = dateText;
            } else {
                before = stamp;
                beforeToken = dateText;
            }
            return " ";
        });

        // Re-expand swapped raw tokens under their swapped roles so bare-year
        // or year-month inversions keep their full inclusive spans.
        if (after && before && after > before) {
            after = tokenToStamp(beforeToken, "after", nowMs);
            before = tokenToStamp(afterToken, "before", nowMs);
        }

        return {
            text: out.replace(/\s+/g, " ").trim(),
            after,
            before,
        };
    }

    // Normalizes raw.after/raw.before to YYYYMMDD (accepting YYYYMMDD,
    // YYYY-MM-DD, ISO instants via UTC date, epoch ms or seconds) and swaps
    // an inverted after > before pair. Unparseable bounds become null.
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
        const normalized = normalizeStamp(value);
        if (normalized !== null) return normalized;
        if (typeof value !== "string") return null;
        const s = value.trim();
        if (!s || /^\d{4}-\d{2}-\d{2}/.test(s) || /^\d{8}$/.test(s)) return null;
        const t = Date.parse(s);
        return isFinite(t) ? utcStamp(t) : null;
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
