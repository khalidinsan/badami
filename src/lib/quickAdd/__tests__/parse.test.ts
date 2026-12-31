import { describe, expect, it } from "vitest";
import { getNextInstance } from "@/lib/recurrence";
import { parseLine } from "../parse";
import type { Token } from "../types";

const DAILY = "RRULE:FREQ=DAILY";
const WEEKLY = "RRULE:FREQ=WEEKLY";
const WEEKDAYS = "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR";
const MONTHLY = "RRULE:FREQ=MONTHLY";

const PROJECTS = [
  { id: "office", name: "E-Office" },
  { id: "aceh", name: "E-Office Aceh Besar" },
  { id: "kopi", name: "Kopi Shop" },
];

// A Wednesday, ten in the morning
const NOW = "2026-06-03T10:00:00";

const parse = (text: string, now = NOW, ignored?: string[]) =>
  parseLine(text, { projects: PROJECTS, now: new Date(now), ignored });
const dateOf = (text: string, now?: string) =>
  parse(text, now).tokens.find((t) => t.kind === "date") as Extract<Token, { kind: "date" }> | undefined;
/** "2026-06-04 09:00", with the rule after it */
const when = (text: string, now?: string) => {
  const token = dateOf(text, now);
  return token ? [token.date, token.time, token.repeat].filter(Boolean).join(" ") : null;
};

describe("days", () => {
  it.each([
    ["today", "2026-06-03"],
    ["hari ini", "2026-06-03"],
    ["tomorrow", "2026-06-04"],
    ["BESOK", "2026-06-04"],
    ["lusa", "2026-06-05"],
    ["besok lusa", "2026-06-05"],
    ["the day after tomorrow", "2026-06-05"],
    ["tonight", "2026-06-03 19:00"],
    ["nanti malam", "2026-06-03 19:00"],
    ["malam ini", "2026-06-03 19:00"],
    ["this afternoon", "2026-06-03 15:00"],
    ["friday", "2026-06-05"],
    ["Fri", "2026-06-05"],
    ["on monday", "2026-06-08"],
    ["mon", "2026-06-08"],
    ["tues", "2026-06-09"],
    ["wednesday", "2026-06-10"],
    ["this wednesday", "2026-06-03"],
    ["rabu ini", "2026-06-03"],
    ["next friday", "2026-06-12"],
    ["jumat depan", "2026-06-12"],
    ["next monday", "2026-06-08"],
    ["senin", "2026-06-08"],
    ["selasa", "2026-06-09"],
    ["rabu", "2026-06-10"],
    ["kamis", "2026-06-04"],
    ["jumat", "2026-06-05"],
    ["jum'at", "2026-06-05"],
    ["sabtu", "2026-06-06"],
    ["minggu", "2026-06-07"],
    ["hari minggu", "2026-06-07"],
    ["pada hari senin", "2026-06-08"],
    ["senin besok", "2026-06-08"],
    ["on sat", "2026-06-06"],
    ["next sun", "2026-06-14"],
    ["sat morning", "2026-06-06 09:00"],
    ["jan 5", "2027-01-05"],
    ["5 jan", "2027-01-05"],
    ["5th of january", "2027-01-05"],
    ["Jan 5th, 2028", "2028-01-05"],
    ["5 january 2027", "2027-01-05"],
    ["5 januari", "2027-01-05"],
    ["17 agustus", "2026-08-17"],
    ["3 juni", "2026-06-03"],
    ["2 juni", "2027-06-02"],
    ["5 may", "2027-05-05"],
    ["Selasa, 5 Januari 2027", "2027-01-05"],
    ["tgl 10", "2026-06-10"],
    ["tanggal 10", "2026-06-10"],
    ["tanggal 2", "2026-07-02"],
    ["tgl 10 agustus", "2026-08-10"],
    ["tanggal 5 bulan depan", "2026-07-05"],
    ["bulan depan tanggal 5", "2026-07-05"],
    ["next week", "2026-06-10"],
    ["minggu depan", "2026-06-10"],
    ["senin minggu depan", "2026-06-08"],
    ["next week friday", "2026-06-12"],
    ["next month", "2026-07-03"],
    ["bulan depan", "2026-07-03"],
    ["weekend", "2026-06-06"],
    ["this weekend", "2026-06-06"],
    ["akhir pekan", "2026-06-06"],
    ["akhir pekan depan", "2026-06-13"],
  ])("%s", (words, expected) => {
    expect(when(words)).toBe(expected);
    const { title, tokens } = parse(`kirim laporan ${words}`);
    expect(title).toBe("kirim laporan");
    expect(tokens.map((t) => t.text)).toEqual([words]);
  });
});

