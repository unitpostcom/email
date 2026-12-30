# Changelog

Notable changes to `@unitpost/email`. A change to the HTML a published document renders to is a breaking change.

## Unreleased

## 0.13.0

### Added

- `withOurTags(source)` writes another tool's merge tags as ours where they can mean only one thing: `*|FNAME|*`, `%FIRST_NAME%` and `[[first_name]]` become `{{ first_name }}`. Every other tag stays as written, and `printedTags` names it.
- `lintEmailDesign` and `leftoverNotes` name every link that goes nowhere in an inbox: `60`, `/shop`, an address without `https://`, also on a picture or in a heading. Before, only the addresses our layouts start with.
- `lintEmailDesign` names a Code block with nothing in it, which a reader sees as an empty box.

### Changed

- The sample data made for a document without its own fits what it stands for: two products in a loop, `20%` for a discount, `19.90` for a total. Rendered emails aren't affected.

- The sample templates and most section layouts have a new look: black on white, left-aligned, one light card for what the email is about, lists as rows with hairlines, and color only for a state (paid, declined, only 14 left). Their keys and variables are the same. The renderer isn't changed, so a document you saved earlier renders as before; a sample or layout you build from the package now looks different.
- With a brand color, `withBrandLook`, `brandCopy` and `brandLayout` put it on the buttons and the dark card. The state words keep their green, amber and red.
- `EMAIL_DESIGN.md` and the design guide describe the new look.
- `bands.eventDetails`, `iconRows`, `steps` and `linkList` draw hairlines between their rows, and an `iconRows` row takes a `link`.

### Fixed

- With `sanitize-html` 2.19.0 or newer, HTML with more than 1,000 tags open at once lost its text too. It keeps the text again. The limit is now 990 open tags.
- `engines` and the README say Node 20.19 or newer. They said 18, where the library doesn't load: `sanitize-html` needs an ESM-only parser that Node reads with `require` only from 20.19 on.

## 0.12.0

Changes the HTML that rendering produces for some documents, and a few types, so it needs a version (breaking). Rendered HTML changes for:

- a marketing document with its own unsubscribe link in an Html, Markdown or Image block (or with `unitpostFooter: "always"`), which now renders without Unitpost's footer;
- a template that tests a contact's boolean value in a condition or gives it a `default`, or compares a Date field with a day: another branch may show;
- every render with `showPoweredBy: true`: the "Sent with Unitpost" row has new markup and looks the same. Without it, our 61 sample templates and 70 section layouts render byte for byte as in 0.11.0.

What your code may have to change:

- `effectiveUnitpostFooter` returns `"auto"` or `"own"`, never `"always"`.
- The design-lint rule `unsubscribe-link-not-ours` is now `unsubscribe-link-hidden` (`DesignHintRule`), and `footer-in-body` is a `fix`, not a `check`.
- `parseTsxDocument` returns more `warnings`: every unknown or invalid attribute, every unknown element, and a component inside raw HTML, up to 12. If you treat a warning as a failure, expect new ones.

### Added

- `parseTsxDocument` notes a JS string in braces (`{"Hi there"}`), which is sent as typed, and a CSS name where a prop is meant (`padding-top`).
- `checkDocumentLogic` returns `comparisons`: every comparison of a field with a written value, and the block it is in.
- `lintEmailDesign` flags text whose own color can't be read on the dark card when `darkMode` is `"auto"`: dark mode changes the theme's colors only.
- `lintEmailDesign` flags a table drawn as two columns (`paired-columns`): labels in one, values in the other slip out of step when a line wraps on a phone. Lines of one table, a Row each, no longer count as sections sitting too close.
- `annotate` takes `words` (conditions and loops said in plain English) and `asLaidOut` (marks that take no room, for a card that must lay out as the email does).
- `hasUnsubscribeLink` takes `shown` (only a link a reader can see) and `behind` (the color it sits on). `appendPoweredBy` and `appendPoweredByText` take `always`, for HTML that may quote the mark without carrying it.
- An `{% if %}`, `{% unless %}` or `{% case %}` may open and close around styled words in a text line: `{% if offer %} <strong>{{ offer }}</strong>{% endif %}`. It was refused before. A `{% for %}` across styles still is.
- Text takes `backgroundColor` and `borderRadius`; Column takes `verticalAlign` (`top`, `middle`, `bottom`). Unset, both render as before.
- `checkDynamicTemplate`: what a recipient is missing for a template, and the error of a render that fails on values they have.
- `sanitizeEmailHtml` takes `templateTags`, for a template being saved.
- `conditionRowsToExpression` and `expressionToConditionRows` take `kindOf`, each field's kind: "is known" on a boolean field is written `!= nil`, since `blank` counts false as empty. Without it they write and read what they did. `fieldsComparedWithNil` lists the fields a condition compares with `nil`.
- `documentLogicMistakes`: logic that parses but can't do what it says, like `<Branch if="Otherwise">`, `plan == "pro" or "max"` or `{{ first_name or "there" }}`, with what to write. `LOGIC_MISTAKES` is the list, and the language guide prints it.
- A syntax error on another language's spelling (`{% elseif %}`, `&&`, `{{#if}}`, `? :`) says what to write. The error's `code` is unchanged.

- `printedTags(doc, { subject })` lists another tool's merge tags in an email (`*|FNAME|*`, `%FIRST_NAME%`, `[[first_name]]`, `{first_name}`), which print as written, with what to write here. `documentLogicMistakes` names them too. It also finds another tool's date codes (`date: "MMMM D"`), which our `date` filter prints as letters.
- `leftoverNotes(doc)` says what a layout left in an email that a reader would see: links that go nowhere, gray pictures, sample text.
- `loopCutNotes(doc)` names each Loop with no `max` whose list in the sample data is longer than the 20 items it shows. A render says the same in `warnings` for its real data.
- `inlineTagNote(parts)` finds a `{{ tag }}` in an email sent without a template, where nothing fills it.
- `sanitizeEmailHtml` takes `keepBody`: the cleaned `<body>` tag, with its `style`, `bgcolor`, `text`, `class`, `id`, `dir` and `lang`, wraps the result. It takes `bodyTextOn` too: the color an Html block sits on, so a text color that wouldn't read there is left out. `htmlBlockSurfaces(doc)` gives that color for each Html block.
- Colors are read as names (`navy`), `hsl()` and `rgb()` with spaces too, wherever contrast, dark mode or an imported background needs one.

- Google Fonts. A stack made of a font from `WEB_FONTS` and an email-safe fallback (`webFontStack("Inter")`, `'Inter', Arial, Helvetica, sans-serif`) loads the font: `renderToHtml` adds an `@font-face` rule for each weight the email uses, and a rule that gives Outlook for Windows the fallback. The files come from `www.unitpost.com`, never from Google. A document without one renders byte for byte as before. So does `Inter, Arial, sans-serif`, until `canonicalFontStack` or `withCanonicalFonts(doc)` rewrites it.
- `EmailBrand` (name, accent, heading and body font, logo) and what starts in it: `brandTheme` for a new email, `brandCopy` for a gallery design signed by the brand, `withBrandLook`, `brandLayout` and `newButtonLook`. Text and button labels reach 4.5:1 on what they sit on. `emailFontFor(name)` gives the nearest font an email can load.
- `theme.headingFontFamily` (`headingFontFamily` / `heading-font-family` on `<Email>`): a font for headings.
- `fontNotLoadedNote(stack)` and the design-lint rule `font-not-loaded` name a font readers won't get.
- `removedStylesheetsNote(html)` says that a stylesheet loaded with `<link>` or `@import` is removed, and what to write instead.
- `transactionalOptOutNote({ html, text })` says when an email sent as transactional has an unsubscribe link.
- `unsubscribeLinkProblem(doc)` and `rawUnsubscribeLinkProblem({ html, text })` say what is wrong with a marketing email's unsubscribe link: it goes to a page of the sender's, nobody can see it, or the tag is text or inside another address.
- `LOOP_SEE_ALL`: how to show part of a list and link to the rest. The language guide prints it.
- `!` in a `className`: `sm:!text-left` (or `sm:text-left!`) wins over the block's own inline style on phones. A plain `sm:` rule can't, since an email's styles are inline. A class with `!` was ignored before.

### Changed

