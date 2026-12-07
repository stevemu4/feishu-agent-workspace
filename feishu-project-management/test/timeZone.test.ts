import assert from "node:assert/strict";
import test from "node:test";
import { configureProcessTimeZone } from "../src/core/timeZone.ts";
import { differenceInCalendarDays, normalizeMentionedDate, parseDateOnly, toDateOnly } from "../src/core/dates.ts";

test("default timezone aligns relative dates with Shanghai across UTC midnight", () => {
  const previous = process.env.TZ;
  try {
    delete process.env.TZ;
    assert.equal(configureProcessTimeZone("Asia/Shanghai"), "Asia/Shanghai");
    const now = new Date("2026-09-19T16:30:00Z");
    assert.equal(toDateOnly(now), "2026-09-20");
    assert.equal(normalizeMentionedDate("明天", now), "2026-09-21");
    assert.equal(differenceInCalendarDays(parseDateOnly("2026-09-21"), now), 1);
    assert.equal(toDateOnly(parseDateOnly("2026-01-01")), "2026-01-01");
  } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
});

test("explicit timezone wins and calendar-day arithmetic survives DST", () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = "America/Los_Angeles";
    assert.equal(configureProcessTimeZone("Asia/Shanghai"), "America/Los_Angeles");
    assert.equal(differenceInCalendarDays(parseDateOnly("2026-03-09"), parseDateOnly("2026-03-08")), 1);
    assert.equal(normalizeMentionedDate("明天", parseDateOnly("2026-03-08")), "2026-03-09");
    process.env.TZ = "invalid/test-zone";
    assert.throws(() => configureProcessTimeZone("Asia/Shanghai"), RangeError);
  } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
});