describe("from now", () => {
  it.each([
    ["in 2 hours", "2026-06-03 12:00"],
    ["in 30 min", "2026-06-03 10:30"],
    ["in an hour", "2026-06-03 11:00"],
    ["in 15 hours", "2026-06-04 01:00"],
    ["in 3 days", "2026-06-06"],
    ["in 2 weeks", "2026-06-17"],
    ["in 3 months", "2026-09-03"],
    ["2 jam lagi", "2026-06-03 12:00"],
    ["30 menit lagi", "2026-06-03 10:30"],
    ["setengah jam lagi", "2026-06-03 10:30"],
    ["sejam lagi", "2026-06-03 11:00"],
    ["3 hari lagi", "2026-06-06"],
    ["2 minggu lagi", "2026-06-17"],
    ["seminggu lagi", "2026-06-10"],
    ["in 3 days at 9", "2026-06-06 09:00"],
    ["3 hari lagi jam 9 malam", "2026-06-06 21:00"],
  ])("%s", (words, expected) => {
    expect(when(words)).toBe(expected);
    expect(parse(`cek ${words} server`).title).toBe("cek server");
  });
});

describe("times", () => {
  it.each([
    // Passed at ten in the morning, so it is tomorrow
    ["at 9", "2026-06-04 09:00"],
    ["9am", "2026-06-04 09:00"],
    ["at 10", "2026-06-04 10:00"],
    ["at 11", "2026-06-03 11:00"],
    ["9:30 pm", "2026-06-03 21:30"],
    ["9 p.m.", "2026-06-03 21:00"],
    ["12am", "2026-06-04 00:00"],
    ["12pm", "2026-06-03 12:00"],
    ["14:30", "2026-06-03 14:30"],
    ["14.30", "2026-06-03 14:30"],
    ["noon", "2026-06-03 12:00"],
    ["at midnight", "2026-06-04 00:00"],
    ["at 3", "2026-06-03 15:00"],
    ["at 6", "2026-06-03 18:00"],
    ["at 7", "2026-06-04 07:00"],
    ["at 3:15", "2026-06-03 15:15"],
    ["at 03:15", "2026-06-04 03:15"],
    ["at 3am", "2026-06-04 03:00"],
    ["at 9 in the evening", "2026-06-03 21:00"],
    ["at 9 tonight", "2026-06-03 21:00"],
    ["tonight at 8", "2026-06-03 20:00"],
    ["jam 9", "2026-06-04 09:00"],
    ["jam 2", "2026-06-03 14:00"],
    ["jam 2 pagi", "2026-06-04 02:00"],
    ["jam 9 pagi", "2026-06-04 09:00"],
    ["jam 11 siang", "2026-06-03 11:00"],
    ["jam 12 siang", "2026-06-03 12:00"],
    ["jam 1 siang", "2026-06-03 13:00"],
    ["jam 4 sore", "2026-06-03 16:00"],
    ["jam 9 malam", "2026-06-03 21:00"],
    ["jam 12 malam", "2026-06-04 00:00"],
    ["jam 08.00 malam", "2026-06-03 20:00"],
    ["jam 9 malam ini", "2026-06-03 21:00"],
    ["nanti jam 3", "2026-06-03 15:00"],
    ["9pm, monday", "2026-06-08 21:00"],
    ["nanti malam jam 8", "2026-06-03 20:00"],
    ["nanti malam jam 1", "2026-06-04 01:00"],
    ["jam setengah 9", "2026-06-04 08:30"],
    ["jam setengah 3", "2026-06-03 14:30"],
    ["jam setengah 8 malam", "2026-06-03 19:30"],
    ["pukul 14.30", "2026-06-03 14:30"],
    ["pkl. 14.30", "2026-06-03 14:30"],
    ["jam 9 WIB", "2026-06-04 09:00"],
    ["pukul 14.30 wita besok", "2026-06-04 14:30"],
    ["jam 9 malam WIT", "2026-06-03 21:00"],
    ["besok 09.00 WIB", "2026-06-04 09:00"],
    ["14:30 WIB", "2026-06-03 14:30"],
    ["9 pagi", "2026-06-04 09:00"],
    ["7 malam", "2026-06-03 19:00"],
    ["besok pagi", "2026-06-04 09:00"],
    ["besok sore jam 4", "2026-06-04 16:00"],
    ["besok jam 9", "2026-06-04 09:00"],
    ["jam 9 besok", "2026-06-04 09:00"],
    ["besok, jam 9", "2026-06-04 09:00"],
    ["besok jam 12 malam", "2026-06-05 00:00"],
    ["tomorrow at 9", "2026-06-04 09:00"],
    ["today at 9", "2026-06-03 09:00"],
    ["by friday 5pm", "2026-06-05 17:00"],
    ["sat 9am", "2026-06-06 09:00"],
    ["5 januari jam 14.30", "2027-01-05 14:30"],
    ["tgl 10 jam 9", "2026-06-10 09:00"],
    ["senin at 9pm", "2026-06-08 21:00"],
  ])("%s", (words, expected) => {
    expect(when(words)).toBe(expected);
    const { title, tokens } = parse(`rapat tim ${words}`);
    expect(title).toBe("rapat tim");
    expect(tokens.map((t) => t.text)).toEqual([words]);
  });
});

