import type { SourceHints } from "./types.js";

/**
 * Runs inside the page (serialised by Playwright's `page.evaluate`), so it must
 * be self-contained: no imports, no closures over module scope.
 *
 * For each selector it looks up the element and reads whatever dev-mode
 * metadata the framework leaves on DOM nodes:
 *  - React <=18: fiber `_debugSource` {fileName, lineNumber}
 *  - React 19:   fiber `_debugStack` (an Error whose stack points at the JSX call site)
 *  - Vue 3 / 2:  `__vueParentComponent.type.__file` / `__vue__.$options.__file`
 *  - Angular:    `ng.getOwningComponent(el)` (component class name)
 *  - Svelte:     `__svelte_meta.loc` {file, line, column}
 * plus generic attributes and text that the source locator can grep for.
 */
export function collectHintsInPage(selectors: string[]): (SourceHints | null)[] {
  const trim = (s: string | null | undefined, max: number): string | undefined => {
    if (!s) return undefined;
    const t = s.replace(/\s+/g, " ").trim();
    if (!t) return undefined;
    return t.length > max ? t.slice(0, max) : t;
  };

  const parseStackFrame = (stack: string): { file: string; line?: number; column?: number } | undefined => {
    const lines = stack.split("\n");
    for (const raw of lines) {
      if (/node_modules|\/\.vite\/deps\/|react-jsx-dev-runtime|react-dom|chunk-/.test(raw)) continue;
      const m = raw.match(/(https?:\/\/[^\s)]+?|\/[^\s)]+?):(\d+):(\d+)\)?\s*$/);
      if (!m || !m[1]) continue;
      let file = m[1];
      try {
        if (/^https?:/.test(file)) file = new URL(file).pathname;
      } catch {
        /* keep raw */
      }
      file = decodeURIComponent(file.replace(/\?.*$/, "")).replace(/^\/@fs\//, "/");
      return { file, line: Number(m[2]), column: Number(m[3]) };
    }
    return undefined;
  };

  const reactHints = (el: Element, out: SourceHints): boolean => {
    const key = Object.keys(el).find((k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"));
    if (!key) return false;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const fiber: any = (el as any)[key];
    if (!fiber) return false;
    out.framework = "react";
    let f = fiber;
    for (let i = 0; f && i < 50; i++, f = f.return) {
      if (!out.componentName && f.type && typeof f.type !== "string") {
        out.componentName = f.type.displayName || f.type.name || undefined;
      }
      if (!out.file && f._debugSource && f._debugSource.fileName) {
        out.file = f._debugSource.fileName;
        out.line = f._debugSource.lineNumber;
        out.column = f._debugSource.columnNumber;
        out.via = "react:_debugSource";
      }
      if (!out.file && f._debugStack && typeof f._debugStack.stack === "string") {
        const frame = parseStackFrame(f._debugStack.stack);
        if (frame) {
          out.file = frame.file;
          out.line = frame.line;
          out.column = frame.column;
          out.via = "react:_debugStack";
        }
      }
      if (out.file && out.componentName) break;
    }
    return true;
  };

  const vueHints = (el: Element, out: SourceHints): boolean => {
    let node: Element | null = el;
    for (let i = 0; node && i < 50; i++, node = node.parentElement) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const anyNode = node as any;
      const inst = anyNode.__vueParentComponent;
      if (inst && inst.type) {
        out.framework = "vue";
        out.file = inst.type.__file;
        out.componentName = inst.type.__name || inst.type.name;
        out.via = "vue:__file";
        return true;
      }
      if (anyNode.__vue__ && anyNode.__vue__.$options) {
        out.framework = "vue";
        out.file = anyNode.__vue__.$options.__file;
        out.componentName = anyNode.__vue__.$options.name;
        out.via = "vue2:__file";
        return true;
      }
    }
    return false;
  };

  const svelteHints = (el: Element, out: SourceHints): boolean => {
    let node: Element | null = el;
    for (let i = 0; node && i < 20; i++, node = node.parentElement) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const meta = (node as any).__svelte_meta;
      if (meta && meta.loc) {
        out.framework = "svelte";
        out.file = meta.loc.file;
        // Svelte 4 reports 0-based lines, Svelte 5 1-based; the locator tolerates ±2 lines.
        out.line = typeof meta.loc.line === "number" ? meta.loc.line : undefined;
        out.column = meta.loc.column;
        out.via = "svelte:__svelte_meta";
        return true;
      }
    }
    return false;
  };

  const angularHints = (el: Element, out: SourceHints): boolean => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ng = (window as any).ng;
    if (!ng || typeof ng.getOwningComponent !== "function") return false;
    try {
      const comp = ng.getOwningComponent(el) || ng.getComponent(el);
      if (comp && comp.constructor) {
        out.framework = "angular";
        out.componentName = comp.constructor.name;
        out.via = "angular:getOwningComponent";
        return true;
      }
    } catch {
      /* not an Angular node */
    }
    return false;
  };

  return selectors.map((selector) => {
    let el: Element | null = null;
    try {
      el = document.querySelector(selector);
    } catch {
      return null;
    }
    if (!el) return null;
    const out: SourceHints = {};
    reactHints(el, out) || vueHints(el, out) || svelteHints(el, out) || angularHints(el, out);
    out.tag = el.tagName.toLowerCase();
    out.id = el.id || undefined;
    out.testId = el.getAttribute("data-testid") || el.getAttribute("data-test") || el.getAttribute("data-test-id") || undefined;
    out.nameAttr = el.getAttribute("name") || undefined;
    out.ariaLabel = el.getAttribute("aria-label") || undefined;
    const classes = Array.from(el.classList).filter((c) => c.length > 2 && !/^(css|sc|jsx|svelte|ng|v)-[a-z0-9]+$/i.test(c));
    out.classes = classes.length ? classes.slice(0, 8) : undefined;
    out.text = trim((el as HTMLElement).innerText ?? el.textContent, 80);
    const html = el.outerHTML;
    const end = html.indexOf(">");
    out.openingTag = trim(end > 0 ? html.slice(0, end + 1) : html, 200);
    return out;
  });
}
