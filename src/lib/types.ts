import type { CategoryIconId } from "./category-icons";

export type Category = { id: number; name: string; icon: CategoryIconId; parentId: number | null; weigh: number };
export type CategoryInput = { name: string; icon?: CategoryIconId; parentId?: number | null; weigh?: number };
export type CategoryPosition = Pick<Category, "id" | "parentId" | "weigh">;
export type Credential = {
  id: number; title: string; username: string; hasPassword: boolean; updatedAt: number;
};
export type Site = {
  id: number; name: string; description: string; categoryId: number | null; credentialId: number | null;
  links: string[]; tags: string[]; pinned: boolean; isPublic: boolean; monitor: boolean; archivedAt: number | null; createdAt: number; updatedAt: number;
  clickCount: number; lastClickedAt: number | null;
  weigh: number; hasTotp: boolean; loginUsername: string; hasLoginPassword: boolean; hasAccessPassword: boolean;
  status: 0 | 1; checkedAt: number | null; checkError: string;
};
export type CertificateInput = { name: string; url: string; notifyEmail: string };
export type CertificateStatus = 0 | 1 | 2;
export type Certificate = CertificateInput & {
  id: number; status: CertificateStatus; issuer: string; validFrom: number | null; expiresAt: number | null;
  fingerprint: string; checkedAt: number | null; checkError: string; createdAt: number; updatedAt: number;
};
export type SiteClick = { id: number; siteId: number; userId: number | null; username: string | null; linkLabel: string; url: string; clickedAt: number };
export type VaultData = { categories: Category[]; sites: Site[]; credentials: Credential[]; certificates: Certificate[] };
export type UserProfile = {
  id: number; username: string; role: "admin" | "user";
  email: string;
  certificateAccess: "disabled" | "enabled";
  notesAccess: "disabled" | "enabled";
  spaceName: string; spaceIcon: string; spaceDescription: string;
  twoFactorEnabled: boolean;
  siteQuickJump: boolean;
};
export type SessionStatus = {
  initialized: boolean; authenticated: boolean; registrationOpen: boolean; registrationEmailVerificationEnabled: boolean;
  user: UserProfile | null;
};
export const emptySession: SessionStatus = { initialized: false, authenticated: false, registrationOpen: false, registrationEmailVerificationEnabled: false, user: null };
export type CredentialInput = { title: string; username: string; password?: string };
export type SiteInput = {
  name: string; description: string; categoryId: number | null; credentialId: number | null;
  links: string[]; tags?: string[]; pinned: boolean; monitor?: boolean; newCredential?: CredentialInput;
  credential?: Pick<CredentialInput, "username" | "password">;
  weigh?: number; totpSecret?: string; isPublic?: boolean; accessPassword?: string | null;
};
export type TotpCode = { code: string; expiresAt: number };