- **One unsubscribe footer, never two (ADR-0269, amended).** Any link to `{{unsubscribe_url}}` that readers can see replaces our footer: a Button or Link block, linked text, an image, Markdown, or an `<a href>` in an Html block or raw HTML. Before, only the components counted, and an email with its link in HTML went out with two footers. `unitpostFooter: "always"` is accepted and means `"auto"`; `"own"` counts any `<a href>` to the token, seen or not. A document without the field reads as `"auto"`.
- The "Poster hero" and "Offer card" layouts, and the gallery designs that use them, fit a 360px phone: less padding inside the cards, and a 38px poster title (was 44px).
- The "Order summary" and "Detail rows" layouts, and the gallery designs that use them, have a Row per line, so a label that wraps on a phone keeps its value beside it. "Logo + links" and "Footer + apps" stay side by side on phones, and "Byline" gives its link more room.
- `ContactData` values may be booleans, and stay booleans in a template: `{% if vip %}` is false for `false`. A boolean equals its own text, so `vip == "true"` still works. `vip == blank` is true for `false`; `vip == nil` is true only without a value.

- `font-family` in a `<span style>` or a link's style sets the words' font, in JSX and `parseTsx`, and `printTsx` prints it. It was dropped without a word, so an email that has one renders differently.
- `font-size` in a `<span style>` or a link's style, in px, sets the words' size, in JSX and `parseTsx`, and `printTsx` prints it. It was dropped without a word, so an email that has one renders differently.
- In a marketing document, a link whose whole address is another tool's unsubscribe tag (`*|UNSUB|*`, `%unsubscribe_url%`, `{% unsubscribe_link %}`…), or `{{unsubscribe_url}}` with `https://` before it or a filter that changes nothing, renders as `{{unsubscribe_url}}`. It was a dead link with Unitpost's footer under it.
- `sanitizeEmailHtml` keeps what an email's text inherits from its `<body>` (font, color, line height, letter and word spacing, alignment, direction) on a `<div class="ee-body-style">` around the content. It was dropped with the tag, so text without a style of its own came out in the client's default font and black.
- The marketing footer built without a footer color (`brandFooterBgColor`) takes the email's own background, with its text and link readable on it. It was white under a dark email. A color you set stays, and an email on white renders as before. `buildMarketingFooterFragment` leaves the band without a background then; `renderToHtml` fills it, and `fitMarketingFooter(fragment, background)` does the same for a preview.
- Under raw HTML, the marketing footer reads the page color from the email's `<style>` too (`body { background: #111827 }`), not only from `<body>` itself. Such an email got a white band.
- The marketing footer is a third shorter: 16px above and below (was 32) and 4px between its lines (was 12). Same lines, same words.
- `unitpostFooter: "own"` doesn't count a link nobody could click: nothing between `<a>` and `</a>`, or a plain `display:none`. Saving, publishing or sending with only such a link is refused; a link that only looks hidden still counts.
- With dark mode on, a button in our default near-black turns light on the dark card, where it all but disappeared. A button in any other color stays as it is.
- `lintEmailDesign` counts a link to a made-up `.example` site as a placeholder, like one to `example.com`.
- `<Column width="25%">` is 25. It was read as 50 without a word. A width outside 1 to 100 is still ignored, now with a note.

- The pictures of the Image hero and Article feature layouts fill a 600 px email's column (552 px, were 480), so they line up with the layouts around them. Layouts no longer share a name: Label hero, Bordered cards and Simple steps are the plain ones.
- A sans Google Font starts over the reader's system font instead of Arial: `webFontStack("Inter")`, and `Inter` written alone. A stack that names its fallback keeps it, so saved documents render as before.
- The sample templates greet and name other people (Eve, Max, Mia, Leo and so on), in their `sampleValues` and in a few signatures. Nothing else in them changed.
- "Sent with Unitpost", and a layout still carrying the sample logo, load the new logo from a new address (`unitpost-logo-192.png`). Emails already sent keep the old picture at its old address. `isDefaultLogo(src)` knows both.
- `convertTemplateDocument` to `"simple"` sets a Loop's items apart by one blank line, with the lines of an item together, and leaves no double gap where a Loop or a Condition shows nothing. A line that stood at the right of another column (a price) starts at the left, unless the whole row does.

### Fixed

- A `{% if %}` or `{% for %}` around some `<li>` of a `<List>` was left out without a word, so words for some readers reached everyone. `parseTsx` refuses it now and says how to write it, and `convertTemplateDocument` to `"design"` keeps such an HTML list as HTML. Words in a `<List>` outside an item, still left out, are named in `warnings` and by `checkCode`.
- A `<` in a condition (`{% if price <= 20 %}`) keeps its place in `parseTsx`, whatever comes after it.
- A condition compares a Date field with a day (`2026-07-09`) as days. The field holds its day at midnight UTC, and as text `==` and `<=` missed the day itself while `>` held on it. A date with any other time compares as before.
- A render with `annotate` shows what is sent in five more cases: an Html block's `style`, `href` or other attribute that holds a variable or a tag, an unsubscribe link inside an `{% if %}` that comes out empty, a numbered list in a Simple email's Loop, and a Simple image with nothing to show. Sends were right.
- `convertTemplateDocument` to `"simple"` turns `{% for %}` and `{% if %}` lines into Loop and Condition blocks, as to `"design"`. Before, the tags were left on lines of their own and never closed.
- "Sent with Unitpost" keeps its place and its size under an email whose own CSS styles every link, image or paragraph.
- `sanitizeDesignHtml` keeps template tags whole inside attribute values: quotes in `alt="{% if plan == "pro" %}…"` are written `&quot;`, and a `style` that holds a tag is kept instead of dropped.
- `collectDocumentWarnings` no longer says "Unsafe HTML removed" about an HTML block whose attributes only hold template tags.
- `checkDocumentLogic` names the `contact.custom_fields` path in a text block instead of blaming its formatting.

- `printTsx` escapes a `"` in the address of a link inside a text. `{{ name | default: "you" }}` was cut at the quote when the code was read back.
- `parseTsx` takes what a `<Code>` or `<Markdown>` holds as written. A `<` in it, as in `a < b`, hid the closing tag, and line breaks between tags became spaces. A `</Code>` or `</Markdown>` in the text prints as `<\/Code>` and reads back; it ended the block. Raw HTML with a comment that never ends prints with its `-->`, so the blocks after it stay.
- Messages about a template's logic say what helps: a tag cut in two by bold or a link is named, a filter is suggested only when the name is close (`shout` no longer gets `sort`), and another tool's own page (`*|ARCHIVE|*`) isn't answered with a variable.
- `printedTags` finds another tool's tag in lower case too (`%first_name%`), not only `%FIRST_NAME%`. Prices and encoded addresses (`50% off and 20% more`, `%20`) are still left alone.
- A Loop named `unsubscribe_url` could take an Unsubscribe button somewhere else and leave Unitpost's footer out. The name is refused, and the footer comes back.
- An unsubscribe link hidden by a rule in `@media all` or `screen`, by `<font color>`, by a move off the page or by a see-through color doesn't count as one readers can see.
- The plain-text footer has no hanging "·" when the workspace has a name and no address.
- A Markdown block renders `_italic_` and `__bold__`. They printed with their underscores. Only the author's own marks count, not underscores in code or in a filled-in value.
- An Image block with no `src` is left out of a Simple email as well. Its alt text and link went out alone.
- The plain-text version of a Markdown block keeps underscores inside words: a code like `SAVE_20_NOW` lost them. Turning a Design email into a Simple one kept the same mistake and could rename a tag: `{{ first_name }}` became `{{ firstname }}`.
- HTML whose tags nest without end, or whose closing tags match nothing, is cleaned and turned into text in time that grows with its length. It grew with the square of it: 512 KB took 6 to 12 s. HTML with more than 1,000 tags open at once keeps its text and loses the tags beyond that depth; everything else comes out as before.
- A Section with a `background-image` inside another one no longer nests one Outlook shape in another, which Outlook can't draw. The inner section shows its `background-color` in Outlook for Windows, and its picture everywhere else. HTML changes only for such a pair.
- A Loop or a Condition inside a Section of a Simple document is kept, by `normalizeSimpleDocument` and in a render. It was left out.
- The preview server's test send works with an `UNITPOST_API_KEY` that ends in a line break. A key that can't be sent gives a plain message; the key itself is no longer in it.
- `parseTsx` keeps an HTML `<section>…</section>` in lower case as raw HTML. It became an empty `<Section>`, and what it held was lost. An empty one is still a `<Section>`.

