import { useLayoutEffect, useRef } from "react";
import { type DocumentController, useDocumentState } from "./document.ts";
import { nameAndFolder } from "./tabFolders.ts";
import { WindowButtonsOverDialog } from "./WindowButtons.tsx";

/**
 * The question the user is being asked (DocumentController.ask), in a modal
 * dialog: the rest of the app is inert until it is answered. One button per
 * answer. The answer that changes nothing has the focus, so Enter can't
 * overwrite or delete anything by accident, and Escape gives it too. On
 * Windows the window's buttons still work while it is open
 * (`WindowButtonsOverDialog`).
 *
 * A question with no such answer (`safe` null), whose every answer is a
 * choice the user keeps, opens with the focus on the dialog itself, so no
 * button is chosen in advance and Enter answers nothing; Tab goes to its
 * buttons. Escape puts it away unanswered (`dismiss()`).
 *
 * A browser may close the dialog by itself, with no cancel event to stop
 * (the settings screen met one in Chromium, src/Settings.tsx). That puts
 * the question away as Escape does.
 *
 * A question about a file (`Question.file`) shows the file first, as the
 * dialog's heading: its name, then its folder under it, quieter, with the
 * whole path as the tooltip. The dialog is named by that heading,
 * read as the name in its folder, and the question. A question with a
 * title (`Question.title`) shows that first, in the same style; the
 * dialog is named by the title, and the question describes it.
 */
export function Prompt({ controller }: { controller: DocumentController }) {
  const { question } = useDocumentState(controller);
  const file = question?.file ? nameAndFolder(question.file) : null;
  const dialog = useRef<HTMLDialogElement>(null);
  const safe = useRef<HTMLButtonElement>(null);
  // The question the dialog was last shown for; null once this closed it.
  const shown = useRef<typeof question>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    shown.current = question;
    if (question && !element.open) element.showModal();
    if (!question && element.open) element.close();
    if (question?.safe === null) element.focus();
    else safe.current?.focus();
  }, [question]);
  const named = question?.title !== undefined && !file;
  return (
    <dialog
      ref={dialog}
      className="prompt"
      // For a question with no safe answer to take the focus itself.
      tabIndex={-1}
      aria-labelledby={
        named ? "prompt-title" : file ? "prompt-file prompt-message" : "prompt-message"
      }
      aria-describedby={named ? "prompt-message" : undefined}
      onCancel={(e) => {
        e.preventDefault();
        controller.dismiss();
      }}
      // The browser closed it by itself, with the question it was shown
      // for still asked. The event comes a task after the dialog closed:
      // not if it has been shown again since, nor if this closed it.
      onClose={(e) => {
        const asked = controller.getState().question;
        if (!e.currentTarget.open && asked && asked === shown.current) controller.dismiss();
      }}
    >
      {question && (
        <>
          {/* Its background is its own, inside the dialog (src/index.css). */}
          <div className="prompt-body">
            {file && (
              <h2
                id="prompt-file"
                className="prompt-file"
                title={question.file}
                aria-label={file.folder ? `${file.name}, in ${file.folder}` : file.name}
              >
                <span className="prompt-file-name">{file.name}</span>
                {file.folder && <span className="prompt-file-folder">{file.folder}</span>}
              </h2>
            )}
            {named && (
              <h2 id="prompt-title" className="prompt-title">
                {question.title}
              </h2>
            )}
            <p id="prompt-message" className="prompt-message">
              {question.message}
            </p>
            <div className="choices">
              {question.choices.map((choice) => (
                <button
                  key={choice}
                  type="button"
                  ref={choice === question.safe ? safe : undefined}
                  onClick={() => controller.answer(choice)}
                >
                  {choice}
                </button>
              ))}
            </div>
          </div>
          {/* Last: the dialog's own controls come first. */}
          <WindowButtonsOverDialog controller={controller} />
        </>
      )}
    </dialog>
  );
}
