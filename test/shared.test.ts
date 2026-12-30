import assert from "node:assert/strict";
import test from "node:test";
import { firstMonthly, localNow, nextMonthly, weekdayOf, weekOf } from "../src/shared/dates.ts";
import { PALETTE, tooAlike, tooDark } from "../src/shared/colors.ts";
import { splitLinks } from "../src/shared/links.ts";
import { rebalance, settle, splitEqually } from "../src/shared/money.ts";
import { initials } from "../src/shared/names.ts";
import { payOptions } from "../src/shared/pay.ts";
import { readReceiptText } from "../src/shared/receipt.ts";
import { describe, slots, startFrom, type Schedule } from "../src/shared/schedule.ts";

test("weeks turn over on Monday, including across a new year", () => {
  assert.equal(weekdayOf("2026-12-28"), 0);
  assert.equal(weekOf("2027-01-03"), weekOf("2026-12-28"));
  assert.equal(weekOf("2027-01-04"), weekOf("2026-12-28") + 1);
});

test("a bill on the 31st falls on the last day of short months, then returns to the 31st", () => {
  assert.equal(nextMonthly("2027-01-31", 31), "2027-02-28");
  assert.equal(nextMonthly("2027-02-28", 31), "2027-03-31");
  assert.equal(nextMonthly("2026-12-31", 31), "2027-01-31");
  assert.equal(firstMonthly("2027-02-10", 9), "2027-03-09");
  assert.equal(firstMonthly("2027-02-10", 10), "2027-02-10");
});

test("the date and hour follow the house's timezone", () => {
  assert.deepEqual(localNow("Pacific/Auckland", new Date("2026-12-28T11:30:00Z")), { date: "2026-12-29", hour: 0 });
});

test("odd pennies are never lost and start with the payer", () => {
  assert.deepEqual(splitEqually(1000, [1, 2, 3], 3), [{ memberId: 3, amount: 334 }, { memberId: 1, amount: 333 }, { memberId: 2, amount: 333 }]);
  assert.equal(splitEqually(2, [1, 2, 3], 9).reduce((t, s) => t + s.amount, 0), 2);
});

test("settling clears every balance in at most n-1 payments", () => {
  const start = new Map([[1, 500], [2, -300], [3, -900], [4, 700]]);
  const left = new Map(start);
  const transfers = settle(start);
  for (const t of transfers) {
    left.set(t.from, left.get(t.from)! + t.amount);
    left.set(t.to, left.get(t.to)! - t.amount);
  }
  assert.ok(transfers.length <= 3);
  assert.deepEqual([...left.values()], [0, 0, 0, 0]);
});

test("every palette colour can be used at the same time", () => {
  PALETTE.forEach((a, i) => {
    assert.ok(!tooDark(a.hex), a.name);
    for (const b of PALETTE.slice(i + 1)) assert.ok(!tooAlike(a.hex, b.hex), `${a.name} and ${b.name}`);
  });
});

test("schedules land on the right dates", () => {
  const first = (s: Schedule, from: string, n = 3) => {
    const start = startFrom(s, from);
    const dates: string[] = [];
    for (const slot of slots(s, "time", start, start)) {
      assert.equal(slot.index, dates.length);
      dates.push(slot.date);
      if (dates.length === n) return dates;
    }
  };
  assert.deepEqual(first({ kind: "week", every: 1, days: [0, 3] }, "2026-12-30"), ["2026-12-31", "2027-01-04", "2027-01-07"]);
  assert.deepEqual(first({ kind: "week", every: 2, days: [1] }, "2026-12-30"), ["2027-01-05", "2027-01-19", "2027-02-02"]);
  assert.deepEqual(first({ kind: "day", every: 1, day: 31 }, "2027-01-31"), ["2027-01-31", "2027-02-28", "2027-03-31"]);
  assert.deepEqual(first({ kind: "day", every: 12, day: 1 }, "2026-12-28"), ["2027-01-01", "2028-01-01", "2029-01-01"]);
  assert.deepEqual(first({ kind: "nth", every: 1, nth: 1, weekday: 5 }, "2026-12-28"), ["2027-01-02", "2027-02-06", "2027-03-06"]);
  assert.deepEqual(first({ kind: "nth", every: 1, nth: -1, weekday: 6 }, "2027-01-31"), ["2027-01-31", "2027-02-28", "2027-03-28"]);
});

test("schedules read as sentences", () => {
  const says = (s: Schedule) => describe(s);
  assert.equal(says({ kind: "week", every: 1, days: [0, 1, 2, 3, 4, 5, 6] }), "Every day");
  assert.equal(says({ kind: "week", every: 1, days: [0, 1, 2, 3, 4] }), "Monday to Friday");
  assert.equal(says({ kind: "week", every: 2, days: [6] }), "Every other Sunday");
  assert.equal(says({ kind: "week", every: 3, days: [0, 3] }), "Every 3 weeks on Monday and Thursday");
  assert.equal(says({ kind: "day", every: 1, day: 31 }), "Last day of each month");
  assert.equal(says({ kind: "nth", every: 3, nth: 1, weekday: 5 }), "Every 3 months on the first Saturday");
});