describe("repeats", () => {
  it.each([
    ["every day", `2026-06-03 ${DAILY}`],
    ["daily", `2026-06-03 ${DAILY}`],
    ["tiap hari", `2026-06-03 ${DAILY}`],
    ["setiap hari jam 9", `2026-06-04 09:00 ${DAILY}`],
    ["every day at 11", `2026-06-03 11:00 ${DAILY}`],
    ["tiap jam 9 malam", `2026-06-03 21:00 ${DAILY}`],
    ["tiap pagi", `2026-06-04 09:00 ${DAILY}`],
    ["every weekday", `2026-06-03 ${WEEKDAYS}`],
    ["tiap hari kerja", `2026-06-03 ${WEEKDAYS}`],
    ["every monday", `2026-06-08 ${WEEKLY}`],
    ["tiap senin", `2026-06-08 ${WEEKLY}`],
    ["setiap hari senin jam 9", `2026-06-08 09:00 ${WEEKLY}`],
    ["every wednesday", `2026-06-03 ${WEEKLY}`],
    ["every wednesday at 9", `2026-06-10 09:00 ${WEEKLY}`],
    ["every mon and thu", `2026-06-04 ${WEEKLY};BYDAY=MO,TH`],
    ["tiap senin, rabu, dan jumat", `2026-06-03 ${WEEKLY};BYDAY=MO,WE,FR`],
    ["every weekend", `2026-06-06 ${WEEKLY};BYDAY=SA,SU`],
    ["every week", `2026-06-03 ${WEEKLY}`],
    ["tiap minggu", `2026-06-03 ${WEEKLY}`],
    ["tiap minggu jam 9", `2026-06-10 09:00 ${WEEKLY}`],
    ["tiap hari minggu", `2026-06-07 ${WEEKLY}`],
    ["tiap minggu pagi", `2026-06-07 09:00 ${WEEKLY}`],
    ["every month", `2026-06-03 ${MONTHLY}`],
    ["tiap bulan", `2026-06-03 ${MONTHLY}`],
    ["tiap tanggal 5", `2026-06-05 ${MONTHLY}`],
    ["tiap bulan tanggal 1", `2026-07-01 ${MONTHLY}`],
    ["tiap hari mulai besok", `2026-06-04 ${DAILY}`],
  ])("%s", (words, expected) => {
    expect(when(words)).toBe(expected);
    const { title, tokens } = parse(`siram tanaman ${words}`);
    expect(title).toBe("siram tanaman");
    expect(tokens.map((t) => t.text)).toEqual([words]);
  });

  it("goes on with the rule that Tasks keeps for the last day of a month", () => {
    const token = dateOf("tiap bulan jam 9", "2027-01-31T10:00:00")!;
    expect(token.date).toBe("2027-02-28");
    expect(token.repeat).toBe(getNextInstance(MONTHLY, "2027-01-31", "2027-01-31")!.rule);
  });
});

