import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import forge from "node-forge";
import { transformJson, validateJson } from "../src/lib/json-tool";
import { compareJson, inspectJson, jsonChildren, searchJsonFields, sortJsonFields } from "../src/lib/json-inspect";
import { generateAes, generateRsa, randomHex } from "../src/lib/tool-keys";
import { bytesToBase64, bytesToHex } from "../src/lib/byte-encoding";
import { rsaPrivateKeyToPkcs12, rsaPublicKeyToOpenSsh } from "../src/lib/rsa-key-export";
import { hashText, type HashAlgorithm } from "../src/lib/text-hash";
import { formatTimestamp, parseDateTime, parseTimestamp } from "../src/lib/timestamp";
import { suggestUrlAction, transformFullUrl, transformUrl } from "../src/lib/url-codec";

test("JSON transformations retain literal tokens and omit formatting whitespace when escaping", () => {
  const compact = String.raw`{"2":1.20e3,"1":9223372036854775807,"2":"a  b\n\u0041"}`;
  const pretty = transformJson(compact, "format");
  assert.match(pretty, /\n  "2": 1\.20e3/);
  assert.equal(transformJson(pretty, "compact"), compact);
  const original = " " + pretty + "\r\n";
  const escaped = transformJson(original, "escape");
  assert.equal(escaped, JSON.stringify(compact));
  assert.equal(transformJson(escaped, "unescape"), compact);
  assert.throws(() => transformJson('{\n "a": ]}', "format"), /第 2 行，第 7 列/);
  assert.throws(() => transformJson('{"a":1,}', "compact"), /语法错误/);
  assert.throws(() => transformJson('"not JSON"', "unescape"), /解转义后/);
});

test("JSON unescaping accepts fragments with missing outer quotes", () => {
  const json = JSON.stringify({ items: [{ project_name: "亿人在线", path: "C:\\temp", note: 'A "quote"\n行' }], next_after_id: null }, null, 2);
  const fragment = JSON.stringify(json).slice(1, -1);
  assert.equal(transformJson(fragment, "unescape"), json);
  assert.equal(transformJson(fragment.replaceAll("\\", "\\\\"), "unescape"), json);
  const wrappedArray = JSON.stringify(JSON.stringify(["雪"], null, 2)).slice(1, -1);
  assert.equal(transformJson(wrappedArray.replaceAll("\\n", "\n"), "unescape"), '[\n  "雪"\n]');
  assert.throws(() => transformJson('{\\"items\\":}', "unescape"), /解转义后的 JSON/);
});

test("JSON syntax validation and recursive sorting preserve source values", () => {
  const input = '{"z":[{"b":9223372036854775807,"a":1},0],"2":2,"10":10,"z":false}';
  const sorted = sortJsonFields(input);
  assert.equal(transformJson(sorted, "compact"), '{"10":10,"2":2,"z":[{"a":1,"b":9223372036854775807},0],"z":false}');
  assert.throws(() => validateJson('{\n  "a": 1,\n}'), /第 3 行，第 1 列/);
  const document = inspectJson(input);
  assert.deepEqual(jsonChildren(document.root).map(([key]) => key), ["z", "2", "10", "z"]);
});

test("JSON field search supports nested names, array paths and quoted field names", () => {
  const text = '{"items":[{"id":9223372036854775807},{"ID":2,"id":3}],"a.b":{"名称":"雪"},"$schema":null}';
  assert.deepEqual(searchJsonFields(text, "ID").map(match => match.path), ["$.items[0].id", "$.items[1].ID", "$.items[1].id"]);
  assert.deepEqual(searchJsonFields(text, "$.items[*].id").map(match => match.value), ["9223372036854775807", "3"]);
  assert.deepEqual(searchJsonFields(text, '$["a.b"].名称'), [{ path: '$["a.b"].名称', value: '"雪"' }]);
  assert.deepEqual(searchJsonFields(text, "$schema"), [{ path: "$.$schema", value: "null" }]);
  assert.deepEqual(searchJsonFields(text, "$.items[9]"), []);
  assert.throws(() => searchJsonFields(text, "$.items[?]"), /路径格式/);
});

test("JSON comparison ignores object key order and compares numbers without rounding", () => {
  assert.deepEqual(compareJson('{"b":1e3,"a":"\\u0041","z":-0}', '{"z":0.0,"a":"A","b":1000.00}'), []);
  assert.deepEqual(compareJson('{"items":[9223372036854775806,2],"gone":null}', '{"items":[9223372036854775807,2,3],"new":false}'), [
    { kind: "changed", path: "$.items[0]", before: "9223372036854775806", after: "9223372036854775807" },
    { kind: "added", path: "$.items[2]", before: undefined, after: "3" },
    { kind: "removed", path: "$.gone", before: "null", after: undefined },
    { kind: "added", path: "$.new", before: undefined, after: "false" },
  ]);
  assert.equal(compareJson("[1,2]", "[2,1]").length, 2);
  assert.throws(() => compareJson("[]", "[1,]"), /修改后 JSON/);
});

