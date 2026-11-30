import { test } from "node:test";
import assert from "node:assert/strict";
import quotes from "../src/server/data/hitokoto/quotes.json";
import { getRandomHitokoto } from "../src/server/hitokoto";

test("Hitokoto data contains distinct sentences with attribution", () => {
  assert.ok(quotes.length > 10000);
  assert.equal(new Set(quotes.map((quote) => quote.text)).size, quotes.length);
  assert.ok(quotes.every((quote) => quote.text.trim() && quote.source.trim()));
});

test("refreshing selects a valid sentence and always excludes the previous sentence", () => {
  let previous = getRandomHitokoto();
  for (let i = 0; i < 2000; i++) {
    const next = getRandomHitokoto(String(previous.index));
    assert.notEqual(next.text, previous.text);
    assert.deepEqual(next, { index: next.index, ...quotes[next.index] });
    previous = next;
  }
  for (const index of [0, quotes.length - 1]) {
    assert.notEqual(getRandomHitokoto(String(index)).index, index);
  }
});

test("missing or invalid previous-sentence cookies do not break rendering", () => {
  for (const cookie of [undefined, "", "-1", "1.5", "NaN", "Infinity", "1e3", "99999999999999999999", String(quotes.length)]) {
    const quote = getRandomHitokoto(cookie);
    assert.ok(quote.index >= 0 && quote.index < quotes.length);
    assert.equal(quote.text, quotes[quote.index].text);
  }
});
