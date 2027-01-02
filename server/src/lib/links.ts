import { z } from 'zod';

const INVITE = /(?:https?:\/\/)?(?:www\.)?(chat\.whatsapp\.com\/(?:invite\/)?[\w-]{10,64}|whatsapp\.com\/channel\/[\w-]{10,64})(?![\w-])/i;

/**
 * A WhatsApp invite link, or null for an empty field. WhatsApp's "share" puts a sentence before the link and
 * people paste all of it, so the link is picked out of the text.
 */
export const whatsappLink = z.string().max(500).transform((text, ctx) => {
  if (!text.trim()) return null;
  const found = INVITE.exec(text)?.[1];
  if (found) return `https://${found.replace(/^[^/]+/, (host) => host.toLowerCase())}`;
  ctx.addIssue({ code: 'custom', message: 'Paste a WhatsApp invite link, like https://chat.whatsapp.com/…' });
  return z.NEVER;
}).nullable();

/** A feedback form students can open. The usual slips are pasting the form's editing page or the WhatsApp link. */
export const feedbackLink = z.string().trim().max(1000).transform((text, ctx) => {
  const link = /^[a-z]+:/i.test(text) ? text : `https://${text}`;
  const url = URL.canParse(link) ? new URL(link) : null;
  const problem = !text ? 'Add the feedback form link.'
    : url?.protocol !== 'https:' || !url.hostname.includes('.') ? 'Paste the feedback form’s link, like https://forms.gle/…'
      : /(^|\.)whatsapp\.com$/.test(url.hostname) ? 'That is a WhatsApp link. Paste the feedback form’s link here.'
        : url.hostname === 'docs.google.com' && !/^\/forms\/.*\/viewform$/.test(url.pathname)
          ? 'Students can’t open this link. In Google Forms, copy the link for people who answer the form, not the one in the address bar while editing.' : null;
  if (!problem) return url!.toString();
  ctx.addIssue({ code: 'custom', message: problem });
  return z.NEVER;
});
