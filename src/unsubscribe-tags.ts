// Another tool's unsubscribe tag as a link's whole address. Nothing fills it
// here, so it went out as a dead link with our footer under it. In marketing
// email it is read as `{{unsubscribe_url}}`: the sender meant that link, and
// the email keeps its one footer (owner 2026-12-23: "custom code is where I've
// seen most things break cuz of wrong opt out link format").
//
// Only a whole address counts, never a word in the text. Each pattern is
// anchored and bounded, so a long address costs nothing.

const OURS = "{{unsubscribe_url}}";
const MAX_LENGTH = 120;

// Our own tag, written a little differently: `https://` that a link field put in
// front, `{{- … -}}`, or a filter that changes nothing (`raw` too, however it is
// spaced), as the link always has a value.
const OWN_VARIANT =
  /^(?:https?:\/\/)?\{\{-?\s{0,9}unsubscribe_url\s{0,9}(?:\|\s{0,9}(?:raw|strip|default\s{0,9}:\s{0,9}(?:"[^"{}|]{0,60}"|'[^'{}|]{0,60}'))\s{0,9}){0,3}-?\}\}$/;

// Tags that mean nothing in our language, in templates and raw HTML alike.
const OTHER_TOOLS: readonly RegExp[] = [
  // Mailchimp
  /^\*\|(?:UNSUB|UNSUBSCRIBE)\|\*$/i,
  // Mailgun, ActiveCampaign
  /^%(?:(?:tag_|mailing_list_)?unsubscribe_url|unsubscribe_?link)%$/i,
  // SendGrid
  /^<%\s?asm_(?:group_unsubscribe|global_unsubscribe|preferences)(?:_raw)?_url\s?%>$/i,
  // SendGrid's old tag, Brevo's classic one
  /^\[unsubscribe(?:_url|_link|_preferences)?\]$/i,
  // Loops, MailerLite, and one brace too few
  /^\{\$?\s?unsubscribe(?:_url|_link)?\s?\}$/i,
  // Klaviyo, Customer.io
  /^\{%-?\s{0,3}unsubscribe(?:_url|_link)?\s{0,3}-?%\}$/i,
  // Postmark, Resend, Amazon SES. Nobody names a value of their own like this.
  /^\{\{\{?\s{0,3}(?:pm:unsubscribe|RESEND_UNSUBSCRIBE_URL|amazonSESUnsubscribeUrl)\s{0,3}\}?\}\}$/,
];

// SendGrid, HubSpot, Brevo and plain guesses. In a template this can be the
// sender's own value (`unsubscribe_link` with their address in it), so it is read
// as ours only in raw HTML, where nothing fills a tag.
const ANY_UNSUBSCRIBE_NAME =
  /^\{\{\{?\s{0,3}(?:[a-z_]\w{0,30}\.)?(?:unsub(?:scribe)?(?:_?(?:url|link|preferences))?|opt_?out(?:_?(?:url|link))?)\s{0,3}\}?\}\}$/i;

/** `{{unsubscribe_url}}` for an address that is one of these tags, else null. `address` is decoded and trimmed. */
export function readAsUnsubscribeUrl(address: string, where: "template" | "raw"): string | null {
  if (address.length > MAX_LENGTH || !/unsub|asm_|opt_?out/i.test(address)) return null;
  if (OWN_VARIANT.test(address)) return OURS;
  if (OTHER_TOOLS.some((re) => re.test(address))) return OURS;
  return where === "raw" && ANY_UNSUBSCRIBE_NAME.test(address) ? OURS : null;
}

// In a text part a reader can't click a tag, so only one that is no word of the
// sender's counts: not `[unsubscribe]`.
const IN_TEXT =
  /\{\{\{\s{0,3}unsubscribe_url\s{0,3}\}\}\}|\*\|UNSUB\|\*|%(?:tag_|mailing_list_)?unsubscribe_url%|<%\s?asm_(?:group_unsubscribe|global_unsubscribe)(?:_raw)?_url\s?%>|\{\{\{\s{0,3}(?:pm:unsubscribe|RESEND_UNSUBSCRIBE_URL)\s{0,3}\}\}\}/g;

/** A marketing send's own text part, with these tags written as ours. */
export function textWithOurUnsubscribeTag(text: string): string {
  return /unsub/i.test(text) ? text.replace(IN_TEXT, OURS) : text;
}

// ------------------------------------------- a link that opts out elsewhere --

// What a link that opts people out says, at the start of its words or, in
// languages where it can't be another word, anywhere in a short label.
const LABEL_START =
  /^(?:(?:to |please )?click here to )?(?:unsubscribe|opt[ -]?out|manage (?:your )?(?:email |subscription )?preferences|update (?:your )?(?:email )?preferences|email preferences)(?![\w-])/i;
const LABEL_ANYWHERE =
  /abmelden|abbestellen|austragen|darse de baja|cancelar (?:la )?suscripci|se d[ée]sinscrire|d[ée]sinscription|se d[ée]sabonner|d[ée]sabonnement|annulla (?:l['’])?iscrizione|disiscriviti|cancelar (?:a )?(?:inscri|assinatura)|descadastr|afmelden|uitschrijven|wypisz si|zrezygnuj z|abonelikten|отписаться|отказаться от рассылки|berhenti berlangganan|avregistrera|avprenumerera|afmeld|hủy đăng ký|配信停止|登録解除|退订|退訂|取消订阅|取消訂閱|수신거부|수신 거부|구독 취소|إلغاء الاشتراك/i;
// The page or address says it itself, whatever the words are ("click here").
const ADDRESS =
  /^(?:https?:\/\/(?:unsubscribe\.|[^\s?#]{1,300}\/(?:unsubscribe|unsub|opt-?out|opt_out|abmelden|afmelden|desinscription|darse-de-baja)(?:[/?#.]|$))|mailto:(?:unsubscribe|unsub|opt-?out)[^\s]{0,200}@)/i;
const MAX_LABEL = 80;

/** Does this link read like an opt-out that isn't ours? */
export function readsLikeOptOut(link: { href: string; text: string }): boolean {
  const label = link.text.replace(/\s+/g, " ").trim();
  return (
    LABEL_START.test(label) ||
    (label.length <= MAX_LABEL && LABEL_ANYWHERE.test(label)) ||
    ADDRESS.test(link.href.trim())
  );
}

// "Email preferences" is on many receipts, and isn't a way out of a newsletter.
const ONLY_PREFERENCES =
  /^(?:manage |update |email )(?:your )?(?:email |subscription )?preferences/i;

/** Does this link let people out of a mailing list, preferences pages aside? */
export function readsLikeUnsubscribe(link: { href: string; text: string }): boolean {
  if (!readsLikeOptOut(link)) return false;
  const label = link.text.replace(/\s+/g, " ").trim();
  return (
    !ONLY_PREFERENCES.test(label) ||
    /unsubscribe|opt[ -]?out/i.test(label) ||
    ADDRESS.test(link.href.trim())
  );
}

/** Where a link goes, in words: its host, the tag it is, or "an email address". */
export function linkGoesTo(href: string): string {
  const at = href.trim();
  const tag = /^\{\{-?\s*([\w.]{1,60})[^{}]{0,60}\}\}$/.exec(at);
  if (tag) return `{{${tag[1]}}}`;
  if (/^mailto:/i.test(at)) return "an email address";
  const host = /^https?:\/\/(?:[^\s/?#@]*@)?([a-z0-9.-]{1,120})(?=[:/?#]|$)/i.exec(at)?.[1];
  return host ? host.toLowerCase().replace(/^www\./, "") : "another address";
}