## 0.11.0

Additions only. A document that uses none of them renders the HTML it rendered in 0.10.1.

### Added

- The built-in variable names in one list, with who fills each (`variables/registry`), and a tokenizer for `{{ }}` text on the template parser (`variables/tokens`).
- `renameDocumentVariable`, `renameVariableInSource`, `renameVariableInExpression` and `documentRenameForms`: rename a variable everywhere a document reads it.
- An in-app preview mode (`annotate` on a render, `annotateHtml`, `stripAnnotations`, `PREVIEW_ANNOTATION_CSS`): values, `{% if %}` / `{% for %}` tags and Condition / Loop blocks come back marked. A send refuses it.
- `template-check` is exported: what a template reads, and what a recipient is missing for it.
- A check-only render (`checkOnly`) runs the tags and reports what is missing without returning a body; the href clean-up keeps one answer per source.
- `lintEmailDesign` takes `logoCanvases` (the background each Brand Kit graphic needs, by library image id) and reports `logo-contrast` when a white logo sits on a light background or a dark one on a dark background.
- `recipeStarter` takes `logoCanvas`: a `dark` logo (white ink) gets a chip in the brand's ink behind it in the header bands. Without it the starters render as before.
- A design-guide rule: put a logo only on a background it shows on.

## 0.10.1

### Changed

- The template-language guide (`template-language/guide.ts`) says that SMS fills plain `{{name}}` only and lists the built-in values. Guide text only: no rendered HTML changes.

## 0.10.0

Changes the HTML that sanitizing and rendering produce for some input, so it needs a version (breaking). Across 743 fixture and test inputs, 713 sanitize byte for byte as in 0.9.0; the rest differ only as listed below. Every sample template and section layout renders byte for byte as in 0.9.0.

### Added

