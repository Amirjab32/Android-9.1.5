import test from "node:test";
import assert from "node:assert/strict";
import {
  toggleCheckboxOnLines,
  toggleCheckboxCheckStateOnLine,
  handleEditorEnterKey,
  wrapOrToggleMarkdown,
  moveSelectedLines,
  indentOrOutdentLines,
  prepareEndOfNoteForTyping,
  resolveCaretPosForScrollAnchor,
  dispatchNoteWindowKeyDown,
  NOTE_SHORTCUT_GROUPS,
  type UseNoteShortcutsOptions,
} from "./useNoteShortcuts";
import type { Note } from "./store";

test("Alt+C adds and cleanly removes checkboxes with indentation and caret preservation", () => {
  const added = toggleCheckboxOnLines("خرید نان", 4, 4);
  assert.equal(added.text, "☐ خرید نان");
  assert.equal(added.start, 6);
  assert.equal(added.end, 6);

  const removedUnchecked = toggleCheckboxOnLines("☐ خرید نان", 6, 6);
  assert.equal(removedUnchecked.text, "خرید نان");
  assert.equal(removedUnchecked.start, 4);

  const removedChecked = toggleCheckboxOnLines("  ☑ مطالعه فصل ۳", 8, 8);
  assert.equal(removedChecked.text, "  مطالعه فصل ۳");
  assert.equal(removedChecked.start, 6);

  const addedIndented = toggleCheckboxOnLines("  مطالعه فصل ۳", 6, 6);
  assert.equal(addedIndented.text, "  ☐ مطالعه فصل ۳");
  assert.equal(addedIndented.start, 8);
});

test("Ctrl+Enter toggles ☐ ↔ ☑ on checkbox line while preserving caret", () => {
  const checked = toggleCheckboxCheckStateOnLine("  ☐ تمرین ریاضی", 8, 8);
  assert.equal(checked.toggled, true);
  assert.equal(checked.text, "  ☑ تمرین ریاضی");
  assert.equal(checked.start, 8);

  const unchecked = toggleCheckboxCheckStateOnLine("  ☑ تمرین ریاضی", 8, 8);
  assert.equal(unchecked.toggled, true);
  assert.equal(unchecked.text, "  ☐ تمرین ریاضی");
  assert.equal(unchecked.start, 8);

  const plain = toggleCheckboxCheckStateOnLine("یادداشت عادی", 3, 3);
  assert.equal(plain.toggled, false);
});

test("Enter continues non-empty checkbox and clears empty checkbox", () => {
  const cont = handleEditorEnterKey("  ☐ کار اول", 11, 11);
  assert.equal(cont.handled, true);
  assert.equal(cont.text, "  ☐ کار اول\n  ☐ ");
  assert.equal(cont.start, cont.text.length);

  const cleared = handleEditorEnterKey("  ☐ ", 4, 4);
  assert.equal(cleared.handled, true);
  assert.equal(cleared.text, "");
  assert.equal(cleared.start, 0);
});

test("Ctrl+B and Ctrl+I wrap and unwrap markdown cleanly", () => {
  const bolded = wrapOrToggleMarkdown("سلام دنیا", 5, 9, "**");
  assert.equal(bolded.text, "سلام **دنیا**");
  assert.equal(bolded.start, 7);
  assert.equal(bolded.end, 11);

  const unbolded = wrapOrToggleMarkdown(bolded.text, bolded.start, bolded.end, "**");
  assert.equal(unbolded.text, "سلام دنیا");
  assert.equal(unbolded.start, 5);
  assert.equal(unbolded.end, 9);

  const emptyItalic = wrapOrToggleMarkdown("سلام ", 5, 5, "*");
  assert.equal(emptyItalic.text, "سلام **");
  assert.equal(emptyItalic.start, 6);
});

test("Alt+ArrowUp and Alt+ArrowDown swap lines and preserve relative caret", () => {
  const text = "سطر اول\nسطر دوم\nسطر سوم";
  const movedUp = moveSelectedLines(text, 10, 10, "up");
  assert.equal(movedUp.moved, true);
  assert.equal(movedUp.text, "سطر دوم\nسطر اول\nسطر سوم");
  assert.equal(movedUp.start, 2);

  const movedDown = moveSelectedLines(movedUp.text, movedUp.start, movedUp.end, "down");
  assert.equal(movedDown.moved, true);
  assert.equal(movedDown.text, text);
  assert.equal(movedDown.start, 10);
});

test("Tab and Shift+Tab indent and outdent checklist lines by 2 spaces", () => {
  const indented = indentOrOutdentLines("☐ تسک یک", 4, 4, false);
  assert.equal(indented.text, "  ☐ تسک یک");
  assert.equal(indented.start, 6);

  const outdented = indentOrOutdentLines(indented.text, indented.start, indented.end, true);
  assert.equal(outdented.text, "☐ تسک یک");
  assert.equal(outdented.start, 4);
});

