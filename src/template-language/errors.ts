// Errors and outcomes of Template language v2 (docs/product/DYNAMIC_TEMPLATES.md §4.4).
//
// Every failure a person can see has a stable `code` they can filter by and a
// plain message. A template never produces a partial message: a render either
// returns its whole output or one of these.

export type SourceLocation = { line: number; column: number };

export const TEMPLATE_ERROR_CODES = [
  // The template itself is malformed (caught at save, in the linter and on render).
  "syntax_error",
  // A value has the wrong shape for what the template does with it.
  "type_error",
  // A filter was given arguments it can't use.
  "filter_error",
  // A limit in LIMITS was reached (iterations, nesting, output size, data size).
  "limit_exceeded",
  // The render ran past its time budget.
  "render_timeout",
  // Something failed that is neither the template's nor the data's fault (a
  // bug). The message is generic; the error is logged (failure(), index.ts).
  "render_error",
] as const;
export type TemplateErrorCode = (typeof TEMPLATE_ERROR_CODES)[number];

export class TemplateError extends Error {
  readonly code: TemplateErrorCode;
  // The data path involved, when there is one ("order.line_items[2].price").
  readonly path?: string;
  readonly location?: SourceLocation;

  constructor(
    code: TemplateErrorCode,
    message: string,
    opts: { path?: string; location?: SourceLocation } = {},
  ) {
    super(message);
    this.name = "TemplateError";
    this.code = code;
    this.path = opts.path;
    this.location = opts.location;
  }

  toJSON(): TemplateErrorJSON {
    return {
      code: this.code,
      message: this.message,
      ...(this.path !== undefined ? { path: this.path } : {}),
      ...(this.location ? { line: this.location.line, column: this.location.column } : {}),
    };
  }
}

// A RangeError the runtime throws for a template or data too big for it (the
// call stack on deep nesting, a string or list past what the engine can hold),
// as the limit_exceeded error a person can act on. The limits in LIMITS should
// stop these first; this is the backstop that keeps one message from failing a
// whole batch. Undefined for anything else (an Intl RangeError for a bad
// locale is the template's filter error, not a limit).
export function rangeErrorAsTemplateError(err: unknown): TemplateError | undefined {
  if (!(err instanceof RangeError)) return undefined;
  if (/call stack|recursion/i.test(err.message)) {
    return new TemplateError(
      "limit_exceeded",
      "This template or its data nests too deeply to render. Flatten it.",
    );
  }
  if (/invalid (string|array|typed array) length|allocation/i.test(err.message)) {
    return new TemplateError(
      "limit_exceeded",
      "This template makes text or a list too large to render. Show fewer items.",
    );
  }
  return undefined;
}

export type TemplateErrorJSON = {
  code: TemplateErrorCode;
  message: string;
  path?: string;
  line?: number;
  column?: number;
};

// `{% skip "reason" %}`: not an error. The template decided this message should
// not go out (Braze's abort_message). Thrown to unwind the render, caught by
// renderTemplate and returned as `skipped`.
export class SkipSignal {
  readonly reason: string;
  constructor(reason: string) {
    this.reason = reason;
  }
}
