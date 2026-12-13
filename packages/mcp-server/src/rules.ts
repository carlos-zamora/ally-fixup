/**
 * Rule knowledge used by triage and the report. Kept as plain tables so the
 * behaviour is deterministic and easy to review.
 */
import type { FixClass } from "./model.js";

/**
 * auto: a code change that needs no content or design judgement.
 * assisted: the fix needs words or visuals a person should review (alt text, contrast).
 * manual: outside safe automation (focus logic, captions, custom control patterns).
 */
const WEB_CLASS: Record<string, FixClass> = {
  "aria-allowed-attr": "auto",
  "aria-allowed-role": "auto",
  "aria-command-name": "auto",
  "aria-conditional-attr": "auto",
  "aria-deprecated-role": "auto",
  "aria-dialog-name": "auto",
  "aria-hidden-body": "auto",
  "aria-hidden-focus": "auto",
  "aria-input-field-name": "auto",
  "aria-meter-name": "auto",
  "aria-progressbar-name": "auto",
  "aria-prohibited-attr": "auto",
  "aria-required-attr": "auto",
  "aria-required-children": "assisted",
  "aria-required-parent": "assisted",
  "aria-roles": "auto",
  "aria-toggle-field-name": "auto",
  "aria-tooltip-name": "auto",
  "aria-valid-attr": "auto",
  "aria-valid-attr-value": "auto",
  "autocomplete-valid": "auto",
  "blink": "auto",
  "button-name": "auto",
  "definition-list": "auto",
  "dlitem": "auto",
  "document-title": "auto",
  "duplicate-id-aria": "auto",
  "empty-heading": "assisted",
  "empty-table-header": "assisted",
  "frame-title": "auto",
  "frame-focusable-content": "auto",
  "html-has-lang": "auto",
  "html-lang-valid": "auto",
  "html-xml-lang-mismatch": "auto",
  "input-button-name": "auto",
  "label": "auto",
  "link-name": "auto",
  "list": "auto",
  "listitem": "auto",
  "marquee": "auto",
  "meta-refresh": "auto",
  "meta-viewport": "auto",
  "meta-viewport-large": "auto",
  "nested-interactive": "assisted",
  "presentation-role-conflict": "auto",
  "scrollable-region-focusable": "auto",
  "select-name": "auto",
  "summary-name": "auto",
  "tabindex": "auto",
  "td-headers-attr": "auto",
  "th-has-data-cells": "assisted",
  "valid-lang": "auto",
  "image-alt": "assisted",
  "input-image-alt": "assisted",
  "role-img-alt": "assisted",
  "svg-img-alt": "assisted",
  "area-alt": "assisted",
  "object-alt": "assisted",
  "image-redundant-alt": "assisted",
  "color-contrast": "assisted",
  "color-contrast-enhanced": "assisted",
  "link-in-text-block": "assisted",
  "target-size": "assisted",
  "heading-order": "assisted",
  "landmark-banner-is-top-level": "assisted",
  "landmark-complementary-is-top-level": "assisted",
  "landmark-contentinfo-is-top-level": "assisted",
  "landmark-main-is-top-level": "assisted",
  "landmark-no-duplicate-banner": "assisted",
  "landmark-no-duplicate-contentinfo": "assisted",
  "landmark-no-duplicate-main": "assisted",
  "landmark-one-main": "assisted",
  "landmark-unique": "assisted",
  "page-has-heading-one": "assisted",
  "region": "assisted",
  "bypass": "assisted",
  "skip-link": "auto",
  "label-title-only": "assisted",
  "label-content-name-mismatch": "assisted",
  "focus-order-semantics": "manual",
  "identical-links-same-purpose": "manual",
  "server-side-image-map": "manual",
  "video-caption": "manual",
  "audio-caption": "manual",
  "no-autoplay-audio": "manual",
  "css-orientation-lock": "manual",
  "p-as-heading": "assisted",
  "table-duplicate-name": "assisted",
  "table-fake-caption": "assisted",
  "scope-attr-valid": "auto",
  "accesskeys": "auto",
  "avoid-inline-spacing": "assisted",
};

/** Rules whose fix is visual (colour, size, spacing): preview before committing. */
export const VISUAL_RULES = new Set([
  "color-contrast",
  "color-contrast-enhanced",
  "link-in-text-block",
  "target-size",
  "avoid-inline-spacing",
  "focus-visible",
  "BoundingRectangleSizeReasonable",
]);

/** Rules whose fix is LLM-written content (names, alt text): commit with A11y-Review: content. */
export const CONTENT_RULES = new Set([
  "image-alt",
  "input-image-alt",
  "role-img-alt",
  "svg-img-alt",
  "area-alt",
  "object-alt",
  "image-redundant-alt",
  "empty-heading",
  "empty-table-header",
  "document-title",
  "frame-title",
]);

/** Page-level web rules: the fix lives in the page/layout file, not a component. */
export const PAGE_LEVEL_RULES = new Set([
  "html-has-lang",
  "html-lang-valid",
  "html-xml-lang-mismatch",
  "document-title",
  "meta-viewport",
  "meta-viewport-large",
  "meta-refresh",
  "landmark-one-main",
  "page-has-heading-one",
  "region",
  "bypass",
]);

