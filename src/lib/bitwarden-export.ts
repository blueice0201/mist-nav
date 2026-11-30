import { randomId } from "./utils";
import { z } from "zod";

export const bitwardenExportRequest = z.object({
  userId: z.number().int().positive("请选择用户"),
}).strict();

export const bitwardenExportKeyMessage = "所选用户还不能导出加密内容，请该用户成功登录一次后再导出。";

export function bitwardenExportDecryptError(name: string) {
  return `「${name}」的密码或验证器无法解密，导出已取消`;
}

export type BitwardenExportSite = {
  name: string;
  description: string;
  links: string[];
  username: string;
  password: string;
  totp: string;
  createdAt: number;
  updatedAt: number;
};

export function bitwardenExportFilename(date = new Date()) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `bitwarden_export_${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}.json`;
}

export function buildBitwardenExport(sites: BitwardenExportSite[], createId: () => string = randomId) {
  return {
    encrypted: false as const,
    folders: [] as [],
    items: sites.map((site) => ({
      id: createId(),
      type: 1 as const,
      reprompt: 0,
      favorite: false,
      creationDate: new Date(site.createdAt).toISOString(),
      revisionDate: new Date(site.updatedAt).toISOString(),
      collectionIds: null,
      name: site.name,
      notes: site.description ? site.description : null,
      fields: [] as [],
      login: {
        username: site.username,
        password: site.password,
        totp: site.totp ? site.totp : null,
        uris: site.links.map((uri) => ({ uri, match: null })),
        fido2Credentials: [] as [],
      },
      card: null,
      identity: null,
      sshKey: null,
      secureNote: null,
      passwordHistory: [] as [],
    })),
  };
}

export function serializeBitwardenExport(document: ReturnType<typeof buildBitwardenExport>) {
  return `${JSON.stringify(document, null, 2)}\n`;
}
