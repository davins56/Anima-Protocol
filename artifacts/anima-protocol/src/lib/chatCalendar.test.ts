import { describe, expect, it } from "vitest";
import { buildCalendarDays, localYmd, monthGrid, upcomingFrom, type CalendarEntry } from "./chatCalendar";

const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).toISOString();

describe("buildCalendarDays", () => {
  it("puts messages, recaps and plans on their local days", () => {
    const entries: CalendarEntry[] = [
      { id: "r1", kind: "recap", session_id: "s1", summary: "They planned a trip.", occurred_at: at(2026, 12, 3) },
      { id: "r0", kind: "recap", session_id: "s1", summary: "", occurred_at: at(2026, 12, 3) },
      { id: "u1", kind: "upcoming", session_id: "s1", title: "Beach day", date: "2026-12-12", occurred_at: at(2026, 12, 3) },
      { id: "u2", kind: "upcoming", session_id: "s1", title: "Someday", date: null, occurred_at: at(2026, 12, 4) },
    ];
    const days = buildCalendarDays({
      entries,
      messagesBySession: {
        s1: [
          { role: "user", content: "Let's go to the beach [mood: happy] next week", created_date: at(2026, 12, 3, 9) },
          { role: "assistant", content: "Yes!", created_date: at(2026, 12, 3, 9) },
          { role: "system", content: "x", created_date: at(2026, 12, 3, 9) },
          { role: "user", content: "hi", created_date: at(2026, 12, 4, 9) },
        ],
      },
    });
    const d3 = days.get("2026-12-03")!;
    expect(d3.messageCount).toBe(2);
    expect(d3.snippets).toEqual(["Let's go to the beach next week"]);
    expect(d3.recaps.map((r) => r.id)).toEqual(["r1"]);
    expect(days.get("2026-12-12")!.upcoming.map((u) => u.id)).toEqual(["u1"]);
    expect(days.get("2026-12-04")!.upcoming.map((u) => u.id)).toEqual(["u2"]);
    expect(days.get("2026-12-04")!.snippets).toEqual([]); // too short to quote
  });
});

describe("monthGrid / upcomingFrom", () => {
  it("covers the month in 6 Sunday-first weeks", () => {
    const g = monthGrid(2026, 11); // December 2026 starts on a Tuesday
    expect(g).toHaveLength(42);
    expect(g[0]).toEqual({ date: "2026-11-29", inMonth: false });
    expect(g[2]).toEqual({ date: "2026-12-01", inMonth: true });
    expect(localYmd("not a date")).toBe("");
  });

  it("lists plans from today on, soonest first", () => {
    const list = upcomingFrom(
      [
        { id: "a", kind: "upcoming", date: "2026-12-20" },
        { id: "b", kind: "upcoming", date: "2026-12-01" },
        { id: "c", kind: "upcoming", date: "2026-12-06" },
        { id: "d", kind: "upcoming", date: null },
        { id: "e", kind: "recap" },
      ],
      "2026-12-05",
    );
    expect(list.map((e) => e.id)).toEqual(["c", "a", "d"]);
  });
});
