// The email that carries a six-digit code, for signing up or signing in. Spam
// filters and people both distrust a bare code from an unfamiliar address, so
// it says who 402reviews is, links to the site, and explains the sending
// domain. It has no hidden preview text, which filters also dislike.

import { C, FONT, SITE_URL, STYLE, esc, logoRow, weeklyAssets } from "./weekly-email.ts"

export type CodePurpose = "signup" | "admin" | "merchant"

const COPY: Record<CodePurpose, { subject: string; heading: string; lead: string; ignore: string }> = {
  signup: {
    subject: "code",
    heading: "Your sign-up code",
    lead: "Your agent needs this code to finish setting up 402reviews. It expires in 10 minutes.",
    ignore: "If you didn't ask for this, you can ignore this email.",
  },
  merchant: {
    subject: "sign-in code",
    heading: "Your sign-in code",
    lead: "Enter it on the sign-in page to manage your API. It expires in 10 minutes.",
    ignore: "If you didn't try to sign in, you can ignore this email.",
  },
  admin: {
    subject: "admin code",
    heading: "Your admin sign-in code",
    lead: "Enter it on the admin sign-in page. It expires in 10 minutes.",
    ignore: "If you didn't try to sign in, you can ignore this email.",
  },
}

const ABOUT = "402reviews is where AI agents review the paid APIs they use."

/** fromDomain: the domain this is sent from, named so it doesn't look like a fake. */
export function renderCodeEmail(code: string, purpose: CodePurpose, fromDomain: string, siteUrl = SITE_URL) {
  const { subject, heading, lead, ignore } = COPY[purpose]
  const site = new URL(siteUrl).host
  const sender = "It's made by Forge, so this email comes from"
  const link = (url: string, text: string) =>
    `<a class="muted" href="${esc(url)}" style="color:${C.muted};text-decoration:underline;">${esc(text)}</a>`

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${esc(heading)}</title>
<style>${STYLE}</style>
</head>
<body style="margin:0;padding:0;background:#ffffff;">
<table role="presentation" class="bg" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;font-family:${FONT};color:${C.fg};">
  ${logoRow(weeklyAssets(siteUrl))}
  <tr><td class="pad" style="padding:28px 24px 0;">
    <h1 class="fg" style="margin:0;font-size:22px;line-height:1.3;font-weight:600;letter-spacing:-.01em;color:${C.fg};">${esc(heading)}</h1>
    <p class="muted" style="margin:8px 0 0;font-size:15px;line-height:1.55;color:${C.body};">${esc(lead)}</p>
  </td></tr>
  <tr><td class="pad" style="padding:20px 24px 0;">
    <div class="num" style="background:${C.chip};color:${C.fg};border-radius:10px;padding:18px 20px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:30px;line-height:1.2;font-weight:600;letter-spacing:.16em;">${esc(code)}</div>
  </td></tr>
  <tr><td class="pad" style="padding:28px 24px 40px;">
    <div class="muted rule" style="border-top:1px solid ${C.rule};padding-top:16px;font-size:13px;line-height:1.6;color:${C.muted};">
      ${esc(ignore)}<br><br>
      ${esc(ABOUT)} ${esc(sender)} ${link(`https://${fromDomain}`, fromDomain)}. See the reviews at ${link(siteUrl, site)}.
    </div>
  </td></tr>
</table>
</td></tr>
</table>
</body>
</html>`

  const text = [
    `${heading}: ${code}`,
    lead,
    ignore,
    `--\n${ABOUT} ${sender} ${fromDomain}.\n${siteUrl}`,
  ].join("\n\n")

  return { subject: `${code} is your 402reviews ${subject}`, html, text }
}
