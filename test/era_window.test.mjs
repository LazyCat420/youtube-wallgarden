// Era window parser: before:/after: tokens -> published_after/published_before.
// Self-boots app/eraWindow.js in a bare VM with no DOM, no shared harness.
import assert from "node:assert";
import fs from "node:fs";
import vm from "node:vm";

console.log("Running Era Window Tests...");

const src = fs.readFileSync(new URL("../app/eraWindow.js", import.meta.url), "utf8");
const ctx = vm.createContext({ console, window: {} });
vm.runInContext(src, ctx);

const WGEraWindow = vm.runInContext("WGEraWindow", ctx);
assert.ok(WGEraWindow, "global WGEraWindow must exist");
assert.strictEqual(ctx.window.WGEraWindow, WGEraWindow, "WGEraWindow must also hang off window");
assert.strictEqual(typeof ctx.document, "undefined", "module must not touch the DOM at load");

const NOW = Date.UTC(2026, 0, 15);
// VM-realm objects carry a foreign Object.prototype; compare plain shapes.
const plain = (v) => JSON.parse(JSON.stringify(v));

// 1. Token stripping + whitespace collapse.
{
    const r = WGEraWindow.parse("lofi beats before:2015 vinyl", NOW);
    assert.strictEqual(r.text, "lofi beats vinyl");
    assert.strictEqual(r.before, "20151231");
    assert.strictEqual(r.after, null);

    const messy = WGEraWindow.parse("  lofi   beats   before:2015    vinyl  ", NOW);
    assert.strictEqual(messy.text, "lofi beats vinyl", "whitespace collapses around the stripped token");

    const casey = WGEraWindow.parse("Lo-Fi BEFORE : 2015", NOW);
    assert.strictEqual(casey.text, "Lo-Fi");
    assert.strictEqual(casey.before, "20151231");
    console.log("✅ token stripped, whitespace collapsed");
}

// 2. Multiple tokens and last-one-wins per bound.
{
    const r = WGEraWindow.parse("after:2008 before:2015", NOW);
    assert.strictEqual(r.text, "");
    assert.strictEqual(r.after, "20080101");
    assert.strictEqual(r.before, "20151231");

    const twice = WGEraWindow.parse("after:2005 tape after:2010", NOW);
    assert.strictEqual(twice.after, "20100101", "last after: wins");
    assert.strictEqual(twice.text, "tape");
    console.log("✅ multiple tokens parsed, last wins");
}

// 3. Month / day precision: end-of-period vs start-of-period.
{
    assert.strictEqual(WGEraWindow.parse("before:2015-03", NOW).before, "20150331");
    assert.strictEqual(WGEraWindow.parse("after:2010-03", NOW).after, "20100301");
    assert.strictEqual(WGEraWindow.parse("before:2015-03-08", NOW).before, "20150308");
    assert.strictEqual(WGEraWindow.parse("after:2010-12-31", NOW).after, "20101231");
    assert.strictEqual(WGEraWindow.parse("before:2016-02", NOW).before, "20160229", "leap February");
    assert.strictEqual(WGEraWindow.parse("before:2015-13", NOW).before, null, "month 13 is invalid");
    assert.strictEqual(WGEraWindow.parse("before:2015-02-30", NOW).before, null, "Feb 30 is invalid");
    console.log("✅ month/day precision maps correctly");
}

// 4. Invalid tokens stay in the text and yield null.
{
    const words = WGEraWindow.parse("rock before:yesterday", NOW);
    assert.strictEqual(words.before, null);
    assert.strictEqual(words.text, "rock before:yesterday");

    const early = WGEraWindow.parse("jazz after:1799", NOW);
    assert.strictEqual(early.after, null);
    assert.strictEqual(early.text, "jazz after:1799", "year < 1800 stays put");

    const mixed = WGEraWindow.parse("before:1799 after:2010", NOW);
    assert.strictEqual(mixed.before, null);
    assert.strictEqual(mixed.after, "20100101");
    assert.strictEqual(mixed.text, "before:1799", "only the valid token is removed");
    console.log("✅ invalid tokens survive untouched");
}

// 5. Future years beyond now + 2 are rejected.
{
    assert.strictEqual(WGEraWindow.parse("before:2029", NOW).before, null);
    assert.strictEqual(WGEraWindow.parse("before:2028", NOW).before, "20281231", "now+2 is allowed");
    assert.strictEqual(WGEraWindow.parse("before:2028", NOW).text, "", "an allowed year is stripped");
    assert.strictEqual(WGEraWindow.parse("before:2029", NOW).text, "before:2029");
    console.log("✅ year ceiling enforced");
}

// 6. describe() labels.
{
    assert.strictEqual(WGEraWindow.describe({ after: "20100101", before: "20151231" }), "2010 \u2014 2015");
    assert.strictEqual(WGEraWindow.describe({ before: "20151231" }), "before 2015");
    assert.strictEqual(WGEraWindow.describe({ after: "20190101" }), "after 2019");
    assert.strictEqual(WGEraWindow.describe(null), "");
    assert.strictEqual(WGEraWindow.describe({ after: null, before: null }), "");
    console.log("✅ describe() labels");
}