describe("ends of days, months, and years", () => {
  it.each([
    ["tomorrow", "2026-12-31T10:00:00", "2027-01-01"],
    ["31 dec", "2026-12-31T10:00:00", "2026-12-31"],
    ["1 jan", "2026-12-31T23:59:00", "2027-01-01"],
    ["next month", "2027-01-31T10:00:00", "2027-02-28"],
    ["in 3 months", "2026-11-30T10:00:00", "2027-02-28"],
    ["tgl 31", "2026-06-03T10:00:00", "2026-07-31"],
    ["tgl 30", "2027-01-31T10:00:00", "2027-03-30"],
    ["tanggal 31 bulan depan", "2027-01-05T10:00:00", "2027-02-28"],
    ["29 feb", "2026-06-03T10:00:00", "2028-02-29"],
    ["29 feb", "2028-02-29T10:00:00", "2028-02-29"],
    ["feb 29", "2096-03-01T10:00:00", "2104-02-29"],
    ["tomorrow", "2028-02-28T10:00:00", "2028-02-29"],
    ["30 feb", NOW, null],
    ["31 april", NOW, null],
    ["29 feb 2027", NOW, null],
    ["jam 23.55", "2026-06-03T23:59:00", "2026-06-04 23:55"],
    ["at 23:59", "2026-06-03T23:59:00", "2026-06-04 23:59"],
    ["in 2 min", "2026-12-31T23:59:30", "2027-01-01 00:01"],
    ["jam 12 malam", "2026-12-31T23:59:00", "2027-01-01 00:00"],
    // The day is right, but seven in the evening has been
    ["tonight", "2026-06-03T23:59:00", "2026-06-03"],
    ["tiap hari jam 9", "2026-12-31T23:59:00", `2027-01-01 09:00 ${DAILY}`],
    ["sunday", "2026-06-07T10:00:00", "2026-06-14"],
    ["next monday", "2026-06-07T10:00:00", "2026-06-08"],
    ["weekend", "2026-06-06T10:00:00", "2026-06-06"],
    ["weekend", "2026-06-07T10:00:00", "2026-06-13"],
    ["every weekday", "2026-06-06T10:00:00", `2026-06-08 ${WEEKDAYS}`],
  ])("%s at %s", (words, now, expected) => {
    expect(when(words, now)).toBe(expected);
  });
});

describe("priority", () => {
  it.each([
    ["!urgent", "urgent"],
    ["!mendesak", "urgent"],
    ["!1", "urgent"],
    ["!high", "high"],
    ["!Tinggi", "high"],
    ["!2", "high"],
    ["!medium", "medium"],
    ["!sedang", "medium"],
    ["!3", "medium"],
    ["!low", "low"],
    ["!rendah", "low"],
    ["!4", "low"],
  ])("%s", (word, priority) => {
    expect(parse(`cek ${word} server`)).toMatchObject({
      title: "cek server",
      tokens: [{ kind: "priority", text: word, priority }],
    });
  });

  it.each(["!important", "wow!high", "!high-end", "!5", "!10", "!1.5", "high", "a !== b", "awas!"])(
    "leaves %s",
    (word) => {
      expect(parse(`cek ${word}`)).toEqual({ title: `cek ${word}`, tokens: [] });
    },
  );
});

