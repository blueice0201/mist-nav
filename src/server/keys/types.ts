export interface KeyProvider {
  getPasswordResetKey(): Promise<Uint8Array>;
  getSessionWrapKey(): Promise<Uint8Array>;
  getMailSettingsKey(): Promise<Uint8Array>;
}

export function assertKey(value: Uint8Array, name: string) {
  if (value.byteLength !== 32) throw new Error(`${name} 必须是 32 字节密钥`);
  return value;
}
