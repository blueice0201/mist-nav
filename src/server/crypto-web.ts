function encodeBase64(value: Uint8Array) {
  let text = "";
  for (let index = 0; index < value.length; index += 0x8000) text += String.fromCharCode(...value.subarray(index, index + 0x8000));
  return btoa(text);
}

function decodeBase64(value: string) {
  const text = atob(value);
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index);
  return bytes;
}

async function importedKey(key: Uint8Array) {
  if (key.byteLength !== 32) throw new Error("加密密钥无效");
  const raw = new Uint8Array(key.byteLength);
  raw.set(key);
  return crypto.subtle.importKey("raw", raw.buffer as ArrayBuffer, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function encryptWeb(value: string, key: Uint8Array, context: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const additionalData = new TextEncoder().encode(`mist:v1:${context}`);
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData, tagLength: 128 }, await importedKey(key), new TextEncoder().encode(value)));
  const payload = encrypted.subarray(0, -16);
  const tag = encrypted.subarray(-16);
  return ["v1", encodeBase64(iv), encodeBase64(tag), encodeBase64(payload)].join(".");
}

export async function decryptWeb(value: string, key: Uint8Array, context: string) {
  const [version, ivText, tagText, payloadText] = value.split(".");
  if (version !== "v1" || !ivText || !tagText || !payloadText) throw new Error("凭据数据格式无效");
  const iv = decodeBase64(ivText);
  const tag = decodeBase64(tagText);
  const payload = decodeBase64(payloadText);
  const encrypted = new Uint8Array(payload.length + tag.length);
  encrypted.set(payload); encrypted.set(tag, payload.length);
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(`mist:v1:${context}`), tagLength: 128 }, await importedKey(key), encrypted);
  return new TextDecoder().decode(plaintext);
}

