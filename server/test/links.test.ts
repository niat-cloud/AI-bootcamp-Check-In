import { describe, expect, it } from 'vitest';
import { feedbackLink, whatsappLink } from '../src/lib/links.js';

describe('links typed by admins', () => {
  it('picks the WhatsApp link out of what people paste', () => {
    const link = 'https://chat.whatsapp.com/AbCdEfGhIjKlMnOpQrStUv';
    expect(whatsappLink.parse(` ${link}?mode=ac_t `)).toBe(link);
    expect(whatsappLink.parse(`Follow this link to join my WhatsApp group: ${link}`)).toBe(link);
    expect(whatsappLink.parse('Chat.WhatsApp.com/AbCdEfGhIjKlMnOpQrStUv')).toBe(link);
    expect(whatsappLink.parse('  ')).toBeNull();
    for (const bad of ['https://chat.whatsapp.com/', 'https://chat.whatsapp.com.evil.test/AbCdEfGhIjKlMnOpQrStUv', 'https://example.com', 'javascript:alert(1)']) {
      expect(whatsappLink.safeParse(bad).success, bad).toBe(false);
    }
  });

  it('takes a feedback form students can open, and explains the usual slips', () => {
    expect(feedbackLink.parse(' forms.gle/AbC123 ')).toBe('https://forms.gle/AbC123');
    const open = 'https://docs.google.com/forms/d/e/abc/viewform?usp=sf_link';
    expect(feedbackLink.parse(open)).toBe(open);
    const refused = (link: string) => feedbackLink.safeParse(link).error?.issues[0].message;
    expect(refused('https://docs.google.com/forms/d/abc/edit#responses')).toContain('Students can’t open this link');
    expect(refused('https://chat.whatsapp.com/AbCdEfGhIjKlMnOpQrStUv')).toContain('WhatsApp link');
    expect(refused('')).toBe('Add the feedback form link.');
    for (const bad of ['feedback', 'http://example.com/form', 'javascript:alert(1)']) expect(refused(bad), bad).toContain('Paste the feedback form’s link');
  });
});
