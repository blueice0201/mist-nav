import { test } from "node:test";
import assert from "node:assert/strict";
import { certificateInput } from "../src/lib/validation";

test("certificate addresses default to HTTPS and preserve ports, paths and queries", () => {
  for (const [url, expected] of [
    ["example.com", "https://example.com"],
    ["  example.com:8443/path?q=1#section  ", "https://example.com:8443/path?q=1#section"],
    ["http://example.com", "https://example.com"],
    ["HTTP://example.com:8080/path?q=1", "https://example.com:8080/path?q=1"],
    ["https://example.com:8443", "https://example.com:8443"],
    ["//example.com:8443", "https://example.com:8443"],
    ["[2606:4700:4700::1111]:8443", "https://[2606:4700:4700::1111]:8443"],
  ]) {
    assert.equal(certificateInput.parse({ name: "TLS", url }).url, expected);
  }
});

test("certificate address completion still rejects invalid URLs and embedded credentials", () => {
  for (const url of ["", "   ", "not a domain", "ftp://example.com", "javascript:alert(1)", "http://", "https://", "https://example.com:99999", "user:password@example.com", "http://user:password@example.com", `example.com/${"a".repeat(2040)}`]) {
    assert.equal(certificateInput.safeParse({ name: "TLS", url }).success, false, url);
  }
});