export function classifyRule(tool: string, ruleId: string): FixClass {
  if (tool === "axe-windows") return classifyWindowsRule(ruleId);
  const id = tool === "axe-core" ? ruleId : (STATIC_TO_AXE[ruleId] ?? ruleId);
  return WEB_CLASS[id] ?? "assisted";
}

function classifyWindowsRule(ruleId: string): FixClass {
  if (/^Name(NotNull|NotEmpty|NotWhiteSpace|NoSiblingsOfSameType|IsInformative|ExcludesControlType|ExcludesLocalizedControlType|ExcludesPrivateUnicodeCharacters|IsNotEmpty)/.test(ruleId)) return "auto";
  if (/^(LocalizedControlType|HelpText|ItemType|ItemStatus|IsControlElement|IsContentElement|ControlViewSiblings|HeadingLevel|LandmarkNoDuplicate|OrientationProperty)/.test(ruleId)) return "auto";
  if (/Pattern|BoundingRectangle|ClickablePoint|ChildrenNotAllowed|ParentChild|SelectionItem|ComboBoxShouldNotSupportScrollPattern|EdgeBrowserHasBeenDeprecated|FrameworkDoesNotSupportUIAutomation|ProgressBarRange|SplitButton/.test(ruleId)) return "manual";
  if (/Keyboard|Focusable|Focus/.test(ruleId)) return "assisted";
  return "assisted";
}

// --- WCAG mapping ------------------------------------------------------------

/** axe tag "wcag412" → "4.1.2", "wcag1410" → "1.4.10". */
export function wcagFromAxeTags(tags: string[]): string[] {
  const out = new Set<string>();
  for (const t of tags) {
    const m = t.match(/^wcag(\d)(\d)(\d{1,2})$/);
    if (m) out.add(`${m[1]}.${m[2]}.${m[3]}`);
  }
  return [...out].sort();
}

/** Axe.Windows `A11yCriteriaId` names → WCAG success criteria. */
const AXE_WINDOWS_STANDARDS: Record<string, string[]> = {
  InfoAndRelationships: ["1.3.1"],
  NameRoleValue: ["4.1.2"],
  ObjectInformation: ["4.1.2"],
  Keyboard: ["2.1.1"],
  NoKeyboardTrap: ["2.1.2"],
  FocusOrder: ["2.4.3"],
  FocusVisible: ["2.4.7"],
  HeadingsAndLabels: ["2.4.6"],
  Labels: ["3.3.2"],
  LabelsOrInstructions: ["3.3.2"],
  UseOfColor: ["1.4.1"],
  ContrastMinimum: ["1.4.3"],
  NonTextContrast: ["1.4.11"],
  NonTextContent: ["1.1.1"],
  Parsing: ["4.1.1"],
  AvailableActions: ["4.1.2"],
  TargetSize: ["2.5.8"],
};

export function wcagFromAxeWindows(standard: string | undefined, ruleId: string): string[] {
  if (standard && AXE_WINDOWS_STANDARDS[standard]) return AXE_WINDOWS_STANDARDS[standard]!;
  if (/^Name|LocalizedControlType|ControlType|Pattern/.test(ruleId)) return ["4.1.2"];
  if (/Keyboard|Focusable/.test(ruleId)) return ["2.1.1"];
  if (/Heading|Landmark|ParentChild|Children/.test(ruleId)) return ["1.3.1"];
  return [];
}

/** Static-analysis rules → the axe rule they correspond to (for merging and classification). */
export const STATIC_TO_AXE: Record<string, string> = {
  "jsx-a11y/alt-text": "image-alt",
  "jsx-a11y/anchor-has-content": "link-name",
  "jsx-a11y/control-has-associated-label": "button-name",
  "jsx-a11y/label-has-associated-control": "label",
  "jsx-a11y/html-has-lang": "html-has-lang",
  "jsx-a11y/lang": "html-lang-valid",
  "jsx-a11y/iframe-has-title": "frame-title",
  "jsx-a11y/aria-props": "aria-valid-attr",
  "jsx-a11y/aria-proptypes": "aria-valid-attr-value",
  "jsx-a11y/aria-role": "aria-roles",
  "jsx-a11y/role-has-required-aria-props": "aria-required-attr",
  "jsx-a11y/role-supports-aria-props": "aria-allowed-attr",
  "jsx-a11y/no-redundant-roles": "aria-allowed-role",
  "jsx-a11y/tabindex-no-positive": "tabindex",
  "jsx-a11y/heading-has-content": "empty-heading",
  "jsx-a11y/img-redundant-alt": "image-redundant-alt",
  "jsx-a11y/autocomplete-valid": "autocomplete-valid",
  "jsx-a11y/no-distracting-elements": "marquee",
  "jsx-a11y/scope": "scope-attr-valid",
  "jsx-a11y/aria-unsupported-elements": "aria-allowed-attr",
  "jsx-a11y/no-access-key": "accesskeys",
  "jsx-a11y/media-has-caption": "video-caption",
  "vuejs-accessibility/alt-text": "image-alt",
  "vuejs-accessibility/anchor-has-content": "link-name",
  "vuejs-accessibility/form-control-has-label": "label",
  "vuejs-accessibility/heading-has-content": "empty-heading",
  "vuejs-accessibility/iframe-has-title": "frame-title",
  "vuejs-accessibility/aria-props": "aria-valid-attr",
  "vuejs-accessibility/aria-role": "aria-roles",
  "vuejs-accessibility/tabindex-no-positive": "tabindex",
  "vuejs-accessibility/media-has-caption": "video-caption",
  "@angular-eslint/template/alt-text": "image-alt",
  "@angular-eslint/template/elements-content": "button-name",
  "@angular-eslint/template/label-has-associated-control": "label",
  "@angular-eslint/template/valid-aria": "aria-valid-attr",
  "@angular-eslint/template/role-has-required-aria": "aria-required-attr",
  "@angular-eslint/template/no-positive-tabindex": "tabindex",
  "@angular-eslint/template/table-scope": "scope-attr-valid",
  "@angular-eslint/template/no-distracting-elements": "marquee",
};

