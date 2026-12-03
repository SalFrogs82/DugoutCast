// Email over plain SMTP (Resend relay), so changing provider is an env change. Without SMTP in development, messages
// are written to the log instead (sign-in link and code included, development only).

import nodemailer from "nodemailer";
import type { Config } from "./config.ts";
import type { Logger } from "./logger.ts";

export interface Mailer {
  send(msg: { to: string; subject: string; text: string }): Promise<void>;
}

export function createMailer(config: Config, log: Logger): Mailer {
  if (config.mail.smtpUrl && config.mail.from) {
    const transport = nodemailer.createTransport(config.mail.smtpUrl);
    const from = config.mail.from;
    return {
      async send(msg) {
        await transport.sendMail({ from, to: msg.to, subject: msg.subject, text: msg.text });
      },
    };
  }
  if (config.env === "production") throw new Error("SMTP is required in production");
  return {
    async send(msg) {
      log.info({ mail: { subject: msg.subject, body: msg.text } }, "email (development: not sent)");
    },
  };
}

export function createCapturingMailer(): Mailer & { sent: { to: string; subject: string; text: string }[] } {
  const sent: { to: string; subject: string; text: string }[] = [];
  return {
    sent,
    async send(msg) {
      sent.push(msg);
    },
  };
}