// 7. applyToBody: copy, no null keys, YYYYMMDD when set.
{
    const body = { query: "lofi", limit: 30 };
    const out = WGEraWindow.applyToBody(body, { after: null, before: "20151231" });
    assert.deepStrictEqual(plain(out), { query: "lofi", limit: 30, published_before: "20151231" });
    assert.ok(!("published_after" in out), "null after must not become a key");
    assert.deepStrictEqual(body, { query: "lofi", limit: 30 }, "input body is not mutated");

    const both = WGEraWindow.applyToBody({ query: "x" }, { after: "20100101", before: "20151231" });
    assert.deepStrictEqual(plain(both), {
        query: "x",
        published_after: "20100101",
        published_before: "20151231",
    });
    console.log("✅ applyToBody omits nulls and copies the body");
}

// 8. rangeFrom swaps out-of-order bounds and normalizes.
{
    const r = WGEraWindow.rangeFrom({ after: "20160101", before: "20100101" });
    assert.deepStrictEqual(plain(r), { after: "20100101", before: "20160101" });

    const dashed = WGEraWindow.rangeFrom({ after: "2010-01-01", before: "2015-12-31" });
    assert.deepStrictEqual(plain(dashed), { after: "20100101", before: "20151231" });

    const junk = WGEraWindow.rangeFrom({ after: "nope", before: "20151301" });
    assert.deepStrictEqual(plain(junk), { after: null, before: null });
    console.log("✅ rangeFrom swaps and normalizes");
}

// 9. matches() over date strings, epoch ms, and missing dates.
{
    assert.strictEqual(WGEraWindow.matches("2014-06-01", { before: "20151231" }), true);
    assert.strictEqual(WGEraWindow.matches("2016-06-01", { before: "20151231" }), false);
    assert.strictEqual(WGEraWindow.matches("2016-01-01T00:00:00Z", { before: "20151231" }), false);
    assert.strictEqual(WGEraWindow.matches(Date.UTC(2010, 5, 1), { after: "20100101" }), true);
    assert.strictEqual(WGEraWindow.matches(Date.UTC(2009, 5, 1), { after: "20100101" }), false);

    assert.strictEqual(WGEraWindow.matches(null, { after: "20100101" }), false);
    assert.strictEqual(WGEraWindow.matches(undefined, { after: "20100101" }), false);
    assert.strictEqual(WGEraWindow.matches("", { before: "20151231" }), false);
    assert.strictEqual(WGEraWindow.matches("not-a-date", { before: "20151231" }), false);
    assert.strictEqual(WGEraWindow.matches("2014-06-01", null), true);
    assert.strictEqual(WGEraWindow.matches(null, null), true);

    const parsed = WGEraWindow.parse("dub before:2015", NOW);
    assert.strictEqual(WGEraWindow.matches("2014-02-02", parsed), true);
    assert.strictEqual(WGEraWindow.matches(null, parsed), false);
    console.log("✅ matches() range semantics");
}

// 10. rangeFrom accepts every stamp shape callers hand it, rejects the rest.
{
    const iso = WGEraWindow.rangeFrom({ after: "2020-01-01T00:00:00Z", before: "2021-06-30T23:59:59.999Z" });
    assert.deepStrictEqual(plain(iso), { after: "20200101", before: "20210630" }, "ISO instants map to their UTC date");

    const offset = WGEraWindow.rangeFrom({ after: "2020-01-01T00:30:00+02:00" });
    assert.strictEqual(offset.after, "20191231", "an offset instant uses the UTC date");

    const epoch = WGEraWindow.rangeFrom({ after: Date.UTC(2020, 0, 1), before: Date.UTC(2021, 0, 1) / 1000 });
    assert.deepStrictEqual(plain(epoch), { after: "20200101", before: "20210101" }, "epoch ms and seconds");

    assert.strictEqual(WGEraWindow.rangeFrom({ after: " 2020-01-01 " }).after, "20200101");
    assert.strictEqual(WGEraWindow.rangeFrom({ after: "20200101" }).after, "20200101");

    for (const bad of [
        "2020", "2020-01", "2020-0101", "20-200101", "2020-1-1", "2020/01/01", "January 1, 2020",
        "2020-02-30", "2020-02-30T00:00:00Z", "2020-13-01T00:00:00Z", "2020-01-01Tgarbage",
        "", "1577836800", NaN, Infinity, 8.64e15 + 1, true, {}, [], null, undefined
    ]) {
        assert.strictEqual(WGEraWindow.rangeFrom({ after: bad }).after, null, `rejects ${String(bad)}`);
    }

    assert.strictEqual(WGEraWindow.isActive({ after: "2020-01-01T00:00:00Z" }), true);
    assert.strictEqual(WGEraWindow.describe({ after: "2020-01-01T00:00:00Z" }), "after 2020");
    assert.deepStrictEqual(
        plain(WGEraWindow.applyToBody({ query: "x" }, { after: "2020-01-01T00:00:00Z" })),
        { query: "x", published_after: "20200101" }
    );
    assert.strictEqual(WGEraWindow.matches("2019-06-01", { after: "2020-01-01T00:00:00Z" }), false);
    assert.strictEqual(WGEraWindow.matches("2020-06-01", { after: "2020-01-01T00:00:00Z" }), true);
    console.log("✅ rangeFrom accepts YYYYMMDD, dashed, ISO instants and epochs");
}