export const STATIC_RULE_PREFIXES = ["jsx-a11y/", "vuejs-accessibility/", "@angular-eslint/template/", "svelte/a11y", "lit-a11y/"];

/** Fallback WCAG for static rules via their axe equivalent. */
export const AXE_RULE_WCAG: Record<string, string[]> = {
  "image-alt": ["1.1.1"],
  "link-name": ["2.4.4", "4.1.2"],
  "button-name": ["4.1.2"],
  label: ["1.3.1", "4.1.2"],
  "html-has-lang": ["3.1.1"],
  "html-lang-valid": ["3.1.1"],
  "frame-title": ["4.1.2"],
  "aria-valid-attr": ["4.1.2"],
  "aria-valid-attr-value": ["4.1.2"],
  "aria-roles": ["4.1.2"],
  "aria-required-attr": ["4.1.2"],
  "aria-allowed-attr": ["4.1.2"],
  "empty-heading": ["1.3.1", "2.4.6"],
  "autocomplete-valid": ["1.3.5"],
  marquee: ["2.2.2"],
  "video-caption": ["1.2.2"],
  "scope-attr-valid": ["1.3.1"],
};

// --- Test by hand --------------------------------------------------------------

/** Per-rule checks a person should do after the automated fix. */
export const MANUAL_CHECKS_BY_RULE: Record<string, string> = {
  label: "With NVDA + Firefox and Narrator + Edge: each field announces its label, and error messages are announced on submit",
  "button-name": "Keyboard only and with a screen reader: each icon button announces a meaningful name and still works with Enter/Space",
  "link-name": "With a screen reader's links list: every link has a name that makes sense out of context",
  "image-alt": "Review the drafted alt text: it conveys the image's purpose; decorative images are silent",
  "color-contrast": "Check contrast in hover, focus, disabled and dark-mode states that the scan did not render",
  "aria-hidden-focus": "Tab through the page: focus never lands on hidden content",
  "nested-interactive": "Keyboard and screen reader: each control is reachable and announced once",
  "heading-order": "Screen reader headings list: the outline matches the visual structure",
  "landmark-one-main": "Screen reader landmarks list: one main region with the page content",
  region: "Screen reader landmarks list: all content sits inside a landmark",
  "target-size": "Touch / pointer: small targets are easy to hit without activating neighbours",
  "scrollable-region-focusable": "Keyboard only: scrollable regions can be scrolled with the arrow keys",
  "document-title": "The tab title describes the page and changes on navigation",
  "html-has-lang": "Screen reader reads the page in the right language voice",
  NameNotEmpty: "Narrator: the control announces a meaningful name",
  NameNotNull: "Narrator: the control announces a meaningful name",
  IsKeyboardFocusable: "Keyboard only: the control is reachable with Tab and operable with Enter/Space",
};

export const GENERAL_WEB_CHECKS = [
  "Keyboard only: tab through every scanned page; focus is visible, in a logical order, and never trapped",
  "400% zoom / 320 CSS px reflow: no content or function is lost and there is no horizontal scrolling",
  "Text spacing (WCAG 1.4.12) and forced-colors / Windows High Contrast mode",
  "Areas no automated rule covers: captions and audio description, reading order, motion, cognitive load, error recovery",
];

export const GENERAL_WINDOWS_CHECKS = [
  "Keyboard only: every control is reachable with Tab/arrow keys and operable; focus is always visible",
  "Narrator: names, roles and states are announced; dialogs and notifications are announced when they appear",
  "Windows High Contrast / contrast themes: all text and focus indicators remain visible",
  "Text scaling (Settings → Accessibility → Text size at 200%): nothing is clipped",
];

/** Success criteria automated rules cannot test; listed in the report's coverage note. */
export const UNTESTED_CRITERIA_WEB = ["1.2.x (captions, audio description)", "1.3.2 Meaningful sequence", "1.4.10 Reflow", "1.4.13 Content on hover or focus", "2.1.1 Keyboard", "2.4.3 Focus order", "2.4.7 Focus visible", "3.3.1/3.3.3 Error identification and suggestion"];
