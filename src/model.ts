export type Language = "ru" | "en";
export interface Prefs {
  language: Language;
  theme: "system" | "light" | "dark";
  notifications: boolean;
  sync_region: boolean;
  autostart: boolean;
  shortcut: string;
}
export interface Data {
  prefs: Prefs;
  favorites: string[];
  recent: string[];
  warning: string;
}
export interface Clock {
  zone: string;
  time: string;
  date: string;
  offset: number;
}
export interface City extends Clock {
  id: string;
  country: string;
  country_ru: string;
  en: string;
  ru: string;
}
export interface Snapshot {
  system_name: string;
  total: number;
  last: Pick<City, "en" | "ru" | "id"> | null;
  current: Clock;
  cities: City[];
}
export const offset = (n: number) =>
  "UTC" +
  (n < 0 ? "−" : "+") +
  String(Math.floor(Math.abs(n) / 60)).padStart(2, "0") +
  ":" +
  String(Math.abs(n) % 60).padStart(2, "0");
export const date = (iso: string, lang: Language) =>
  new Date(iso + "T12:00:00Z").toLocaleDateString(lang, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
export function message(code: string, ru: boolean) {
  const messages: Record<string, string[]> = {
    read: ["Не удалось прочитать время Windows", "Cannot read Windows time"],
    write: [
      "Windows отклонила смену пояса. Проверьте права.",
      "Windows denied the change. Check permissions.",
    ],
    mismatch: [
      "Windows сохранила другой пояс",
      "Windows reports a different zone",
    ],
    shortcut: [
      "Сочетание занято или некорректно",
      "Shortcut unavailable or invalid",
    ],
    save: ["Не удалось сохранить настройки", "Cannot save settings"],
    region_write: [
      "Пояс установлен. Windows отклонила смену региона. Выберите город ещё раз.",
      "Time zone set. Windows declined the region change. Select the city again.",
    ],
    region_read: [
      "Пояс установлен. Не удалось проверить регион Windows. Выберите город ещё раз.",
      "Time zone set. Could not verify the Windows region. Select the city again.",
    ],
    region_mismatch: [
      "Пояс установлен. В Windows остался другой регион. Выберите город ещё раз.",
      "Time zone set. Windows reports a different region. Select the city again.",
    ],
    region_unsupported: [
      "Пояс установлен. Windows не поддерживает регион этого города.",
      "Time zone set. Windows does not support this city’s region.",
    ],
    unknown: ["Пояс недоступен", "Time zone unavailable"],
    autostart: [
      "Не удалось изменить автозапуск",
      "Cannot change startup settings",
    ],
  };
  return code ? (messages[code] ?? messages.read!)[ru ? 0 : 1]! : "";
}
