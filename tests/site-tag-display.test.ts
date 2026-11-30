import { test } from "node:test";
import assert from "node:assert/strict";
import { visibleSiteTagCount } from "../src/lib/site-tags";

test("card tags fit the measured widths and leave room for the remaining count", () => {
  const widths = [26, 32, 23, 27, 25];
  assert.equal(visibleSiteTagCount(widths, 149, 4, 16), 5);
  assert.equal(visibleSiteTagCount(widths, 120, 4, 16), 3);
  assert.equal(visibleSiteTagCount(widths, 82, 4, 16), 2);
  assert.equal(visibleSiteTagCount(widths, 45.9, 4, 16), 0);
  assert.equal(visibleSiteTagCount(widths, 46, 4, 16), 1);
});

test("the count disappears when all tags fit, and a long first tag stops the preview", () => {
  assert.equal(visibleSiteTagCount([50, 12], 66, 4, 16), 2);
  assert.equal(visibleSiteTagCount([110, 20, 20], 72, 4, 16), 0);
  assert.equal(visibleSiteTagCount([], 72, 4, 16), 0);
});
