// INT-22: every download and export gets a clear, specific file name (the same rule in CAMS):
//   <Client code> - <What it is> - <Project or site, when it's about one> - <YYYY-MM-DD>.<ext>
// "E-Tech" stands in for the client when there isn't one (internal lists, all clients); demo
// data adds "(Demo)" after the code; filtered exports say "(filtered)". Characters not allowed in
// file names are removed, spaces collapsed, and the whole name kept under ~150 characters.
// Pure (no database): the front end imports it for the files it builds itself.

export interface NameClient { code?: string | null; name?: string | null; demo?: boolean }
export interface FileNameParts {
  client?: NameClient | null;
  what: string;
  subject?: string | null;
  filtered?: boolean;
  // YYYY-MM-DD, a range ("2026-12-01 to 2026-12-19") or a month ("November 2026"). Left out:
  // today in Jamaica. null: no date.
  date?: string | null;
  ext: string;
}

const MAX = 150;

export function cleanNamePart(s: string | null | undefined): string {
  return String(s ?? "")
    // Control characters are not allowed in file names, so stripping them is intended.
    // oxlint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "");
}

export function jamaicaDay(d: Date = new Date()): string {
  return d.toLocaleDateString("en-CA", { timeZone: "America/Jamaica" });
}

export function clientNamePart(client?: NameClient | null): string {
  const who = cleanNamePart(client?.code) || cleanNamePart(client?.name);
  return who ? `${who}${client?.demo ? " (Demo)" : ""}` : "E-Tech";
}

export function buildFileName(p: FileNameParts): string {
  const ext = cleanNamePart(p.ext).replace(/^\.+/, "") || "bin";
  const who = clientNamePart(p.client);
  let what = cleanNamePart(p.what) || "Export";
  let subject = cleanNamePart(p.subject);
  if (p.filtered) { if (subject) subject += " (filtered)"; else what += " (filtered)"; }
  const date = p.date === null ? "" : cleanNamePart(p.date === undefined ? jamaicaDay() : p.date);
  const join = () => [who, what, subject, date].filter(Boolean).join(" - ");
  // Too long: shorten the project/site name first, then what it is.
  const room = MAX - ext.length - 1;
  let base = join();
  if (base.length > room && subject) { subject = subject.slice(0, Math.max(12, subject.length - (base.length - room))).trim(); base = join(); }
  if (base.length > room) { what = what.slice(0, Math.max(12, what.length - (base.length - room))).trim(); base = join(); }
  return `${base.slice(0, room).trim()}.${ext}`;
}
