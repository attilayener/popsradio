// The outbox (spec #327, "Invites"; #338): the one way the service sends an email. Its
// interface is one call, send an email, which says whether the email went. A caller
// that sends one always has another way: an Invite's link to copy.
//
// Tests give the Worker a recording stand-in as the OUTBOX binding
// (test/accounts-world.mjs), and see what would be sent and to whom.
//
// TEMPORARY(#329): the real outbox needs email sending set up by hand (#329: Cloudflare's
// email sending or a provider, with SPF and DKIM on the sending domain). Until then it
// sends nothing: it logs who an email was for, never what it says (an Invite's link is a
// secret), and says it didn't go, so the Portal shows the link to copy.

/** An email: who it is to, its subject, and its plain text. */
export interface Email {
  to: string;
  subject: string;
  text: string;
}

/** Sends an email. True if it went; false if it didn't, and the caller falls back. */
export interface Outbox {
  send(email: Email): Promise<boolean>;
}

/** TEMPORARY(#329): sends nothing until email sending is set up. */
const notYet: Outbox = {
  async send(email) {
    console.log(`outbox: not sent, no email sending yet (#329): to ${email.to}`);
    return false;
  },
};

/** The service's outbox: the OUTBOX binding if there is one, otherwise the one that sends nothing yet. */
export function outboxOf(env: Env): Outbox {
  return (env as Env & { OUTBOX?: Outbox }).OUTBOX ?? notYet;
}