test("prepareEndOfNoteForTyping positions caret at the end on a free line", () => {
  const empty = prepareEndOfNoteForTyping("");
  assert.deepEqual(empty, { text: "", caretPos: 0, changed: false });

  const withText = prepareEndOfNoteForTyping("☐ اولین کار");
  assert.deepEqual(withText, {
    text: "☐ اولین کار\n",
    caretPos: "☐ اولین کار\n".length,
    changed: true,
  });

  const alreadyNewline = prepareEndOfNoteForTyping("☐ اولین کار\n");
  assert.deepEqual(alreadyNewline, {
    text: "☐ اولین کار\n",
    caretPos: "☐ اولین کار\n".length,
    changed: false,
  });
});

test("resolveCaretPosForScrollAnchor places caret at anchored visible lineIndex start", () => {
  const text = "سطر اول\nسطر دوم\nسطر سوم\nسطر چهارم";
  assert.equal(resolveCaretPosForScrollAnchor("", 2, 120, 0.5), 0);
  assert.equal(resolveCaretPosForScrollAnchor(text, 2, 0, 0), 0);
  assert.equal(resolveCaretPosForScrollAnchor(text, 2, 1, 0.5), 0);

  const line1Start = "سطر اول\n".length;
  const line2Start = "سطر اول\nسطر دوم\n".length;
  const line3Start = "سطر اول\nسطر دوم\nسطر سوم\n".length;
  assert.equal(resolveCaretPosForScrollAnchor(text, 1, 140, 0.4), line1Start);
  assert.equal(resolveCaretPosForScrollAnchor(text, 2, 240, 0.65), line2Start);
  assert.equal(resolveCaretPosForScrollAnchor(text, 99, 300, 0.9), line3Start);
  assert.equal(resolveCaretPosForScrollAnchor(text, null, 200, 0.34), line1Start);
});

function createTestShortcutOptions(
  overrides: Partial<UseNoteShortcutsOptions> = {}
): UseNoteShortcutsOptions {
  const note: Note = {
    id: "n-1",
    title: "تست",
    content: "خط اول\nخط دوم",
    folder: "all",
    folder_id: null,
    tags: [],
    note_type: "text",
    created_date: "2026-12-17",
    updated_at: 1000,
  };
  return {
    activeNote: note,
    draftNoteType: "text",
    interactiveMode: true,
    isFullscreen: false,
    isHistoryOpen: false,
    isTimerModalOpen: false,
    isShortcutsOpen: false,
    hasBlockingOverlay: false,
    textareaRef: { current: null },
    onEnterEditMode: () => {},
    onExitEditMode: () => {},
    onApplyTextareaEdit: () => {},
    onFollowCaret: () => {},
    onScrollTextareaEdge: () => {},
    onSaveAndSnapshot: () => {},
    onFocusSearch: () => {},
    onOpenOrCreateTodayNote: () => {},
    onCreateTextNote: () => {},
    onCreateLedgerNote: () => {},
    onCreateDebtNote: () => {},
    onInsertTimestamp: () => {},
    onToggleSidebar: () => {},
    onToggleHistory: () => {},
    onToggleShortcutsModal: () => {},
    onNavigateNotesEdge: () => {},
    onOpenSelectedListNote: () => false,
    onEscape: () => {},
    ...overrides,
  };
}

test("Alt+V enters edit mode without moveToEndNewLine and Home/End handle top/bottom navigation", () => {
  const enterCalls: Array<{ moveToEndNewLine?: boolean } | undefined> = [];
  let exitCalls = 0;
  const edgeCalls: Array<"first" | "last"> = [];
  let prevented = 0;

  dispatchNoteWindowKeyDown(
    {
      code: "KeyV",
      ctrlKey: false,
      metaKey: false,
      altKey: true,
      shiftKey: false,
      isComposing: false,
      target: null,
      preventDefault: () => {
        prevented += 1;
      },
    },
    createTestShortcutOptions({
      interactiveMode: true,
      onEnterEditMode: (opts) => enterCalls.push(opts),
    })
  );

  assert.equal(prevented, 1);
  assert.equal(enterCalls.length, 1);
  assert.equal(enterCalls[0], undefined);

  dispatchNoteWindowKeyDown(
    {
      code: "KeyV",
      ctrlKey: false,
      metaKey: false,
      altKey: true,
      shiftKey: false,
      isComposing: false,
      target: null,
      preventDefault: () => {
        prevented += 1;
      },
    },
    createTestShortcutOptions({
      interactiveMode: false,
      onExitEditMode: () => {
        exitCalls += 1;
      },
    })
  );

  assert.equal(exitCalls, 1);

  for (const code of ["Home", "End"] as const) {
    dispatchNoteWindowKeyDown(
      {
        code,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        target: null,
        preventDefault: () => {
          prevented += 1;
        },
      },
      createTestShortcutOptions({
        onNavigateNotesEdge: (edge) => edgeCalls.push(edge),
      })
    );
  }

  assert.deepEqual(edgeCalls, ["first", "last"]);

  const modeNavGroup = NOTE_SHORTCUT_GROUPS.find((g) => g.id === "mode-nav");
  const altVItem = modeNavGroup?.items.find(
    (item) => item.keys.length === 2 && item.keys[0] === "Alt" && item.keys[1] === "V"
  );
  assert.ok(altVItem);
  assert.ok(!altVItem.label.includes("انتهای متن"));
  assert.ok(altVItem.label.includes("همان موقعیت"));
});