test("payment links carry the exact amount, and only where the service takes the currency", () => {
  const to = { paypal: "TheoT", venmo: "theo-t", zelle: "theo@example.com" };
  const links = (amount: number, currency: string) => payOptions(to, amount, currency, "Rent & bills").map((o) => [o.service, o.url]);
  assert.deepEqual(links(2177, "USD"), [
    ["PayPal", "https://paypal.me/TheoT/21.77USD"],
    ["Venmo", "https://venmo.com/theo-t?txn=pay&amount=21.77&note=Rent%20%26%20bills"],
    ["Zelle", null],
  ]);
  assert.deepEqual(links(2177, "GBP"), [["PayPal", "https://paypal.me/TheoT/21.77GBP"]]);
  assert.deepEqual(links(1500, "JPY"), [["PayPal", "https://paypal.me/TheoT/1500JPY"]]);
  assert.deepEqual(links(30000, "KRW"), []);
  // PayPal takes no fillér, so a link would ask for a different amount.
  assert.deepEqual(links(1050, "HUF"), []);
  assert.deepEqual(links(1100, "HUF"), [["PayPal", "https://paypal.me/TheoT/11HUF"]]);
});

test("receipts give up their total, date and shop", () => {
  const read = (text: string, home = "GBP") => readReceiptText(text, home, "2026-12-28");
  assert.deepEqual(read("TESCO EXPRESS\n24/12/2026 18:02\nMilk £1.55\nBread £1.40\nSubtotal £2.95\nTOTAL £2.95\nCash £10.00\nChange £7.05"),
    { shop: "TESCO EXPRESS", amount: 295, date: "2026-12-24" });
  assert.deepEqual(read("TRADER JOE'S\n12-05-2026\nEGGS $4.99\nSUBTOTAL $1,204.99\nTAX $0.40\nTOTAL $1,205 .39\nVISA 1,205.39", "USD"),
    { shop: "TRADER JOE'S", amount: 120539, date: "2026-12-05" });
  assert.deepEqual(read("이마트 성수점\n2026-12-20 13:22\n우유 2,980\n부가세 1,164\n합 계 12,800\n카드 12,800", "KRW"),
    { shop: "이마트 성수점", amount: 12800, date: "2026-12-20" });
  assert.deepEqual(read("~~ -- 8\nblur"), { shop: "blur", amount: null, date: null });
});

test("moving one percentage keeps the others in proportion, leaves locked ones alone and always totals 100%", () => {
  const from = (...p: number[]) => p.map((amount, i) => ({ memberId: i + 1, amount }));
  const move = (start: number[], id: number, to: number, locked: number[] = []) => rebalance(from(...start), id, to, locked).map((s) => s.amount);
  assert.deepEqual(move([4000, 4000, 2000], 1, 7000), [7000, 2000, 1000]);
  assert.deepEqual(move([5000, 5000, 0], 3, 2000), [4000, 4000, 2000]);
  assert.deepEqual(move([10000, 0, 0], 1, 4000), [4000, 3000, 3000]);
  assert.deepEqual(move([4000, 3000, 3000], 2, 9000, [1]), [4000, 6000, 0]);
  assert.deepEqual(move([4000, 6000], 2, 1000, [1]), [4000, 6000]);
  for (let to = 0; to <= 10000; to += 37) assert.equal(move([3333, 3333, 3334], 2, to).reduce((a, b) => a + b), 10000);
});

test("links in notes keep their own brackets, but not the punctuation around them", () => {
  const links = (text: string) => { const parts = splitLinks(text); assert.equal(parts.join(""), text); return parts.filter((_, i) => i % 2); };
  assert.deepEqual(links("Bins: https://example.com/bins?week=1. Router (http://192.168.1.1/), or [https://a.test/x]!"),
    ["https://example.com/bins?week=1", "http://192.168.1.1/", "https://a.test/x"]);
  assert.deepEqual(links("(https://en.wikipedia.org/wiki/It_(novel)) http://[::1] http://[::1]:8080/a."),
    ["https://en.wikipedia.org/wiki/It_(novel)", "http://[::1]", "http://[::1]:8080/a"]);
  assert.deepEqual(links("javascript:alert(1) https:// ftp://x.test"), []);
});

test("initials tell housemates apart", () => {
  const house = ["naihyen", "Noah", "Nora", "Dain"];
  assert.deepEqual(house.map((n) => initials(n, house.filter((o) => o !== n))), ["na", "Noa", "Nor", "D"]);
  assert.equal(initials("Sam", ["Samantha"]), "Sa", "nothing short enough differs");
  assert.equal(initials("🦊 Fox", ["Allen"]), "🦊");
});