// 11. Gregorian leap-year rules (incl. low years) for month lengths/stamps.
{
    assert.strictEqual(WGEraWindow.rangeFrom({ after: "2000-02-29" }).after, "20000229", "2000 is divisible by 400");
    assert.strictEqual(WGEraWindow.rangeFrom({ after: "1900-02-29" }).after, null, "1900 is not a leap year");
    assert.strictEqual(WGEraWindow.rangeFrom({ after: "2100-02-29" }).after, null, "2100 is not a leap year");
    assert.strictEqual(WGEraWindow.rangeFrom({ after: "2024-02-29" }).after, "20240229");
    assert.strictEqual(WGEraWindow.rangeFrom({ after: "0000-02-29" }).after, "00000229",
        "year 0 is divisible by 400; compact stamp is zero-padded to 8 digits");
    assert.strictEqual(WGEraWindow.rangeFrom({ after: "0001-02-29" }).after, null, "year 1 is not a leap year");
    assert.strictEqual(WGEraWindow.rangeFrom({ after: "0012-02-29" }).after, "00120229", "low leap year is zero-padded");
    assert.strictEqual(WGEraWindow.rangeFrom({ after: "0099-02-29" }).after, null, "year 99 is not a leap year");
    assert.strictEqual(WGEraWindow.rangeFrom({ after: "0400-02-29" }).after, "04000229");
    assert.strictEqual(WGEraWindow.rangeFrom({ after: "0401-02-29" }).after, null);

    // parse() keeps the >=1800 policy and uses the same leap/month-end rules.
    assert.strictEqual(WGEraWindow.parse("before:0000", NOW).before, null, "years below 1800 stay rejected by tokens");
    assert.strictEqual(WGEraWindow.parse("before:1800-02-29", NOW).before, null, "1800 is not a leap year");
    assert.strictEqual(WGEraWindow.parse("before:1800-02", NOW).before, "18000228");
    assert.strictEqual(WGEraWindow.parse("before:2000-02", NOW).before, "20000229");
    assert.strictEqual(WGEraWindow.parse("before:1900-02", NOW).before, "19000228");
    assert.strictEqual(WGEraWindow.parse("before:2024-02", NOW).before, "20240229");
    console.log("✅ Gregorian leap-year/month-end rules and low-year compact stamps");
}

// 12. Inverted bare-year / year-month tokens re-expand under swapped roles.
{
    const invYear = WGEraWindow.parse("lofi after:2020 before:2015", NOW);
    assert.strictEqual(invYear.text, "lofi");
    assert.strictEqual(invYear.after, "20150101", "swapped bare year starts Jan 1");
    assert.strictEqual(invYear.before, "20201231", "swapped bare year ends Dec 31");

    const invMonth = WGEraWindow.parse("after:2020-05 before:2015-03", NOW);
    assert.strictEqual(invMonth.after, "20150301");
    assert.strictEqual(invMonth.before, "20200531");
    console.log("✅ inverted bare-year and year-month tokens preserve full inclusive span");
}

// 13. publishedStamp delegates to normalizeStamp (UTC offsets, YYYYMMDD, rejects malformed ISO).
{
    assert.strictEqual(WGEraWindow.matches("20200101", { after: "20200101", before: "20200101" }), true);
    assert.strictEqual(WGEraWindow.matches("2020-01-01T00:30:00+02:00", { before: "20191231" }), true,
        "offset instant normalizes to UTC date 20191231");
    assert.strictEqual(WGEraWindow.matches("2020-01-01T00:30:00+02:00", { after: "20200101" }), false);
    assert.strictEqual(WGEraWindow.matches("2020-01-01Tgarbage", { after: "20190101" }), false,
        "malformed ISO string is rejected");
    assert.strictEqual(WGEraWindow.matches("2020-02-30", { after: "20190101" }), false);
    assert.strictEqual(WGEraWindow.matches("June 1, 2014 UTC", { after: "20140101", before: "20141231" }), true);
    assert.strictEqual(WGEraWindow.matches(Date.UTC(2014, 5, 1) / 1000, { after: "20140101", before: "20141231" }), true,
        "epoch seconds supported");
    console.log("✅ publishedStamp handles UTC offsets, YYYYMMDD, epochs, and rejects malformed ISO");
}

console.log("\nAll Era Window tests passed.");
