type Child = Node | string | null | false;
type Props = Record<string, string | number | boolean | EventListener | undefined>;

/** Builds an element. Text always goes in as text, never as HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (typeof value === "function") element.addEventListener(key, value);
    else element.setAttribute(key, value === true ? "" : String(value));
  }
  element.append(...children.filter((child) => child !== null && child !== false));
  return element;
}

export interface Field {
  root: HTMLElement;
  setError(message: string): void;
}

/** A label, its control, and one line underneath that holds either a hint or an error. */
export function field(label: string, control: HTMLInputElement | HTMLSelectElement, hint = "", prefix = ""): Field {
  const helpId = `${control.id}-help`;
  const help = h("p", { class: "field-help", id: helpId }, hint);
  control.setAttribute("aria-describedby", helpId);
  const setError = (message: string) => {
    help.textContent = message || hint;
    help.classList.toggle("is-error", message !== "");
    if (message) control.setAttribute("aria-invalid", "true");
    else control.removeAttribute("aria-invalid");
  };
  control.addEventListener("input", () => setError(""));
  const box = prefix ? h("div", { class: "with-prefix" }, h("span", { "aria-hidden": "true" }, prefix), control) : control;
  return { root: h("div", { class: "field" }, h("label", { for: control.id }, label), box, help), setError };
}

/** Disables a button while work is running, so a double click cannot send twice. */
export async function whileBusy(button: HTMLButtonElement, busyLabel: string, work: () => Promise<void>): Promise<void> {
  const label = button.textContent;
  button.disabled = true;
  button.textContent = busyLabel;
  try {
    await work();
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}
