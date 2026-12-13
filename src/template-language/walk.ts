// Visits every expression in a tree: the filter check, the data-schema
// inference and the editor's variable list all walk templates this way.

import type { Expr, TemplateNode } from "./ast";

export function forEachExpr(nodes: TemplateNode[], visit: (e: Expr) => void): void {
  const expr = (e: Expr | undefined) => {
    if (!e) return;
    visit(e);
    switch (e.kind) {
      case "path":
        for (const s of e.segments) if ("index" in s) expr(s.index);
        return;
      case "range":
        expr(e.from);
        expr(e.to);
        return;
      case "binary":
        expr(e.left);
        expr(e.right);
        return;
      case "not":
        expr(e.expr);
        return;
      case "filtered":
        expr(e.input);
        for (const f of e.filters) {
          f.args.forEach(expr);
          Object.values(f.named).forEach(expr);
        }
        return;
    }
  };
  const walk = (list: TemplateNode[] | undefined) => {
    for (const n of list ?? []) {
      switch (n.type) {
        case "output":
          expr(n.expr);
          break;
        case "if":
          for (const b of n.branches) {
            expr(b.cond);
            walk(b.body);
          }
          walk(n.otherwise);
          break;
        case "case":
          expr(n.subject);
          for (const w of n.whens) {
            w.values.forEach(expr);
            walk(w.body);
          }
          walk(n.otherwise);
          break;
        case "for":
          expr(n.collection);
          expr(n.limit);
          expr(n.offset);
          walk(n.body);
          walk(n.otherwise);
          break;
        case "skip":
          expr(n.reason);
          break;
      }
    }
  };
  walk(nodes);
}
