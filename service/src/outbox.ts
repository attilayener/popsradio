// The outbox (spec #327, "Invites"; #338, #496): the one way the service sends an email.
// Its interface is one call, send an email, which says whether the email went. A caller
// that sends one always has another way, or loses nothing: an Invite's link to copy.
//
// It sends through Mailjet's Send API v3.1 (#496, https://dev.mailjet.com/email/guides/send-api-v31/),
// with the MAILJET_API_KEY and MAILJET_SECRET_KEY secrets, from the address in the
// EMAIL_FROM var as "Pop's Radio", so moving domain (#437) is one change. Mailjet's free
// plan sends 200 emails a day and 6,000 a month in all, so an Account may send only
// EMAILS_A_DAY of them (counted in its register, src/account.ts). Only a 2xx answer whose message says "success" is
// an email that went: any other status (a 429 included), a message with "error", or no
// answer at all, is one that didn't. It is logged with the status and the recipient's
// domain, never their whole address, what it says (an Invite's link is a secret) or a key.
//
// Without both secrets and the var, as under `wrangler dev` with no .dev.vars for them,
// the outbox sends nothing and says so, and the caller shows the link to copy. Tests give
// the Worker a stand-in for Mailjet's API as MAILJET, a fetch (test/accounts-world.mjs),
// and see each request as Mailjet would get it.
//
// Every email is plain text plus simple HTML made from the same paragraphs (`letter()`):
// no images, no styles from elsewhere, and Mailjet's open and click tracking turned off.

const MAILJET = "https://api.mailjet.com/v3.1/send";
/** The name the service's emails are from. */
const FROM_NAME = "Pop's Radio";

/**
 * The most emails an Account sends in 24 hours (#496), so the Portal can't be used to flood
 * anyone: a tenth of the 200 a day Mailjet's free plan sends for the whole service.
 */
export const EMAILS_A_DAY = 20;

/** An email: who it is to, its subject, and its words as plain text and as simple HTML. */
export interface Email {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Sends an email. True if it went; false if it didn't, and the caller falls back. */
export interface Outbox {
  send(email: Email): Promise<boolean>;
}

/** A paragraph of an email: words, or a link on a line of its own. */
export type Paragraph = string | { link: string };

const escape = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** An email to `to` from its paragraphs: the plain text has them a blank line apart; the HTML, one <p> each. */
export function letter(to: string, subject: string, paragraphs: Paragraph[]): Email {
  const text = paragraphs.map((p) => (typeof p === "string" ? p : p.link)).join("\n\n");
  const body = paragraphs
    .map((p) => (typeof p === "string" ? `<p>${escape(p)}</p>` : `<p><a href="${escape(p.link)}">${escape(p.link)}</a></p>`))
    .join("\n");
  const html = `<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>${escape(subject)}</title></head>\n<body style="font-family: sans-serif; line-height: 1.5">\n${body}\n</body></html>\n`;
  return { to, subject, text, html };
}

/** Who an email was for, as the logs may say it: only the address's domain. */
export const redacted = (to: string) => (to.includes("@") ? `…@${to.split("@").pop()}` : "…");

/** Sends nothing, as under `wrangler dev` without the keys, or before it is set up. */
const off: Outbox = {
  async send(email) {
    console.log(`outbox: not sent, no email sending set up: to ${redacted(email.to)}`);
    return false;
  },
};

type EmailEnv = Env & { MAILJET_API_KEY?: string; MAILJET_SECRET_KEY?: string; EMAIL_FROM?: string; MAILJET?: typeof fetch };

/** Mailjet's answer for the one message, as much of it as the outbox reads. */
interface Answer {
  Messages?: { Status?: string; Errors?: { ErrorCode?: string }[] }[];
}

/** The service's outbox: Mailjet's, once both keys and EMAIL_FROM are set; otherwise the one that sends nothing. */
export function outboxOf(env: Env): Outbox {
  const { MAILJET_API_KEY: key, MAILJET_SECRET_KEY: secret, EMAIL_FROM: from, MAILJET: standIn } = env as EmailEnv;
  if (!key || !secret || !from) return off;
  const post = standIn ?? fetch;
  return {
    async send({ to, subject, text, html }) {
      let why: string;
      try {
        const r = await post(MAILJET, {
          method: "POST",
          headers: { Authorization: `Basic ${btoa(`${key}:${secret}`)}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            Messages: [
              {
                From: { Email: from, Name: FROM_NAME },
                To: [{ Email: to }],
                Subject: subject,
                TextPart: text,
                HTMLPart: html,
                TrackOpens: "disabled",
                TrackClicks: "disabled",
              },
            ],
          }),
        });
        const answer = (await r.json().catch(() => ({}))) as Answer;
        const message = answer.Messages?.[0];
        if (r.ok && message?.Status === "success") return true;
        why = [r.status, ...(message?.Errors ?? []).map((e) => e.ErrorCode)].join(" ");
      } catch (e) {
        why = (e as Error).name;
      }
      console.log(`outbox: not sent (${why}): to ${redacted(to)}`);
      return false;
    },
  };
}