test("random hex uses the requested character count including odd lengths", () => {
  for (const length of [1, 33, 64, 131072]) {
    const value = randomHex(length);
    assert.equal(value.length, length);
    assert.match(value, /^[a-f0-9]+$/);
  }
  for (const invalid of [0, -1, 1.5, NaN, 131073]) assert.throws(() => randomHex(invalid));
});

test("text hashes match all eight algorithms over the exact UTF-8 input", async () => {
  const algorithms: Record<HashAlgorithm, string> = {
    MD5: "md5", "SHA-1": "sha1", "SHA-256": "sha256", "SHA-512": "sha512",
    "SHA3-256": "sha3-256", "SHA3-512": "sha3-512", BLAKE2b: "blake2b512", BLAKE2s: "blake2s256",
  };
  for (const algorithm of Object.keys(algorithms) as HashAlgorithm[]) {
    for (const text of ["", " 测试🙂\n"]) {
      assert.equal(await hashText(text, algorithm), createHash(algorithms[algorithm]).update(text).digest("hex"));
    }
  }
});

test("URL component and form encoding round trip Unicode, whitespace and literal plus signs", () => {
  const input = " 中文🙂+&=~\n";
  const component = "%20%E4%B8%AD%E6%96%87%F0%9F%99%82%2B%26%3D~%0A";
  const form = "+%E4%B8%AD%E6%96%87%F0%9F%99%82%2B%26%3D%7E%0A";

  assert.equal(transformUrl(input, "encode", "component"), component);
  assert.equal(transformUrl(component, "decode", "component"), input);
  assert.equal(transformUrl(input, "encode", "form"), form);
  assert.equal(transformUrl(form, "decode", "form"), input);
  assert.equal(transformUrl("a+b%2Bc", "decode", "component"), "a+b+c");
  assert.equal(transformUrl("a+b%2Bc", "decode", "form"), "a b+c");
});

test("URL decoding reports malformed escapes and invalid UTF-8 in both modes", () => {
  for (const mode of ["component", "form"] as const) {
    for (const text of ["%", "%G0", "%E4%B8", "%FF"]) {
      assert.throws(() => transformUrl(text, "decode", mode), URIError);
    }
  }
});

test("full URL conversion preserves the original host, port and URL delimiters", () => {
  const input = "HTTPS://Example.com:443/中文/hello world?q=你好&q=a=b&flag&empty=#段 落";
  const encoded = "HTTPS://Example.com:443/%E4%B8%AD%E6%96%87/hello%20world?q=%E4%BD%A0%E5%A5%BD&q=a%3Db&flag&empty=#%E6%AE%B5%20%E8%90%BD";
  assert.equal(transformFullUrl(input, "encode", "component"), encoded);
  assert.equal(transformFullUrl(encoded, "decode", "component"), input);
  assert.equal(transformFullUrl("example.com?键=值#", "encode", "component"), "example.com?%E9%94%AE=%E5%80%BC#");
  assert.equal(transformFullUrl("//例子.测试/路径", "encode", "component"), "//例子.测试/%E8%B7%AF%E5%BE%84");
});

test("full URL form conversion uses plus for query spaces only", () => {
  const input = "http://[::1]:8080/a b?q=a b+c#a b+c";
  const encoded = "http://[::1]:8080/a%20b?q=a+b%2Bc#a%20b%2Bc";
  assert.equal(transformFullUrl(input, "encode", "form"), encoded);
  assert.equal(transformFullUrl(encoded, "decode", "form"), input);
  assert.equal(transformFullUrl("http://localhost/a+b?q=a+b#a+b", "decode", "form"), "http://localhost/a+b?q=a b#a+b");
});

test("full URL conversion requires a valid base", () => {
  for (const input of ["/中文", "relative/中文", "https:///中文", "https://example.com:99999/中文"]) {
    assert.throws(() => transformFullUrl(input, "encode", "component"), TypeError);
  }
});

