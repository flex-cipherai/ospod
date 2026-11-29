import "server-only";

const FROM = process.env.EMAIL_FROM || "Ospod <hello@ospod.io>";

export class EmailError extends Error {}

/** Sends an email through Resend. */
export async function sendEmail({ to, subject, html, text }: { to: string; subject: string; html: string; text: string }) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new EmailError("Email isn't set up yet (RESEND_API_KEY).");
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: FROM, to: [to], subject, html, text }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300);
    console.error("Resend", res.status, detail);
    throw new EmailError(`The email couldn't be sent (${res.status}).`);
  }
}

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A plain, branded email with one big code. */
export function codeEmail({ heading, intro, code, footer }: { heading: string; intro: string; code: string; footer: string }) {
  const html = `<!doctype html><html><body style="margin:0;background:#EEF0F3;font-family:Arial,Helvetica,sans-serif;color:#18213A">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:16px;padding:32px">
<tr><td style="font-size:22px;font-weight:700;padding-bottom:4px">ospod</td></tr>
<tr><td style="font-size:20px;font-weight:700;padding:16px 0 8px">${escape(heading)}</td></tr>
<tr><td style="font-size:15px;line-height:1.5;color:#3A4766">${escape(intro)}</td></tr>
<tr><td align="center" style="padding:24px 0"><div style="display:inline-block;background:#FFF4D6;border-radius:12px;padding:14px 24px;font-size:32px;font-weight:700;letter-spacing:8px">${escape(code)}</div></td></tr>
<tr><td style="font-size:13px;line-height:1.5;color:#5A6478">${escape(footer)}</td></tr>
</table></td></tr></table></body></html>`;
  const text = `${heading}\n\n${intro}\n\nYour code: ${code}\n\n${footer}`;
  return { html, text };
}
