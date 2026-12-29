// The "Sent with Unitpost" mark as every email carried it until 2026-12-22,
// before each of its elements reset itself (brand-mark.ts GUARD). Emails
// pinned byte for byte before then are compared with the mark put back to
// this form: nothing else in them moved.

const NEW_ROW =
  /<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="all:initial !important;(?:(?!<\/table>)[\s\S])*?max-width:(\d+)px !important;(?:(?!<\/table>)[\s\S])*?font-family:([^;"]*) !important(?:(?!<\/table>)[\s\S])*<\/table>/;

const imp = (css: string) =>
  css
    .split(";")
    .map((d) => `${d} !important`)
    .join(";");

export function withMarkBeforeGuard(html: string): string {
  return html.replace(NEW_ROW, (_all, width: string, font: string) =>
    [
      `<table role="presentation" border="0" cellpadding="0" cellspacing="0" style="${imp(`width:100%;max-width:${width}px;margin:0 auto;display:table;visibility:visible;opacity:1`)};">`,
      `<tr><td>`,
      `<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="${imp("width:100%;display:table;visibility:visible;opacity:1;height:auto;background:transparent")}"><tr><td style="${imp(`padding:12px 24px 12px;font-size:11px;line-height:12px;text-align:center;font-family:${font};display:table-cell;visibility:visible;opacity:1;height:auto;overflow:visible`)}">`,
      `<a href="https://www.unitpost.com?utm_source=email_footer&utm_medium=powered_by" target="_blank" style="${imp("display:inline-block;visibility:visible;opacity:1;text-decoration:none;color:#8a8a8a;font-size:11px;line-height:1;background:transparent;border:0;padding:0")}">`,
      `<span style="${imp("color:#8a8a8a;font-size:11px;vertical-align:middle;display:inline")}">Sent with </span>`,
      `<img src="https://www.unitpost.com/web-app-manifest-192x192.png" width="12" height="12" alt="" style="${imp("width:12px;height:12px;border-radius:2px;vertical-align:middle;margin-right:4px;display:inline;opacity:0.9")}" />`,
      `<span style="${imp("color:#8a8a8a;font-size:11px;font-weight:700;letter-spacing:0.02em;vertical-align:middle;display:inline")}">Unitpost</span>`,
      `</a>`,
      `</td></tr></table>`,
      `</td></tr>`,
      `</table>`,
    ].join(""),
  );
}