describe("project", () => {
  it.each([
    ["@eoffice", "office"],
    ["@E-Office", "office"],
    ["@e office", "office"],
    ["@e-office aceh besar", "aceh"],
    ["@EOfficeAcehBesar", "aceh"],
    ["@kopi shop", "kopi"],
    ["@kopi-shop", "kopi"],
  ])("%s", (name, projectId) => {
    expect(parse(`cek ${name} server`)).toMatchObject({
      title: "cek server",
      tokens: [{ kind: "project", text: name, query: name.slice(1), projectId }],
    });
  });

  it("takes only the name, not the words after it", () => {
    expect(parse("@eoffice aceh dulu")).toMatchObject({
      title: "aceh dulu",
      tokens: [{ text: "@eoffice", projectId: "office" }],
    });
  });

  it("keeps an unknown name in the title", () => {
    expect(parse("tanya @budi, soal lisensi")).toMatchObject({
      title: "tanya @budi, soal lisensi",
      tokens: [{ kind: "project", text: "@budi", query: "budi", projectId: null }],
    });
    expect(parse("cek @eofficex").tokens).toMatchObject([{ query: "eofficex", projectId: null }]);
    expect(parse("tanya @budi di @kopi shop").tokens).toMatchObject([{ projectId: "kopi" }]);
  });

  it.each(["email budi@eoffice.id", "makan @ kantor", "a@b"])("is not in %s", (text) => {
    expect(parse(text)).toEqual({ title: text, tokens: [] });
  });
});

describe("ordinary words", () => {
  it.each([
    "rapat mingguan",
    "laporan minggu ini",
    "laporan minggu lalu",
    "cuti 2 minggu",
    "minggu ke-3 magang",
    "beberapa minggu libur",
    "we may go",
    "you may 2 things",
    "option 5 may work",
    "the cat sat on the mat",
    "we sat down",
    "buy sun cream",
    "mar the surface",
    "march to the office",
    "update to 2.0.1",
    "update ubuntu 22.04",
    "versi 14.30",
    "ping 192.168.1.10",
    "ping 10.10.10.10",
    "bayar Rp 14.30",
    "bayar $14.30",
    "bayar Rp10.000",
    "bayar 10.000",
    "beli 10,000 baut",
    "beli jam tangan",
    "ubah zona WIB ke WITA",
    "a man of wit",
    "09.00 WIB - 11.00 WIB",
    "jam kerja baru",
    "rapat di lantai 9",
    "besokan",
    "keesokan hari",
    "besok-besok",
    "lembur 2 jam",
    "lama 2 jam 10 menit",
    "hotel 3 malam",
    "look at 3 designs",
    "at 9 percent",
    "at 25",
    "selamat pagi",
    "makan malam",
    "makan siang nanti",
    "malam minggu",
    "today's news",
    "tomorrowland tickets",
    "dailymotion clip",
    "the monday report",
    "laporan senin lalu",
    "last friday",
    "dari senin",
    "cuti senin sampai rabu",
    "senin - jumat",
    "besok sampai jumat",
    "gym mon, wed, fri",
    "senin dan kamis",
    "besok atau lusa",
    "the first monday of june",
    'nonton "besok"',
    "5-7 januari",
    "5 januari - 7 januari",
    "rapat jam 9-11",
    "jam 9 sampai 11",
    "09:00 - 10:00",
    "9 - 11am",
    "buka sampai jam 9",
    "laporan 5 jan 2020",
    "every other monday",
    "every 2 weeks",
    "tiap 5 januari",
    "weekly report",
    "monthly report",
    "everyday carry",
    "akhir bulan depan",
    "log 2027-01-05 14:30",
    "skala 1:10",
    "12:30:45",
    "buka https://x.id/besok,14:30",
    "file.sun",
    "senin/selasa",
  ])("%s", (text) => {
    expect(parse(text)).toEqual({ title: text, tokens: [] });
  });
});