test("URL action suggestions follow valid escapes and the active URL format", () => {
  assert.equal(suggestUrlAction("", "component"), null);
  assert.equal(suggestUrlAction("你好 100%", "component"), "encode");
  assert.equal(suggestUrlAction("%E4%BD%A0%E5%A5%BD", "component"), "decode");
  assert.equal(suggestUrlAction("%FF", "component"), "encode");
  assert.equal(suggestUrlAction("hello+world", "component"), "encode");
  assert.equal(suggestUrlAction("hello+world", "form"), "decode");
  assert.equal(suggestUrlAction("https://example.com/a+b", "form", transformFullUrl), "encode");
  assert.equal(suggestUrlAction("https://example.com/?q=a+b", "form", transformFullUrl), "decode");
});

test("timestamps round trip with explicit units, offsets and millisecond precision", () => {
  assert.equal(parseTimestamp("1796885532", "auto"), 1796885532000);
  assert.equal(parseTimestamp("1796885532657", "auto"), 1796885532657);
  assert.equal(parseTimestamp("-1", "milliseconds"), -1);
  assert.equal(parseTimestamp("10000000000", "seconds"), 10000000000000);
  assert.throws(() => parseTimestamp("12junk", "auto"), /整数/);
  assert.throws(() => parseTimestamp("8640000000000001", "milliseconds"), /范围/);
  assert.equal(formatTimestamp(1796885532657, "Asia/Shanghai", true), "2026-12-10 14:52:12.657+08:00");
  assert.equal(parseDateTime("2026-12-10 14:52:12.657", "Asia/Shanghai"), 1796885532657);
  assert.equal(parseDateTime("1970-01-01T00:00Z", "Asia/Shanghai"), 0);
  assert.equal(parseDateTime("1969-12-31T23:59:59.999", "UTC"), -1);
  assert.throws(() => parseDateTime("2026-02-30 12:00", "UTC"), /无效/);
});

test("date conversion requires an offset when daylight saving repeats an hour", () => {
  const zone = "America/New_York";
  assert.throws(() => parseDateTime("2024-03-10 02:30", zone), /不存在/);
  assert.throws(() => parseDateTime("2024-11-03 01:30", zone), /两个/);
  const earlier = parseDateTime("2024-11-03 01:30-04:00", zone);
  const later = parseDateTime("2024-11-03 01:30-05:00", zone);
  assert.equal(later - earlier, 3600000);
});

test("AES encodings both recover the generated 256-bit key", async () => {
  for (const mode of ["AES-GCM", "AES-CBC"] as const) {
    const raw = await generateAes(mode);
    assert.equal(raw.byteLength, 32);
    assert.deepEqual(Buffer.from(bytesToHex(raw), "hex"), Buffer.from(bytesToBase64(raw), "base64"));
  }
});

test("RSA PEM and DER exports contain the same matching OAEP key pair", async () => {
  const pair = await generateRsa(2048);
  const der = (text: string) => Buffer.from(text.split("\n").filter(line => !line.startsWith("-----")).join(""), "base64");
  assert.deepEqual(Buffer.from(pair.publicKeyDer), der(pair.publicKey));
  assert.deepEqual(Buffer.from(pair.privateKeyDer), der(pair.privateKey));
  const algorithm = { name: "RSA-OAEP", hash: "SHA-256" };
  const pub = await crypto.subtle.importKey("spki", pair.publicKeyDer, algorithm, false, ["encrypt"]);
  const priv = await crypto.subtle.importKey("pkcs8", pair.privateKeyDer, algorithm, false, ["decrypt"]);
  const encrypted = await crypto.subtle.encrypt(algorithm, pub, new TextEncoder().encode("round trip"));
  assert.equal(new TextDecoder().decode(await crypto.subtle.decrypt(algorithm, priv, encrypted)), "round trip");
});

test("RSA downloads include the OpenSSH public key and a password-protected PKCS#12 private key", async () => {
  const { publicKey, privateKey } = await generateRsa(2048);
  const ssh = rsaPublicKeyToOpenSsh(publicKey);
  assert.match(ssh, /^ssh-rsa [A-Za-z0-9+/]+=*\n$/);

  const password = "test-p12-export!";
  assert.throws(() => rsaPrivateKeyToPkcs12(privateKey, ""));
  const bytes = Buffer.from(rsaPrivateKeyToPkcs12(privateKey, password)).toString("binary");
  assert.throws(() => forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(bytes), "different-password"), /password/i);
  const pfx = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(bytes), password);
  const bagType = forge.pki.oids.pkcs8ShroudedKeyBag;
  const [bag] = pfx.getBags({ bagType })[bagType] ?? [];
  assert.ok(bag.key);
  assert.equal(forge.pki.privateKeyToPem(bag.key), forge.pki.privateKeyToPem(forge.pki.privateKeyFromPem(privateKey)));
});
