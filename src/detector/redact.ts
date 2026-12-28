const SECRET_KEY = /pass(word|code|phrase)?$|secret|token|cookie|authori[sz]ation|otp|\bpin$/i;
const HIDDEN = "[hidden]";

/** Hides the password wherever it turns up, and anything stored under a secret-sounding name. */
export function redactor(password?: string) {
  const hideText = (text: string) => (password ? text.replaceAll(password, HIDDEN).replaceAll(encodeURIComponent(password), HIDDEN) : text);
  const hide = (value: unknown): unknown => {
    if (typeof value === "string") return hideText(value);
    if (Array.isArray(value)) return value.map(hide);
    if (value && typeof value === "object") {
      if ("authenticatorData" in value) return "[signed by passkey]";
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, SECRET_KEY.test(key) ? HIDDEN : hide(item)]));
    }
    return value;
  };
  return { hide, hideText };
}