describe("the whole line", () => {
  it("reads all parts, in the order of the text", () => {
    const line = "cek server OKU besok jam 9 @E-Office !tinggi";
    const { tokens, title } = parse(line);
    expect(title).toBe("cek server OKU");
    expect(tokens).toEqual([
      { kind: "date", start: 15, end: 26, text: "besok jam 9", date: "2026-06-04", time: "09:00", repeat: null },
      { kind: "project", start: 27, end: 36, text: "@E-Office", query: "E-Office", projectId: "office" },
      { kind: "priority", start: 37, end: 44, text: "!tinggi", priority: "high" },
    ]);
  });

  it("puts a day and a time that stand apart into one date", () => {
    for (const line of ["besok rapat tim jam 14.30", "jam 14.30 rapat tim besok"]) {
      expect(parse(line)).toMatchObject({
        title: "rapat tim",
        tokens: [{ text: "besok", date: "2026-06-04", time: "14:30" }],
      });
    }
    expect(parse("jam 9 rapat tim tiap senin")).toMatchObject({
      title: "rapat tim",
      tokens: [{ text: "tiap senin", date: "2026-06-08", time: "09:00", repeat: WEEKLY }],
    });
  });

  it("reads one of each kind and leaves the others", () => {
    const { tokens, title } = parse("besok bahas lusa !high !low");
    expect(tokens.map((t) => t.text)).toEqual(["besok", "!high"]);
    expect(title).toBe("bahas lusa !low");
  });

  it.each([
    ["Besok, kirim laporan", "kirim laporan"],
    ["kirim laporan, besok", "kirim laporan"],
    ["kirim besok, lalu telepon", "kirim, lalu telepon"],
    ["kirim laporan (besok)", "kirim laporan"],
    ["kirim laporan besok.", "kirim laporan."],
    ["besok fix .env", "fix .env"],
    ["besok .env", ".env"],
    ["kirim   laporan  besok   pagi  ke dinas", "kirim laporan ke dinas"],
  ])("tidies the title of %s", (line, title) => {
    expect(parse(line).title).toBe(title);
  });

  it.each([
    ["besok jam 9", "besok jam 9"],
    ["besok jam 9 @eoffice !high", "besok jam 9"],
    ["@eoffice !high", "@eoffice !high"],
    ["besok!", "besok!"],
    ["  ", ""],
  ])("never empties the title of %s", (line, title) => {
    expect(parse(line).title).toBe(title);
  });

  it("leaves ignored words, also inside a longer match", () => {
    expect(parse("cek besok jam 9", NOW, ["Besok jam 9"])).toEqual({ title: "cek besok jam 9", tokens: [] });
    expect(parse("cek besok jam 9", NOW, ["besok"])).toMatchObject({
      title: "cek besok",
      tokens: [{ text: "jam 9" }],
    });
    expect(parse("cek !high @eoffice", NOW, ["!high", "@eoffice"]).tokens).toEqual([]);
    // Refused while it was typed, whole now
    expect(parse("cek @eoffice", NOW, ["@e"]).tokens).toMatchObject([{ projectId: "office" }]);
  });

  it("keeps up with typing", () => {
    const projects = Array.from({ length: 200 }, (_, i) => ({ id: `${i}`, name: `Proyek Dinas ${i}` }));
    const line = "kirim laporan bulanan ke dinas besok jam 9 pagi @proyek dinas 150 !tinggi";
    const started = performance.now();
    for (let i = 0; i < 1000; i++) parseLine(line, { projects });
    expect((performance.now() - started) / 1000).toBeLessThan(1);
  });
});
