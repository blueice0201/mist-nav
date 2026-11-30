export type MailMessage = { to: string; subject: string; text: string };

export interface MailProvider {
  send(message: MailMessage): Promise<void>;
}

export type SmtpMailConfig = {
  enabled: boolean;
  host: string;
  port: number;
  security: "none" | "starttls" | "tls";
  username: string;
  password: string;
  from: string;
};
