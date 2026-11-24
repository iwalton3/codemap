import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Browser JS is typechecked by web/tsconfig.json.
import { orderPrs, loadPrOrder, savePrOrder } from "../web/pr-order.js";
import { parseOpenPrList, OPEN_PR_CAP } from "./pr.js";

const rows = [
  { number: 1, author: "bo", createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-20T00:00:00Z" },
  { number: 2, author: "Al", createdAt: "2026-11-03T00:00:00Z", updatedAt: "2026-11-05T00:00:00Z" },
  { number: 3, author: "bo", createdAt: "2026-11-02T00:00:00Z", updatedAt: "2026-11-10T00:00:00Z" },
  { number: 4, author: "cy", createdAt: "2026-11-04T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z" },
];
const nums = (groups: any[]) => groups.map((g) => g.prs.map((p: any) => p.number));

test("each of the four orders", () => {
  assert.deepEqual(nums(orderPrs(rows, "created-desc", false)), [[4, 2, 3, 1]]);
  assert.deepEqual(nums(orderPrs(rows, "created-asc", false)), [[1, 3, 2, 4]]);
  assert.deepEqual(nums(orderPrs(rows, "updated-desc", false)), [[1, 3, 2, 4]]);
  assert.deepEqual(nums(orderPrs(rows, "updated-asc", false)), [[4, 2, 3, 1]]);
  assert.deepEqual(nums(orderPrs(rows, "nonsense", false)), [[4, 2, 3, 1]], "an unknown order falls back to the default");
});

test("group by author: authors alphabetical, the chosen order inside each", () => {
  const g = orderPrs(rows, "created-asc", true);
  assert.deepEqual(g.map((x: any) => x.author), ["Al", "bo", "cy"]);
  assert.deepEqual(nums(g), [[2], [1, 3], [4]]);
  assert.deepEqual(nums(orderPrs(rows, "created-desc", true)), [[2], [3, 1], [4]]);
});

test("the remembered choice survives a missing or throwing storage", () => {
  const data = new Map<string, string>();
  const mem = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
  assert.deepEqual(loadPrOrder(mem), { order: "created-desc", byAuthor: false });
  savePrOrder(mem, { order: "updated-asc", byAuthor: true });
  assert.deepEqual(loadPrOrder(mem), { order: "updated-asc", byAuthor: true });
  const boom = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  assert.deepEqual(loadPrOrder(boom), { order: "created-desc", byAuthor: false });
  savePrOrder(boom, { order: "created-asc", byAuthor: false });
  assert.deepEqual(loadPrOrder(null), { order: "created-desc", byAuthor: false });
});

test("the list says it was capped only when there was one more than the cap", () => {
  const gh = (n: number) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ number: i + 1, author: { login: "x" } })));
  const at = parseOpenPrList(gh(OPEN_PR_CAP)) as any;
  assert.equal(at.prs.length, OPEN_PR_CAP);
  assert.equal(at.truncated, false);
  const over = parseOpenPrList(gh(OPEN_PR_CAP + 1)) as any;
  assert.equal(over.prs.length, OPEN_PR_CAP);
  assert.equal(over.truncated, true);
});
