// Every limit of Template language v2 in one place (docs/product/DYNAMIC_TEMPLATES.md §6).
// The docs, the API errors, the MCP descriptions and Unit's rules read these
// numbers, so changing one here changes what every surface says.

export const LIMITS = {
  // Items a Loop block shows when its `max` isn't set.
  defaultRepeatItems: 20,
  // The most items one {% for %} or Loop block renders; past it the list is cut and a
  // warning says so.
  maxItemsPerLoop: 100,
  // Loop iterations across the whole message (nested loops multiply).
  maxIterations: 2000,
  // Loops inside loops: shipments → items is two.
  maxLoopNesting: 2,
  // Time to render every part of one message.
  maxRenderMs: 100,
  // CPU time for the one more try a message gets after maxRenderMs
  // (renderTemplateForSend). The most a render may take: past it the email fails.
  retryRenderMs: 2_000,
  // Steps of work per message, a backstop under maxRenderMs that doesn't
  // depend on a clock: a node or an expression is one, and so is each item a
  // filter, a loop or a comparison goes through, each 64 characters of text
  // it reads, and each part of a path of more than 8 parts (evaluate.ts,
  // CLOCK_EVERY_STEPS). The clock is read every 256 steps.
  maxSteps: 250_000,
  // The JSON data one message is rendered with, the contact included: a
  // backstop. Callers meet the lower send limits below first.
  maxDataBytes: 256 * 1024,
  // Send data that holds a list or an object (`template.variables`, sample
  // data, an automation mapping of a whole list or object): its size and how
  // deep a value nests. The API checks these (apps/web template-data-schema,
  // DYNAMIC_TEMPLATES.md §6 Q6); data of only text and numbers keeps its
  // older per-value checks.
  maxSendDataBytes: 100 * 1024,
  maxSendDataDepth: 8,
  // One rendered part (subject, HTML, text, SMS body).
  maxOutputBytes: 1024 * 1024,
  // Gmail clips messages over 102 KB; warn before that.
  htmlWarnBytes: 90 * 1024,
  // Template source per field. Not enforced yet (DYNAMIC_TEMPLATES.md §11.1):
  // each body field's own API limit bounds it today.
  maxTemplateBytes: 512 * 1024,
  // Tags inside tags, and parentheses, `not` and `and`/`or` chains inside one
  // expression: deeper than this is refused when the template is saved, before
  // the parser or the renderer can run out of stack.
  maxNesting: 100,
  // A `date` filter's format text ("%B %-d, %Y" is 10).
  maxDateFormatChars: 200,
  // A field path a list filter reads (`map: "variant.size"`), as a field name.
  maxFieldPathChars: 200,
  // A locale, currency or time zone a filter is given ("de-DE", "EUR",
  // "America/Argentina/ComodRivadavia" is 32). Also bounds the formatter cache.
  maxLocaleChars: 64,
} as const;

// What a template meets at the API, for every text that says so (the OpenAPI
// descriptions, the MCP tools and resources, the skill, the guides).
export const TEMPLATE_RENDER_LIMIT_FACT = `A template's finished HTML is at most ${LIMITS.maxOutputBytes / 1024 / 1024} MB with Unitpost's footer, and it renders in at most ${LIMITS.retryRenderMs / 1000} seconds of processing time. Past either, the call is a \`422\` \`template_render_error\` and nothing is sent; show fewer items.`;

export type Limits = { -readonly [K in keyof typeof LIMITS]: number };
