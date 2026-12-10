import forge from "node-forge";

export function rsaPublicKeyToOpenSsh(pem: string) {
  const key = forge.pki.publicKeyFromPem(pem);
  return `${forge.ssh.publicKeyToOpenSSH(key).trimEnd()}\n`;
}

export function rsaPrivateKeyToPkcs12(pem: string, password: string) {
  // Forge passes the password to PBKDF2 as a byte string. Printable ASCII
  // has the same representation in Forge and UTF-8-based PKCS#12 readers.
  if (!/^[\x20-\x7e]+$/.test(password)) throw new Error("密码须使用英文字符、数字或符号");
  const key = forge.pki.privateKeyFromPem(pem);
  const pfx = forge.pkcs12.toPkcs12Asn1(key, [], password, {
    algorithm: "aes256", count: 100_000, saltSize: 16, generateLocalKeyId: false,
  });
  return Uint8Array.from(forge.asn1.toDer(pfx).getBytes(), byte => byte.charCodeAt(0)).buffer;
}