- **Your own unsubscribe footer (ADR-0269).** `EmailDocument.unitpostFooter` (`"auto"` | `"always"` | `"own"`), the `<Email unitpost-footer>` attribute and the React `unitpostFooter` prop say when the marketing footer is added at send:
  - `"auto"`: unless the email has an Unsubscribe link or button to `{{unsubscribe_url}}` that readers can see (a Button or Link block, or a text link, not hidden by its settings, its section, Custom CSS or classes, and with words). HTML, Markdown and images don't count.
  - `"always"`: ours too.
  - `"own"`: never ours; the email needs a link to `{{unsubscribe_url}}` (an Html block's `<a href>` counts), and a recipient whose rendered email has none still gets ours.
  - Left out, a document that mentions `{{unsubscribe_url}}` reads as `"always"`, so a document written before this release renders as it did.
- `RenderOptions.onUnitpostFooter` (called with whether the footer was added) and `prepareRawMarketing`'s `unitpostFooter` (raw HTML: only `"own"` drops ours).
- **Button look props:** `fontFamily`, `fontSize`, `fontWeight`, `border` (or the `borderWidth` / `borderStyle` / `borderColor` scalars) and `fullWidth`, in React and TSX (`font-family`, `border-color`, `full-width`, …). React `fontWeight` takes a number too (`700`).
- **A link without its underline:** a link run's `underline: false`; in React, `style={{ textDecoration: "none" }}` on an `<a>`.
- **New exports.** Public: `UNITPOST_FOOTER_MODES`, `addsUnitpostFooter`, `documentAddsUnitpostFooter`, `documentHasUnsubscribeLink`, `documentLinksToUnsubscribeUrl`, `effectiveUnitpostFooter`, `hasUnsubscribeLink`, `isUnsubscribeToken`, `unitpostFooterProblem`, `prepareRawMarketing`, `unitpostFooterHtml`, `appendUnitpostFooter`, `unitpostFooterText`, `interpolateMarkup`, `attributeQuotesAt`, `templateReadsContactTags`, `templateReadsContactCommerce`. The scanners, editor hints and wording behind the rule (`unsubscribeHints`, `UNSUBSCRIBE_*_TEXT`, `normalizeDocumentHrefs`, `rawMarketingAddsFooter`, …) are workspace-internal and not part of the npm surface.

### Changed

- **A marketing document with `unitpostFooter: "auto"` and a visible Unsubscribe link or button renders without the footer**, in the HTML and the text part (before: the footer was always added). A document without the field renders as before.
- **The React `render()` leaves out the built-in fallback footer** ("You are receiving this email because you opted in. Unsubscribe.") unless a real `unsubscribe_url` is passed: send its output with `category: "marketing"` and Unitpost adds the workspace footer. Before, the output carried an address-less footer whose unfilled link a raw send read as the email's own. `renderToHtml` is unchanged.
- **A TSX or React `<Button>` border draws.** `<Button border-color="#ff0000" border-width={2}>` was dropped silently; before `style="background-color:#18181b;border-radius:6px"`, now `…;border:2px solid #ff0000"`.
- **A Markdown link whose URL has a `*…*` or `_…_` pair keeps its URL.** Before `href="https://x.com/?_gl=1<em>abc</em>_ga"` (text `?gl=1*abc*ga`), now the URL as written.
- **A `{{variable}}` href written HTML-escaped, percent-encoded or in triple braces is filled** (`&#123;&#123;cta_url&#125;&#125;`, `%7B%7Bcta_url%7D%7D`, `{{{cta_url}}}`); before it shipped as written.
- **A calendar day prints as that day in every time zone (dates audit D-11).** `date`, `days_until` and `days_since` read a bare `2026-09-26`, or a Date field's `2026-09-26T00:00:00.000Z`, as the day itself: `{{ trial_ends_at | date: "medium", timezone: "America/New_York" }}` printed "Sep 25, 2026" and now prints "Sep 26, 2026". A date with any other time still shows in the workspace's zone or the one the filter names. This changes rendered text only for a calendar day in a zone behind UTC (a day earlier before) or far ahead of it.

### Fixed

- **Upper- and mixed-case HTML keeps its links.** `sanitizeEmailHtml` matched tag and attribute names as written against lower-case allow-lists, so `<A HREF>` lost its link and `<TABLE><TD><IMG>` was removed with its content. Names now parse lower case, as a browser reads them. The same cause let `HREF="javascript:…"` past the scheme filter; it is removed now.
- **App links keep their href.** `sms:`, `webcal:`, `whatsapp:`, `facetime:`, `facetime-audio:`, `zoommtg:`, `zoomus:`, `msteams:`, `skype:`, `geo:`, `maps:`, `itms-apps:` and `ftp:` join the allowed schemes, in `sanitizeEmailHtml` and `safeUrl`. `javascript:`, `vbscript:`, `data:` (outside images), `file:` and `blob:` stay blocked.
- **Outlook conditional blocks are kept.** `<!--[if mso]>…<![endif]-->` (a VML button, a ghost table, Outlook-only CSS) was dropped with every comment, so a button whose HTML twin is `mso-hide:all` showed nothing in Outlook for Windows. A block is kept when everything in it passes the same checks as the rest of the email (allowed tags plus the VML and Office ones, no event handlers, safe URLs, clean CSS) and the kept blocks close every tag they open; otherwise the email sanitizes as before.
- **Code to Design keeps single-quoted and unquoted inline links** (`htmlToBlocks`).
- **A legacy Html block's variable inside an attribute is escaped for it.** `href='{{link}}'` with `/women's-sale` rendered `/women`, and `?a=1&copy_id=2` rendered `?a=1©_id=2`. The value's quote and any `&` not starting a complete reference are escaped there (`interpolateMarkup`); values outside attributes go in as before. `upgradeToLogic` leaves such a token without `| raw`, so the upgraded document renders the same.

## 0.9.0

Publishes when this version reaches `main` (`publish-email.yml`). It includes 0.8.1, which never published. No rendered HTML or plain-text part changes from 0.8.0 for a document without template logic: every golden render is byte-for-byte the same.

### Added

- **Template logic:** loops, conditions and filters in a document's subject, preview text and blocks, Liquid-compatible (`{% for item in order.items %}`, `{% if order.discount_code %}`, `{{ order.total | money: "USD" }}`), rendered from JSON data. `renderTemplate`, `validateTemplate`, `compileTemplate`, `inferDataSchema` and `templateLanguageGuide`, with the whole language under `templateLanguage`.
- **Loop and Condition blocks** in the design schema: a Loop repeats its blocks per item of a list, a Condition shows the first branch whose condition holds. `isLogicBlock`, `forEachBlockDeep`, `flattenLogic` and `previewLogic` walk and preview them. In a `tsx` body, `<Loop>`, `<Condition>` and `<Branch>` are these blocks.
- **`upgradeToLogic`:** turns a document written without logic into one that renders the same with it (an Html block's `{{name}}` becomes `{{name | raw}}`, literal tag text is wrapped in `{% raw %}`), and `hasNewLogic` tells whether a document adds logic of its own.

### Fixed

- **Rendering no longer slows down sharply on long runs of spaces.** Six patterns on the render path backtracked on a long whitespace run in a document's own text or custom CSS. A Simple document with an unclosed tag ("<a", 4,000 spaces, "<>") took 13.5 s to read, and 8,000 spaces in a dark-mode document's custom CSS about 100 s to render. Each one is now a linear scan that reads exactly what the pattern read:
  - Simple text's tag recognition;
  - the dark-mode check for a background in custom CSS (`background`, `background-color`, `background-image`, with or without `!important`);
  - the trailing `;` trim when custom CSS is merged into a block's style;
  - the marketing footer's trim of a separator left hanging at the end of the company line;
  - the "Powered by" line's trim of the plain-text part;
  - the trailing-space run of a Simple document's text.
- **Sanitizing HTML no longer slows down sharply on unclosed tags.** `sanitizeEmailHtml` and `hasForbiddenHtml` reread the rest of the input from every unclosed `<style`, `<meta`, `<!--` or `/*`, and from every `<` after the last `>`: 200 KB of unclosed `<style` took 6.6 s. The check for script-capable CSS reread a long space run after `url(` the same way: 100,000 spaces in one `style` attribute took 7.5 s. Each is now one pass that reads exactly what the pattern read, and the same HTML, report and `changed` flag come out.
- **Markdown blocks no longer slow down sharply on long runs of `[` or blank lines.** The link pattern reread up to the next `]` from every `[` before it, and the bullet and number patterns reread a run of blank lines from every line start in it, in the HTML, the plain-text part and a conversion to Simple. Each is now one pass that reads exactly what the pattern read.
- **Importing a template, linting a design and reading Simple text no longer slow down sharply on unclosed tags or long runs.** `parseTsx` and `htmlToBlocks` (inline runs, list items, attributes, comments, doctype, tag strips, layout and background detection, image sources), `lintEmailDesign` (sentence ends, markdown, gradients), Simple text (attributes, `!important`, list, image and link lines) and a few smaller patterns reread a run from every position in it; on a 1,000,000-character template that took minutes. Each is now one pass that reads exactly what the pattern read: the same blocks, hints, warnings and HTML come out.

## 0.8.0

Publishes when this version reaches `main` (`publish-email.yml`). **Breaking:** the HTML of every document differs from 0.7.0, in up to four places, and nowhere else; no plain-text part changed:

- a `word-break` declaration on the body and footer cells, on headings and on column cells (every golden render changed);
- around the markup of each Html block, a `<div class="ee-html" style="word-break:normal">` (in `golden.json`, the one parity fixture with an Html block, and the two author-HTML renders added for it);
- the frame `style` of each image with a set width, and its link's when the image is linked (78 of the 138 golden renders at the time: 47 samples, 30 layouts, 1 parity fixture). Images without a width render byte-for-byte as before;
- in every row that stacks on phones (`stackOnMobile`, the default) and has two or more columns and a column gap, two places: the spacer cells between its columns carry a second class, and the head's phone media query has one more rule per gap size (`golden.json`: 56 of 262 HTML renders checked, light and dark, each byte-for-byte the same as without it once the class and the rule are removed). Clients that ignore the media query (Outlook for Windows, Gmail with a non-Google account) show the same side-by-side table as before.

### Fixed (breaking: rendered HTML differs)

- **A long word no longer holds an email open on a phone.** A word longer than its line, such as a "paste this link" URL with a token, a long domain or email address, or an order id, set the min-content width of the table around it. The card then stayed that wide on a phone, just as a fixed width does. A password-reset email with its fallback link measured 697px wide on a 375px screen.
  - The body cell and the marketing footer cell now carry `word-break:break-word` inline, and our own text blocks inherit it. A word breaks only where it can't fit its line. MJML puts the same declaration on the cell around every block. `overflow-wrap:break-word` alone would not help, since it doesn't lower min-content. That is also its cost: it lowers the min-content width of every table cell it reaches, and a table with no set widths then shares its width out below its words.
  - **Headings and column cells keep whole words** (`word-break:normal`). Measured on the kit with the rule applied everywhere:
    - display headings broke mid-word ("DOUBL/E" in `hero-poster` at 375px);
    - narrow side-by-side columns shrank below their longest word ("check/out", "24,1/80"), in emails that fit before.

    A heading's or column's own custom CSS can still set `break-word`; the system emails do this where they print a domain into a heading.

  - **An author's own HTML keeps its word breaking.** An Html block's markup sits in a `word-break:normal` div of its own (`class="ee-html"`, inside any wrapper the block had). Without it, an author's table with no set widths broke its short cells mid-word, on desktop too: an exported invoice went "Descri/ption", "Qua/ntity" and "$1,29/9.00", and a React Email row "$12,480.00", in Chromium and WebKit at 600 and 800px (found before release, 2026-12-06). That covers every Code template and every template imported by Migration, each stored as one Html block, an Html block in a Design email, and a workspace's own footer HTML. With the div, all of them lay out exactly as on 0.7.0, measured in both engines at 375, 600 and 800px. An Html block whose own custom CSS sets `word-break` gets no div, so the author's choice reaches their markup, as before. `golden.json` pins a receipt as an Html block and as a whole Code email.
  - **Measured on our own blocks, 0.7.0 + the image fix against this change:** 302 renders (61 samples light and dark, 70 layouts, 51 system emails with normal and long values, 8 long-string cases; none holds an Html block, which the point above covers).
    - Desktop: 906 screenshots at 600, 800 and 1280px are pixel-identical.
    - Phones (320, 375, 414px): renders wider than the screen fell from 16 to 11 of 906. The 11 that remain are display headings and columns, at the same widths as before.
    - No new mid-word break in any sample, layout or system email.
  - Outlook for Windows ignores `word-break` here and keeps its fixed width, as before.

- **Emails with a set-width image fit the phone.** An image frame was `display:inline-block;max-width:100%;width:536px`. Emails are built from auto-layout tables, and a table cell can't be narrower than the min-content width of what it holds: the fixed `width:536px` counts in full there, and the percentage `max-width` is ignored while that width is worked out. So one full-width picture held its cell, and with it the whole card, at 600px on a 375px screen, overriding the fluid `(max-width:600px)` rule. Clients that scale a wide email down to fit the screen (iOS Mail is the common one) shrank all of it, text included, to 375/600 ≈ 62%; the others scrolled sideways. On 2026-12-05 in Chromium at 375px, 23 of the 61 samples (46 of 122 renders, light and dark) and 8 of the 70 layouts were wider than the viewport. Now no sample is, and one layout is: `hero-poster` on the default 24px body padding, held at 418px by its 44px upper-case title word inside four padded frames (content, not markup; on `body-padding={0}` it fits).
  - The frame is `display:inline-block;max-width:536px;width:100%`: the set width is a cap, the fluid-hybrid image idiom. A linked image's `<a>` gets the same two properties, so the frame's `100%` resolves against a box of definite width, not against the picture's natural size.
  - **Desktop looks the same.** Wherever the container has room for the set width (every desktop view of a correctly sized image), the frame is the same w px. Full-page screenshots of all 61 samples (light and dark) and 70 layouts at 600, 800 and 1280px, 0.7.0 against 0.8.0: 561 of 576 pixel-identical; the other 15 are the case below.
  - **One visible desktop difference, a fix:** an image set wider than the space it sits in (a 536px picture inside a padded panel, or in a document with body padding) used to push the card past its content width (a 600px card drew 648px wide). Now the card keeps its width and the picture scales to the space, as the editor canvas draws it (its frame is a `max-width:100%` box in block layout, where the cap works). In the library this is five layouts as rendered on the default 24px body padding (`hero-banner`, `hero-event`, `hero-media`, `hero-panel`, `hero-photo`); on the kit's `body-padding={0}` they fit.
  - **Outlook for Windows is unchanged:** it ignores `width` and `max-width` on a `<span>` and sizes the picture from the `<img width>` attribute, which stays. The ghost table and every `<!--[if mso]>` block are untouched.
  - The fix is in the inline styles, so it needs no CSS support of its own. Clients that strip `<style>` (Gmail with a non-Google account, for one) still show the card at its fixed width, as before, because the card's fluid rule lives in the media query.
  - A new test (`mobile-width.test.ts`) fails if any element outside Outlook's conditional comments, other than the card, a column or gap cell, or an `<img>`, carries a fixed px width.
- **Stacked columns keep their gap.** On a phone (under 600px) a stacking row turned its columns into full-width blocks and hid every gap cell, so the columns touched: two bordered cards stacked into one card with a double border (2026-12-05). The spacer between two columns now carries `ee-gap ee-gap-{gap}` and becomes a full-width strip `{gap}` px tall, through `table.ee-cols .ee-gap.ee-gap-{gap}{display:block;width:100%;height:{gap}px}` (all `!important`). The filler cell of an under-full row, and the spacer before it, stay hidden, so nothing trails the last stacked column. A row that never stacks (`stackOnMobile: false`) renders exactly as before.

### Added

- **`lintEmailDesign` flags a custom-CSS width that holds a phone open.** A block whose `customCss` sets `width` or `min-width` above 240px gets an `unsafe-css` hint (severity `check`, advisory): a table can't shrink below it, so the email stays that wide on a phone. A column is exempt, since its width is the author's layout and stacks on a phone. The hint names the fix: the image's `width` prop, column widths on the Row, or `max-width`.
- **The design guide says the same.** The core rule on custom CSS keeps a fixed px width for a narrow icon column only, and the image rule says a set width is a cap that a phone scales down. `EMAIL_DESIGN.md` and the assistant prompt section are regenerated from it.
- **The guide says where a long value goes.** A URL, email address or id printed as text belongs in a full-width Text block, which breaks it to fit, not in a heading or column. This is in `EMAIL_DESIGN.md` only; the assistant prompt section is unchanged.

## 0.7.0

Publishes when this version reaches `main` (`publish-email.yml`). **Breaking:** the light-only declaration is spelled differently, so the HTML of every document that never opted into dark mode differs from 0.6.5 in its two `color-scheme` meta tags and its `:root` rule, and nowhere else (`golden.json`: 137 renders changed, each byte-for-byte 0.6.5 once `light only` is read as `light`; no plain-text part changed). Documents with `darkMode: "auto"` render as before, except their managed marketing footer (below).

### Changed (breaking: rendered HTML differs)

- **Light-only says `light only`.** A document without `darkMode` (or with `"off"`) declares `<meta name="color-scheme" content="light only">` and `<meta name="supported-color-schemes" content="light only">`, and `:root{color-scheme:light only;supported-color-schemes:light only;}`, instead of `light`. Google's Gmail CSS guide lists only the `only` forms for keeping an email light in the Gmail apps (iOS and Android, Google accounts); with plain `light` the apps recolour the email dark themselves. On 2026-12-03 Gmail on iOS inverted a light newsletter: its white card went dark and its black footer band came out white. Apple Mail and iOS Mail read both spellings the same way, and nothing changes in any light view.
- **The managed marketing footer follows dark mode.** With `darkMode: "auto"`, a footer band in the card's own colour (the default white footer on a white card) now joins the card: the band no longer paints its own background, so the card's dark colour shows through, and its text, unsubscribe link and fine print take the dark palette (new class `ee-dm-muted` for the fine print). Before, the footer kept its light colours and stayed a white band under the dark card. A band in its own colour (Settings → Unsubscribe and footer) keeps that colour in both themes. Light mode looks the same; the HTML differs only by the band's background, which was the card's colour, and the class names.

### Added

- **`sanitizeEmailHtml(html, { keepColorScheme: true })` keeps the sender's light/dark declaration.** `<meta>` is not an allowed tag, so a whole raw-HTML email used to lose its `<meta name="color-scheme">`, and the Gmail apps (which read only the meta tag and strip the CSS property) recoloured an email the sender had declared `light only`. With the option, `color-scheme` and `supported-color-schemes` survive. Each value is rebuilt from the CSS keywords `normal`, `light`, `dark` and `only` (anything else drops the tag), and the tags come first in the result, where a parser puts them in the implied `<head>`. The first valid tag of each name wins, and a commented-out tag doesn't count. Off by default: without the option every result is byte-for-byte as before, and an `html` block inside a Design email never keeps one, since the renderer's own declaration must be the only one. Unitpost's raw-HTML sends (API, batch, SMTP) turn it on.

## 0.6.5

Plain-text fixes. **Not breaking:** every document's HTML renders byte-for-byte as in 0.6.4 (`golden.json` is unchanged). Only the plain-text part changes, and only where it was wrong.

- `htmlToPlainText` prints a link's URL as written. Before, a query such as `?utm_source=x&region=us` could come out as `®ion=us`: the old code read `&reg` as the registered sign. A decoded `<` in a label or URL could also start a tag and drop the rest of the line.
- Character references are decoded once: `&amp;lt;` is the text `&lt;`, not `<`.
- An image's `alt` text with `<` or `&` in it prints as written in its `[image: …]` placeholder.

## 0.6.4

No change in behaviour. **Not breaking:** every document renders byte-for-byte as in 0.6.3 (`golden.json` is unchanged).

- The design guide has a rule for action notices (payment failed, something paused, a limit hit): built to scan, with the affected thing in bold in the first line, the facts as bold-label lines (never a code or id inside a sentence), what is at stake from the reader's own data, the deadline in bold with its consequence, and one button. The operational-notice recipe follows it.
- The newsletter recipe always keeps each item's read time and the reader loop when it is adapted; the promo recipe's rows say how to redeem (the code, what it applies to, the deadline) instead of filler benefits.

## 0.6.3

Security update of a dependency. **Not breaking:** every document renders byte-for-byte as in 0.6.2 (`golden.json` is unchanged).

- `sanitize-html` is now `^2.18.2` (was `^2.17.5`), which clears the advisories reported against the older range.
- The source is formatted with oxfmt. No change in behaviour.

## 0.6.2

No change in behaviour. **Not breaking:** every document renders byte-for-byte as in 0.6.1 (`golden.json` is unchanged).

- Internal cleanup from moving the repository's lint to oxlint: unused imports and helpers removed, one regular expression written without a redundant escape (it matches the same text).

## 0.6.1

Security fixes. **Not breaking:** every document that isn't an attack renders byte-for-byte as in 0.6.0 (`golden.json` is unchanged).

- `sanitizeEmailHtml`: a `<style>` block can no longer be smuggled into an attribute value and come back as a live event handler. Each call uses a fresh random placeholder, and a style block is put back only where text can stand. Two `<style>` blocks in a row now both survive.
- Tailwind classes: an arbitrary value (`[...]`) outside lengths, percentages, colors and `calc()`, or a class name carrying `{ } < > ; @ \`, quotes or a backtick, is dropped instead of written into the hoisted `<style>` rule or an inline `style=`. Such a value could close the stylesheet and inject markup.
- The `unitpost-email` preview sandboxes the template's iframe without scripts.

## 0.6.0

Publishes when this version reaches `main` (`publish-email.yml`). **Not breaking:** every existing document renders byte-for-byte as before (`golden.json` pins the parity fixtures and every layout that existed in 0.5.0; they're unchanged). Everything new is optional. Sections can carry a background picture and rows can sit inset in the gutter, there are new openers and sections to build with, the design guide has rules for openers and composition, and the sample templates are rebuilt. The samples' own HTML changes because their content changed, and so do the two `welcome` fixtures that render the welcome sample with dark mode and with the branding mark.

### Added

- **`<Section background-image={{ src, size, position, repeat }}>`** (`backgroundImage` on `SectionBlock`, React `backgroundImage`): live text over a picture in every client. The picture goes in three places: CSS longhands (Apple Mail, Gmail, iOS), the HTML `background` attribute, and an Outlook-only VML rectangle sized to the section's real width. The colour goes in two (`bgcolor` and CSS). `size` is `cover` (default), `contain` or `auto`; `position` is one of nine keywords; `repeat` is `no-repeat` (default) or `repeat`. A library path (`/img/{id}`) resolves like an `<Image>`, and an unsafe URL is dropped (the section renders plain). The section's padding moves inside the VML shape, so Outlook paints the picture under it too. Set a `background-color`: it's what shows with images off, and the lint checks text contrast against it.
- **`<Row inset-x={32}>`** (`insetX`): the row sits that many px in from the card's edges, so its background, border and radius form a rounded panel with columns.
- **Openers** in `bands.ts`, each a palette-aware layout (`design_library`, the editor's Layouts rail, `/components`):
  - `heroBanner`: rounded campaign art, then a centred headline.
  - `heroPanel`: a rounded gradient, pale-wash or near-black panel with a label pill, title and art inside, or a `photo` behind the words. Layouts `hero-panel`, `hero-panel-soft`, `hero-event` and `hero-panel-photo`.
  - `heroSplitPanel`: an inset panel with the words beside a picture (`hero-split-panel`).
  - `heroPoster`: a framed upper-case poster, with an optional `photo` texture.
  - `heroMasthead`: a newsletter nameplate with the issue line between rules (`hero-masthead`, `hero-masthead-serif`).
  - `heroSpot`: a round picture or icon over a centred title, subtitle and hairline.
  - `heroSplit`: the headline beside a picture on a colour band.
  - `heroPhoto`: an edge-to-edge photo over a colour band.
  - `headerCentered` and `headerStrip`: a thin top strip for delivery, deadline or code facts.
- **Sections:** `byline`, `contents` (in this issue), `storyRows`, `mediaRow`, `cards`, `gallery`, `quote`, `sponsor`, `linkList`, `sectionLabel`, `steps`, `signature`, `readerLoop`, `brandSignature`, and for shops `trustStrip`, `priceList` (menu-style rows with a struck-through old price) and `reviews`. 30 new layout keys in all.
- **The guide (`EMAIL_DESIGN.md`, from `design-guide.ts`):**
  - an "Openers and composition" rules section: one visual anchor in the first screen, never two same-shaped sections in a row, one accent, a visible person, a designed closer;
  - an `EMAIL_OPENERS` catalog of which first screen each email type uses and whether it needs a picture;
  - a Sections list, and copy rules for offers, operational mail and deadlines.
- **Unit's starters:**
  - The welcome, product-launch, newsletter, promo, re-engagement and event-invite starters open with a spot, a panel, a masthead, a poster, a soft panel and an event panel, still image-free.
  - A new **`service-notice`** recipe (payment failed, incident, maintenance, price change, shutdown) follows a fixed order: what happened, what it means, what to do, by when, who to ask.
- **Lint:** `background-image-fallback`, for a section with a background picture and no background colour.
- **`rotateHue()`** in `color.ts`: one brand colour gives a gradient its second stop. The catalog's `ComponentPropType` gains `"object"` (for `background-image`).
- **Samples, 61 in all:**
  - Every marketing sample opens with its own first screen and changes shape from section to section.
  - The ten original marketing samples are rebuilt with the same keys and variables.
  - 8 new: `daily-brief`, `link-roundup`, `essay-letter`, `community-update`, `seasonal-menu`, `rewards-poster`, `travel-guide` and `webinar-invite`.
  - Photos are cropped to their frame in the URL.

### Changed

- **Samples carry the sender's name, not the Unitpost logo** (the 36 that used `DEFAULT_LOGO_URL` now set a wordmark). `newsletter` and `july-newsletter` are rebuilt with the same keys; `newsletter` no longer declares `{{headline}}`.
- **`emailDesignGuideMarkdown()`** moved to `design-guide-doc.ts`; it's still exported from the package root.

### Fixed

- **Design lint false alarms:**
  - `text-transform` no longer counts as an unsupported `transform`.
  - A text block that paints its own background (an inline-block chip) is checked against that background.
  - Hairline-only and spacer-only sections count as dividers and space.
  - A section holding only images is a photo meant to bleed, not a missing gutter.
  - The starter-copy check reads a quote inside its curly quotes.
- **The `summary` band without a `meta` line** printed a lone space that the TSX round trip turned into an empty block; it now uses a spacer.

## 0.5.0

Publishes when this version reaches `main` (`publish-email.yml`). **Breaking:** the "Sent with Unitpost" mark is now off unless you ask for it, so HTML and plain text rendered without `showPoweredBy` differ from 0.4.0 (they no longer end with the mark), and a document that never opted into dark mode now declares itself light-only (its `<head>` differs; the body does not). Nothing else renders differently. This release also adds a local preview server, an `init` command that sets a project up for it, and fixes two ways the TSX dialect read attributes differently from JSX.

### Changed (breaking: rendered HTML and text differ)

- **Light-only unless you opt into dark mode.** A document without `theme.darkMode` (no `<Email dark-mode>`) used to declare `<meta name="color-scheme" content="light dark">` while carrying no dark CSS. Apple Mail and iOS Mail read that as "this email handles dark mode itself", darkened the white card and the backdrop, and left the template's own dark text on them, unreadable. It now declares what it supports: `color-scheme: light` and `supported-color-schemes: light` in the meta tags and as `:root{color-scheme:light;supported-color-schemes:light;}` in the `<style>`, so those clients show the email as designed. `darkMode: "off"` gains the same `:root` rule next to the `light` meta tags it already had. `darkMode: "auto"` is unchanged: dark CSS and `light dark`. Gmail and Outlook.com ignore the declaration either way and apply their own inversion, as before.

- **No branding by default.** `renderToHtml`, `renderToText` and React `render()` added a "Sent with Unitpost" mark (a badge linking to unitpost.com, and a line in the plain text) to every email unless the caller passed `showPoweredBy: false`. The library renders email you send with any provider, so the mark is now opt-in: `{ showPoweredBy: true }`. The Unitpost platform passes it explicitly, so email sent through Unitpost is unchanged.

### Added

- **29 more sample templates** (53 in all), each a complete `EmailDocument` in the EMAIL_DESIGN.md house style with its own accent: transactional (order confirmation, one-time code, out for delivery, appointment reminder, payment failed, usage limit warning, export ready, booking confirmation, support reply, weekly report, document to sign, review request, password changed, subscription cancelled) and marketing (monthly product update, dark product launch, flash sale, editorial new collection, back in stock, onboarding tips, content digest, conference invite, pricing update, holiday greeting, app release notes, birthday reward, founder letter, new listings digest, impact report). Every sample now carries `sampleValues`: demo values for its `{{variables}}`, so a preview renders a finished email. `BRAND`, `BRAND_THEME` and `DEFAULT_LOGO_URL` moved to `sample-kit.ts` and are re-exported from `samples.ts` unchanged. The existing 24 samples render as before.

- **`npx @unitpost/email dev [folder]`**: a local preview server for a folder of emails (default `emails/`). It lists React email modules (default export; preview props from `Component.PreviewProps`) and `.json` EmailDocuments, reloads on save, and shows each email at desktop and mobile width, in light and dark, with its HTML, plain text, size and `lintEmailDesign` checks. **Send test** sends the email you're looking at through Unitpost when `UNITPOST_API_KEY` and `UNITPOST_FROM` are set. React emails are bundled with the project's esbuild (`npm install -D esbuild`, an optional peer dependency). It listens on 127.0.0.1 only.
- **`npx @unitpost/email init [folder]`** sets a project up: it writes a starter email (`welcome.tsx`, or `welcome.jsx` in a project without TypeScript) with `PreviewProps` to `emails/`, adds an `email:dev` script to `package.json`, and prints the install command for whichever of `@unitpost/email`, `react`, `zod` and `esbuild` (and `@types/react` in a TypeScript project) is missing, for the project's package manager (npm, pnpm, yarn or bun; in a workspace package, the workspace root's). It never overwrites a file or a script and installs nothing itself. The folder goes into the script, so it must be a plain relative path (letters, digits and `. _ - / @ +`).
- **`printSimpleText(doc)`** prints a Simple document in the `text` format `parseSimpleText` reads: lines with their bold, italic, underline, strike, links, colour, highlight, size and font, centred or right-aligned lines, lists and images. Text that would read as markup, an entity or a list item is escaped so it reads back as written. **`simpleDocumentText(doc)`** returns that text only when parsing it again renders the same email, and null otherwise (an indented line, or a block a Simple email has no line for), so a caller never edits a lossy copy. Nothing that exists changes.
- **Golden renders** (`src/golden.json`, `npm run golden:update`): `npm test` pins the HTML and plain text of every sample, every layout and a set of parity fixtures, and checks that each fixture written in React and as a TSX string gives the same document and the same HTML.

### Fixed

- **Bare attributes in TSX.** `parseTsx` dropped an attribute with no value, so `<List ordered>` was a bulleted list; in JSX it means `ordered={true}`, and now it does here too. A spread such as `{...props}` is skipped whole instead of having its words read as attributes.
- **Nesting errors in React.** A `<Row>` inside a `<Section>` failed in React with an opaque schema error, and React worded the other nesting errors (a `<Row>` child that isn't a `<Column>`, a container inside a `<Column>`) differently from `parseTsx`. React now refuses the same markup as `parseTsx`, with the same message. Whitespace between `<Column>`s inside a `<Row>` is formatting in React too, as it already was in TSX. Nothing that rendered before changes.
- **Single-quoted attributes in TSX.** `href='https://…'` (valid JSX) was dropped; it now reads as the string.
- **Line breaks in TSX.** `parseTsx` read a `<br>` inside `<Text>`, `<Heading>` or a list item as nothing (`<Text>a<br />b</Text>` became "ab"), and `printTsx` printed a stored line break as a newline that read back as a space. A `<br>` (any spelling) is now the document's soft line break ("\n", the editor's Shift+Enter), and `printTsx` prints one as `<br />`, so print → parse keeps it; whitespace around a `<br>` is the markup's formatting. `htmlToBlocks` keeps a paragraph's `<br>` as a line break too (it was a space). Rendering is unchanged: the renderer already draws a stored line break as `<br />`, so no saved document renders differently; only TSX that contains `<br>` parses to what it says.

## 0.4.0 — 2026-10-26

Published 2026-10-26. This release adds a Design-mode document element, editor conversion and a body border. Every existing call (`parseTsx`, `printTsx`, `renderToHtml`, `getComponentDoc`) behaves as before; the rendering changes are the fixes below (`<title>` text, library images in HTML blocks, character references in TSX, rows narrower than their columns' total) and the opt-in dark-mode swap for `ink` icons.

### Added

- **`<Email>` document element** (`Email` in React): one outermost element sets the theme, preview text and category, so a single TSX string is a complete, styled email. `parseTsxDocument` returns the document plus `warnings`; `printTsx(doc, { document: true })` prints it back. A `<Email>` anywhere other than outermost parses as before.
- **Editors:** `templateEditor`, `convertTemplateDocument` and `TEMPLATE_EDITORS` move a template between Simple, Design and Code, listing what a switch can't carry. `htmlToBlocks` turns HTML into Design blocks where it can.
- **`theme.bodyBorder`**: a stroke around the body card that follows `bodyRadius`.
- Docs helpers: `EMAIL_ELEMENT_DOC`, `getDocumentedComponent`, `DOCUMENTED_COMPONENTS`, `EMAIL_ELEMENT_ATTRIBUTES`, `applyDocumentAttrs`.
- **Email design guide** (`EMAIL_DESIGN.md`, generated from `design-guide.ts`): `EMAIL_DESIGN_RULES`, `EMAIL_RECIPES` (welcome, receipt, sign-in code, password reset, product launch, newsletter, promo, re-engagement, event invite), `recipeStarter(type, { accent, logo, name, website, font })` for a complete, brand-themed starter email, `matchEmailRecipe`, `emailFontStack`, `emailDesignPromptSection`.
- **Themed bands**: `brandPalette(accent)` derives every colour from one brand accent with WCAG AA text contrast; 18 new layouts built on it (brand / wordmark headers; headline, contrast, gradient, status and media heroes; feature section, icon rows, stats, order summary, code card, callout, offer card, event details, product grid; contrast CTA; sign-off). `buildThemedLayout(key, palette)` rebuilds one in a brand's colours; the builders are under `emailBands`.
- **Hosted email assets**: `EMAIL_ICONS` (184 Lucide icons as PNG in four looks), `EMAIL_PLACEHOLDERS`, `emailIconUrl`, `emailPlaceholderUrl`, `parseEmailIconUrl`, `darkModeIconTwin`. In an opted-in dark-mode email whose dark card is dark, an `ink` icon on the body card carries its `white` copy, hidden, and the dark CSS swaps them (`.ee-dm-hide` / `.ee-dm-show`; the copy is hidden from Outlook for Windows). A `darkColors.bodyColor` set to a light colour keeps the ink icon.
- **Dark mode, opt-in** (`theme.darkMode: "auto"` or `<Email dark-mode="auto">`, plus `theme.darkColors` / `<Email dark-colors={{ … }}>`): an opted-in Design email carries `prefers-color-scheme: dark` CSS (plus Outlook.com's `[data-ogsc]` / `[data-ogsb]` hooks) that swaps the backdrop, the body card, text in the theme's text colour and links in the theme's link colour to a dark palette (Text, Heading, list, Markdown and Link blocks alike). Copy on a section, row, column or block with its own background (backgroundColor, a `bg-` class or a customCss background; the layer that ends up painting, in render order, so a later transparent one shows the card), highlighted inline text and links, buttons, images and anything given its own colour keep their colours. Unset dark colours are derived (near-black backdrop and card, light text, the link colour lifted to AA on the card). `darkMode: "off"` declares the email light-only (`color-scheme: light`). **A theme without `darkMode` renders exactly as before** (no dark CSS or classes, `color-scheme: light dark`): turning it on for every existing template would have changed emails sent through `/v1` unasked, and copy given its own dark colour would have gone unreadable on the dark card. Helpers: `darkPalette`, `darkModeCss`, `darkContrast`, `darkModeEnabled`. The editor canvas (`editor: true`) renders without them.
- **Outlook (mso) conditionals** on every sent Design email: the VML/Office namespaces on `<html>`, `OfficeDocumentSettings` at 96 DPI, `mso-table-lspace/rspace: 0` and `mso-line-height-rule: exactly`, and a fixed-width "ghost" table that holds the card at `theme.contentWidth` in Outlook for Windows (which ignores `max-width`). Buttons keep the padded-table markup, which already renders in Outlook, so no VML button. Not added in the editor canvas.
- **`lintEmailDesign(doc)`**: design hints for a Design email (contrast, alt text, placeholder links / copy / images, heading structure, a marketing email with no action, Markdown, a hand-written footer, gradient without a fallback colour, tiny text, and `dark-contrast`: dark-mode text or links that don't read on the dark card, and, as a `check`, a background behind a variant such as `sm:bg-white` or `hover:bg-…`, whose block keeps its light-mode text where the background doesn't apply; `button-style`: a button in another shape than the email's other buttons, or, as a `check`, another fill; `icon-contrast`: an `ink` icon on a dark background or a `white` one on a light background). Colour helpers: `contrastRatio`, `readableTextOn`, `shadeToContrast`, `mix`, `parseColor`.

### Changed

- Layouts: the image bands (`hero-image`, `content-article`, `columns-split`) use neutral placeholders instead of hot-linked stock photos; sample alt text and copy no longer name real companies; `footer-social` text is AA-readable. Saved documents are unaffected.

### Fixed

- `sanitizeEmailHtml` drops a `<title>`'s text. Before, a whole email's `<head><title>…</title>` left that text visible at the top of the body. Only HTML that contains a `<title>` renders differently.
- A library image inside an HTML block (`<img src="/img/{id}">`) resolves against `assetBaseUrl`, the same as an `Image` block's. Before, it stayed relative and broke in the inbox. That's what a Design template converted to Code produces. Only HTML with a relative library image path renders differently, and only when an `assetBaseUrl` is set. `resolveHtmlImageSrcs(html, assetBaseUrl)` does the same for any HTML string.
- The TSX dialect decodes character references in text and string attributes, as JSX does: `<Button>Book a call &rarr;</Button>` is an arrow (it was the literal `&rarr;`), `href="…?a=1&amp;b=2"` is `?a=1&b=2`. Numeric references and the names email copy uses (punctuation, arrows, currency, accented letters) decode; an unknown name stays as written, and `&amp;rarr;` is the text `&rarr;`. `htmlToBlocks` decodes once too: `&#38;rarr;` in imported HTML is the text `&rarr;`, not an arrow. `printTsx` escapes text that looks like a reference, and `"`, `<` and `>` where they'd break the markup, so a print → parse round-trip keeps it.
- `printTsx` prints the per-side `margin` / `padding` boxes and `componentRef` as object literals (`padding={{ top: 40, left: 32 }}`), which `parseTsx` already read. Before, they were left out, so a design printed and parsed back (the Code tab, an agent editing from TSX) lost its inspector spacing and component links.
- `safeUrl` / `safeImageUrl` read the scheme the way a browser does: tabs and newlines anywhere, and C0 controls or spaces at the ends, are removed before the check (and from the URL returned), so `java\tscript:alert(1)` becomes `#`. Before, a URL with a tab inside its scheme passed as relative.
- A `<Row>` whose columns add up to less than 100% leaves the rest empty (`rowEmptyShare`): a single column at 50% is half the row wide. Before, table layout stretched the columns to fill the row. A remainder under 5% (or the column count) is rounding and changes nothing, so only rows that set narrower columns render differently.
- `printTsx(doc, { document: true })` escapes `<` and `>` in `<Email>` attributes, so a preview text like `Save > spend` parses back unchanged instead of spilling into the body.
- `htmlToBlocks` keeps an element whose images share it with copy or with other images (a logo beside a line of text, a row of badges) as HTML. Before, a paragraph like that became a single `Text` or `Image` block, and the image or the other images were dropped without a warning. A single image on its own still becomes an `Image`.

## 0.3.0 — 2026-10-16

Published 2026-10-16. 0.2.0 shipped the React entry; this release is the Simple-mode validator, the wider `text` format and a security fix.

### Added

- **Simple-mode validator** — `normalizeSimpleDocument(doc)` reduces a Simple document to what a Simple email can carry (lines, blank lines, bold/italic/underline/strike, colour, highlight, 13/18/24px sizes, font-menu fonts, links, lists, images, `{{variables}}`) and lists what it flattened or removed; `isNormalizedSimpleDocument`, `expandSimpleBlocks`, `snapSimpleTextSize`, `simpleFontStack`, `isSimpleColor`, `templateKind`, `SIMPLE_TEXT_SIZES`.
- **`parseSimpleText(text)`** returns the Simple document plus `warnings`; the `text` format now also takes `<s>`, `<br>`, `<span style="color / background-color / font-size / font-family">`, `<div style="text-align:center|right">` around a line, and an `<img>` alone on a line. `SIMPLE_TEXT_GUIDE` states the whole format.
- `cssValue(value)` — one CSS value made safe for a `style="…"` attribute.
- `renderToText` option `links`: `false` prints link labels without URLs; `"action"` does the same but prints a button as one `Label: url` line. Default `true` (unchanged).
- `renderToHtml` option `buttonLinkFallback`: a small grey "Button not working? Copy this link into your browser:" line with the link under each button. Off by default.

### Changed (breaking: rendered HTML differs for the documents below)

- Simple emails: a document holding blocks the Simple fragment can't draw (a section, row, button, spacer, Markdown / code / HTML block) renders their lines instead of dropping them — such a document used to send an empty body.
- `textToSimpleDocument`: unsupported HTML tags and TSX components used as markup — paired (`<p>…</p>`, an opening tag with its closing tag later), self-closing or void — are removed (their text kept) instead of staying as literal text; a lone mention ("the `<p>` tag") stays as written; attribute values are entity-decoded once (`?a=1&amp;b=2`); lists carry no margin.
- `simplifyEmailDocument` ends with `normalizeSimpleDocument`: headings become bold Large/Huge lines.
- `resolveVariablesWithContact`: an undeclared built-in contact field (`{{first_name}}`, `{{last_name}}`, `{{email}}`, …) resolves from the contact; `documentHasPerRecipientVariables` counts it.

### Fixed

- **Style attribute injection**: run colour / highlight / font, block `customCss` and theme colour / font values were interpolated raw into `style="…"`, so a value like `red" onmouseover="…` added an attribute. Every value now passes `cssValue` (`customCss`: the same characters minus `;`).

## 0.2.0 — 2026-10-12

### Added

- **`@unitpost/email/react`** — write emails as React components (`Section`, `Heading`, `Text`, `List`, `Button`, …) and call `render(<Email />)` for the HTML string. It lowers to the same `EmailDocument` as `parseTsx` and the visual editor. `react` is an optional peer; the core package stays React-free.
  - `<a href>`, `<strong>`/`<b>`, `<em>`/`<i>`, `<u>`, `<s>` and `<span style>` (a React style object or a CSS string) inside `<Text>`, `<Heading>` and `<li>` become formatted runs, the same as in `parseTsx`.
  - Multi-line `<Markdown>`, `<Code>` and `<Html>` keep their newlines and are dedented like `parseTsx`. Pass multi-line content as a template literal: ``<Markdown>{`…`}</Markdown>``.
  - Props with a schema default are optional in TypeScript (`<Text>Hi</Text>` needs no `fontSize`, `align` or `marginBottom`); values are still checked (`level={7}` is an error). `borderWidth`, `borderStyle`, `borderColor` and `borderRadius` are declared on `Section`, `Row`, `Column` and `Image`.
- `hasPoweredByText(text)` — whether a text part already carries the mark (new line or the previous URL), used by `appendPoweredByText` for idempotency.

### Changed (breaking: rendered HTML and text differ)

- **The branding mark reads "Sent with Unitpost"**, not "Powered by Unitpost", in the designed shell, Simple emails and `appendPoweredBy`. Same look, link and `utm_medium=powered_by` sentinel.
- **Text parts end in one line, `Sent with Unitpost`** (words only, no URL), instead of "Powered by Unitpost" plus the full tracked URL (`POWERED_BY_TEXT`, `renderToText`, `appendPoweredByText`). `htmlToPlainText` turns the HTML mark into the same line.

### Fixed

- Simple emails: the "Unitpost" link in "Sent with Unitpost" was white (`#ffffff`) and invisible on white reading panes. It now uses the footer grey.
- `appendPoweredByText` skipped the mark when the body merely mentioned "Sent with Unitpost" anywhere; only a text part whose last line ends with the mark (or the previous URL line) counts as branded now.
- Marketing footer: the company line `{{company_name}} · {{company_address}}` no longer ends (or starts) with a dangling `·` when only one of the two is set.

## 0.1.5 — 2026-08-19

### Fixed

- **Broken package entry points (again).** `0.1.4` published with `main`/`exports` still pointing at `./src/index.ts`, which is not in the tarball — the same bug as `0.1.0`. This release points at `dist/`. `0.1.4` is unimportable; use `0.1.5`.

### Changed

- Public source lives at [`github.com/unitpostcom/email`](https://github.com/unitpostcom/email). The npm `repository` / `bugs` fields now point there.
- README rewritten for GitHub and npm (same file): install first, playground / gallery / components links, rendered example screenshots.

## 0.1.4 — 2026-07-17

### Changed

- **Pre-built footer bands no longer hard-code compliance content.** `footer-simple`, `footer-rich`, and `footer-social` previously baked in a "You're receiving this because…" line and a placeholder postal address. Those are dropped; the bands now carry only chrome (logo, nav/help links, a "just reply" line). If you relied on the band supplying unsubscribe/address text, add your own.

## 0.1.3 — 2026-07-14

No library-facing changes.

## 0.1.2 — 2026-07-12

### Fixed

- **TSX round-trip corrupted Markdown/Code content.** `printTsx` pretty-prints paired-tag content with per-line indentation, but `parseTsx` only trimmed the ends — so indentation leaked into stored `markdown`/`code` and accumulated on every print→parse cycle. The parser now dedents that content.

### Added

- `createBlock(type, overrides?)` — a second argument merging caller props over the defaults before schema validation.

## 0.1.1 — 2026-07-12

### Fixed

- **Broken package entry points.** `0.1.0` published with `main`/`exports` pointing at `./src/index.ts`, which is not in the tarball. `0.1.1` points at `dist/`. `0.1.0` is deprecated on npm.

## 0.1.0 — 2026-07-10

First public release.

### Added

- **Document model** — `EmailDocument`: `Section` / `Row` / `Column` plus `Heading`, `Text`, `Button`, `Link`, `Image`, `Divider`, `Spacer`, `Markdown`, `Code`, and sanitized raw-`Html` blocks.
- **Renderer** — `renderToHtml`: table-based, inline-styled HTML for Outlook, Gmail, and Apple Mail.
- **Constrained-TSX codec** — `parseTsx` / `printTsx`.
- **Variables** — `{{variable}}` interpolation with `resolveVariables`.
- **Component catalog** — `COMPONENT_CATALOG`.
- **Pre-built layouts** — `SECTION_LAYOUTS`.
- **Samples** — `SAMPLE_TEMPLATES`.
- **Sanitizer** — `sanitizeEmailHtml`.
