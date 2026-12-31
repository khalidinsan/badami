import dayjs, { type Dayjs } from "dayjs";
import { getNextInstance } from "@/lib/recurrence";
import type { ParseContext, ParsedLine, Token } from "./types";

type Part = "morning" | "noon" | "afternoon" | "night";

interface Clock {
  hour: number;
  minute: number;
  /** What was said with the hour: am, pm, or a part of the day */
  half: "am" | "pm" | Part | null;
  /** Written as 24 hours, such as 03:30 */
  exact: boolean;
}

type Day =
  | { type: "add"; days: number }
  | { type: "date"; date: Dayjs }
  | { type: "weekday"; weekday: number; which: "coming" | "this" | "next" }
  | { type: "weekend" }
  | { type: "monthday"; day: number; months: number };

type Repeat = { every: "day" | "week" | "month" } | { every: "weekdays"; days: number[] };

/** What some words say about the date. The pieces of a line are put together at the end. */
interface Meant {
  day?: Day;
  clock?: Clock;
  part?: Part;
  repeat?: Repeat;
  /** "next week" and "next month" also move a weekday or a day of the month */
  next?: "week" | "month";
  /** An ordinary word too: only counts beside a time */
  weak?: boolean;
}
type Piece = Meant & { start: number; end: number };

/** Where a match stands, to look at the words around it */
interface Place {
  now: Dayjs;
  before: string;
  after: string;
  /** Directly after another piece */
  follows: boolean;
  /** After "on", "by", and the like */
  led: boolean;
}

const MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, mei: 4, jun: 5, jul: 6, aug: 7, agu: 7, ags: 7, agt: 7,
  sep: 8, oct: 9, okt: 9, nov: 10, nop: 10, dec: 11, des: 11,
};
const WEEKDAYS: Record<string, number> = {
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6,
  min: 0, aha: 0, sen: 1, sel: 2, rab: 3, kam: 4, jum: 5, sab: 6,
};
const PARTS: Record<string, Part> = {
  morning: "morning", pagi: "morning", "pagi-pagi": "morning", subuh: "morning", dini: "morning",
  siang: "noon", afternoon: "afternoon", sore: "afternoon", petang: "afternoon",
  evening: "night", night: "night", malam: "night",
};
/** The hour of "besok pagi", when no hour is said */
const PART_HOUR: Record<string, number> = { morning: 9, noon: 13, afternoon: 15, night: 19 };
const PRIORITIES = {
  urgent: "urgent", mendesak: "urgent", 1: "urgent",
  high: "high", tinggi: "high", 2: "high",
  medium: "medium", sedang: "medium", 3: "medium",
  low: "low", rendah: "low", 4: "low",
} as const;

const RULE = { day: "RRULE:FREQ=DAILY", week: "RRULE:FREQ=WEEKLY", month: "RRULE:FREQ=MONTHLY" };
const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

// The end of a word that is not a part of something longer, such as "mingguan", "9-11", or "2.0.1"
const END = String.raw`(?![\p{L}\p{N}_@/\\'’%=+~–—-]|[.,:]\d|\.\p{L})`;
const MONTH =
  "(?:january|januari|jan|february|februari|feb|march|maret|mar|april|apr|may|mei|june|juni|jun|july|juli|jul|august|agustus|aug|agu|ags|agt|september|sept|sep|october|oktober|oct|okt|november|nopember|nov|december|desember|dec|des)";
const WEEKDAY =
  "(?:sunday|sun|monday|mon|tuesday|tues|tue|wednesday|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat|senin|selasa|rabu|kamis|jum['’]?at|sabtu|minggu|ahad)";
const PART = "(?:morning|afternoon|evening|night|pagi-pagi|pagi|siang|sore|petang|malam)";
const YEAR = String.raw`(?:,?\s+(?<year>(?:19|20)\d{2}))?`;
const NTH = "(?:st|nd|rd|th)?";
const UNIT =
  "(?<unit>hours?|hrs?|h|jam|minutes?|mins?|menit|mnt|days?|hari|weeks?|minggu|months?|bulan)";
const EVERY = String.raw`(?:every|each|tiap-tiap|tiap|setiap)\s+`;
const MARK = String.raw`(?:jam|jm|pukul|pkl\.?)\s*`;
const HOUR = String.raw`(?<hour>\d{1,2})(?:[:.](?<minute>[0-5]\d))?`;
const HALF = String.raw`(?:\s*(?<ampm>[ap])(?:m|\.m\.?)|\s+in\s+the\s+(?<of>morning|afternoon|evening)|\s+(?<part>${PART}|subuh|dini\s+hari)(?:\s+(?<now>ini|nanti))?)`;
/** Said for the reader. The time stays as it is written. */
const ZONE = String.raw`(?:\s*(?:wib|wita|wit))`;

const regex = (source: string, flags = "iu") => new RegExp(source, flags);
/** Tried at one place only */
const here = (source: string) => regex(`(?:${source})${END}`, "iuy");
/** The words just before a place */
const wordsBefore = (words: string) => regex(String.raw`(?:^|[^\p{L}\p{N}])(?:${words})\s+$`);
/** The words just after a place */
const wordsAfter = (words: string) => regex(String.raw`^\s+(?:${words})${END}`);

const FROM_OR_TO = String.raw`dari|from|sejak|since|until|till?|sampai|hingga|s\/d|to`;
const NOT_A_DAY = wordsBefore(
  `${FROM_OR_TO}|ke|last|past|the|first|second|third|fourth|every|each|tiap|setiap|other|per|awal|akhir|pertengahan|early|late|mid`,
);
const NOT_A_TIME = wordsBefore(`${FROM_OR_TO}|every|each|than`);
const IS_PAST = wordsAfter("lalu|kemarin|kemaren|yang\\s+lalu|yg\\s+lalu|ago");
const IS_LABEL = wordsBefore(
  String.raw`(?:rp|idr|usd|sgd|eur|rm|v|ver|versi|version|ubuntu|android|ios|macos|php|python|node|java|harga|price|nilai|skor|score|skala|scale|rasio|ratio|lantai|lt|floor|level|kamar|ruang|ruangan|room|nomor|nomer|no|bab|chapter|pasal|ayat|port|ip|kode|code)\.?`,
);
/** "9 - 11 am": the second half of a range that began with a bare number */
const IS_RANGE_END = /(?:^|\s)\d{1,2}\s*[-–—]\s*$/;
/** 2027-01-05 14:30 */
const IS_AFTER_NUMBERS = /\d[-/.]\d+\s+$/;
const IS_AMOUNT = regex(
  String.raw`^\s*(?:%|(?:persen|percent|k|rb|ribu|jt|juta|usd|idr|rupiah|dollars?|euros?|kg|gr|km|cm|mm|m|gb|mb|x|kali|times|people|orang|items?|files?|menit|minutes?|mins?|hours?|days?|weeks?|months?|years?|tahun|hari(?!\s+(?:ini|besok|${WEEKDAY})))${END})`,
);
const ANY_DAY = `(?:${WEEKDAY}|besok|lusa|tomorrow)`;
const RANGE = String.raw`\s*(?:[-–—]|(?:to|until|till?|through|s\/d|sampai|hingga)\s)\s*`;
const TO_NUMBER = regex(String.raw`^${RANGE}(?:${MARK}|at\s+|(?:tgl|tanggal)\.?\s*)?\d`);
const TO_DAY = regex(String.raw`^${RANGE}(?:hari\s+)?${ANY_DAY}${END}`);
/** "mon, wed, fri" and "besok atau lusa": no telling which one is meant */
const OR = String.raw`\s*(?:[,&]|(?:and|or|dan|atau)\s)\s*`;
const OR_DAY = regex(String.raw`^${OR}(?:hari\s+)?${ANY_DAY}${END}`);
const BETWEEN = regex(`^(?:${RANGE}|${OR})$`);

const key = (word: string) => word.slice(0, 3).toLowerCase();
const weekdayOf = (word: string) => WEEKDAYS[key(word)];
const partOf = (word: string) => PARTS[word.toLowerCase().split(/\s/)[0]];

function readDate(m: RegExpExecArray, { now, before, after, led }: Place): Meant | null {
  const { day, month, year } = m.groups!;
  if (NOT_A_DAY.test(before) || IS_PAST.test(after) || TO_NUMBER.test(after)) return null;
  const isMay = month.toLowerCase() === "may";
  if (/^\d/.test(m[0])) {
    if (!led && (IS_LABEL.test(before) || IS_RANGE_END.test(before))) return null;
    if (isMay && !year && MAY_DO.test(after)) return null;
  } else if (IS_AMOUNT.test(after) || (isMay && WHO_MAY.test(before))) return null;

  const today = now.startOf("day");
  const inYear = (y: number) => {
    const date = dayjs(new Date(y, MONTHS[key(month)], Number(day)));
    return date.date() === Number(day) && !date.isBefore(today) ? date : null;
  };
  if (year) {
    const date = inYear(Number(year));
    return date && { day: { type: "date", date } };
  }
  // February 29 can be eight years away
  for (let y = now.year(); y <= now.year() + 8; y++) {
    const date = inYear(y);
    if (date) return { day: { type: "date", date } };
  }
  return null;
}
const WHO_MAY = wordsBefore("i|you|we|they|it|he|she|this|that|which|who");
const MAY_DO = wordsAfter(
  "be|not|have|need|fail|work|break|cause|take|also|still|get|go|want|help|contain|change|lead|require|come|make|use",
);

function readWeekday(m: RegExpExecArray, { before, after, follows, led }: Place): Meant | null {
  const lead = m.groups!.lead?.toLowerCase();
  const tail = m.groups!.tail?.toLowerCase();
  const name = m.groups!.name.toLowerCase();
  if (NOT_A_DAY.test(before) || IS_PAST.test(after)) return null;
  if (!lead && !follows && NIGHT_BEFORE.test(before) && !DINNER_BEFORE.test(before)) return null;
  // Also the word for a week
  if (name === "minggu" && !lead) {
    if (tail === "ini" || WHICH_WEEK.test(after)) return null;
    if (!follows && HOW_MANY.test(before)) return null;
  }
  const which =
    lead === "next" || tail === "depan" ? "next" : lead === "this" || tail === "ini" ? "this" : "coming";
  return {
    day: { type: "weekday", weekday: weekdayOf(name), which },
    weak: (name === "sat" || name === "sun") && !lead && !led,
  };
}
/** "malam minggu" is Saturday night, but "makan malam minggu" is dinner on Sunday */
const NIGHT_BEFORE = /(?:^|\s)malam\s+$/i;
const DINNER_BEFORE = /(?:^|\s)makan\s+malam\s+$/i;
const HOW_MANY = regex(
  String.raw`(?:\d|(?:^|\s)(?:satu|dua|tiga|empat|lima|enam|beberapa|berapa|dalam|selama|tengah))\s+$`,
);
const WHICH_WEEK = regex(
  String.raw`^\s+(?:ke-?\s*\d|(?:pertama|kedua|ketiga|keempat|terakhir|sekali|lagi|sebelumnya)${END})`,
);

function readClock(m: RegExpExecArray, { before, after, led }: Place): Meant | null {
  const { mark, half: isHalfTo, hour: digits, minute, ampm, of, part, now } = m.groups!;
  let hour = Number(digits);
  if (hour > 23 || NOT_A_TIME.test(before) || TO_NUMBER.test(after) || IS_AMOUNT.test(after)) return null;
  if (!mark) {
    if (!led && (IS_LABEL.test(before) || IS_RANGE_END.test(before))) return null;
    if (IS_AFTER_NUMBERS.test(before)) return null;
    // "3 malam" are nights
    if (part?.toLowerCase() === "malam" && !minute && !now && hour < 6) return null;
  } else if (/^at/i.test(mark) && LOOK.test(before)) return null;
  if (ampm && (hour === 0 || hour > 12)) return null;

  // "jam setengah 9" is half an hour before nine
  if (isHalfTo) hour = hour === 1 ? 12 : hour - 1;
  if (hour < 0) return null;
  const said = part ?? of;
  return {
    clock: {
      hour,
      minute: isHalfTo ? 30 : Number(minute ?? 0),
      half: ampm ? (ampm.toLowerCase() === "a" ? "am" : "pm") : said ? partOf(said) : null,
      exact: digits.startsWith("0"),
    },
    day: now ? { type: "add", days: 0 } : undefined,
  };
}
const LOOK = wordsBefore("look(?:s|ed|ing)?");

function readFromNow(m: RegExpExecArray, { now }: Place): Meant {
  const { count, unit } = m.groups!;
  const word = unit.toLowerCase();
  const isHalf = /half|setengah/i.test(count ?? "");
  const n = /\d/.test(count ?? "") ? Number(count) : 1;
  const inMinutes = /^(?:mi?n(?!ggu)|menit)/.test(word);
  if (inMinutes || /^(?:h(?!ari)|jam)/.test(word)) {
    const date = now.add(inMinutes ? n : isHalf ? 30 : n * 60, "minute");
    return {
      day: { type: "date", date: date.startOf("day") },
      clock: { hour: date.hour(), minute: date.minute(), half: null, exact: true },
    };
  }
  const by = /^(?:d|hari)/.test(word) ? "day" : /^(?:w|minggu)/.test(word) ? "week" : "month";
  return { day: { type: "date", date: now.startOf("day").add(n, by) } };
}

function readEvery(m: RegExpExecArray, { before, after }: Place): Meant | null {
  if (NOT_A_TIME.test(before) || WHICH_WEEK.test(after)) return null;
  const words = m[0].replace(regex(`^${EVERY}`), "");
  const days = words.match(EACH_WEEKDAY)!.map(weekdayOf);
  // "tiap minggu" is every week, "tiap hari minggu" and "tiap minggu pagi" are on Sunday
  if (/^minggu$/i.test(words) && !PART_AFTER.test(after)) return { repeat: { every: "week" } };
  return { repeat: { every: "weekdays", days } };
}
const EACH_WEEKDAY = regex(WEEKDAY, "giu");
const PART_AFTER = wordsAfter(PART);

const inDays =
  (days: number, part?: Part) =>
  (_: RegExpExecArray, { before }: Place): Meant | null =>
    NOT_A_DAY.test(before) ? null : { day: { type: "add", days }, part };

/** In this order at every word. A rule that answers null leaves its words as text. */
const RULES: [RegExp, (m: RegExpExecArray, place: Place) => Meant | null][] = [
  [
    here(
      String.raw`${EVERY}(?:hari\s+)?${WEEKDAY}(?:\s*(?:,\s*(?:and|dan)\s|,|&|\s(?:and|dan)\s)\s*(?:hari\s+)?${WEEKDAY}${END})*`,
    ),
    readEvery,
  ],
  [
    here(String.raw`${EVERY}(?:weekday|workday|working\s+day|hari\s+kerja)`),
    () => ({ repeat: { every: "weekdays", days: [1, 2, 3, 4, 5] } }),
  ],
  [
    here(String.raw`${EVERY}(?:weekend|akhir\s+(?:pekan|minggu))`),
    () => ({ repeat: { every: "weekdays", days: [6, 0] } }),
  ],
  [
    here(String.raw`${EVERY}(?<part>${PART})`),
    (m) => ({ repeat: { every: "day" }, part: partOf(m.groups!.part) }),
  ],
  [here(String.raw`daily|${EVERY}(?:day|hari)`), () => ({ repeat: { every: "day" } })],
  [here(`${EVERY}week`), () => ({ repeat: { every: "week" } })],
  [here(`${EVERY}(?:month|bulan)`), () => ({ repeat: { every: "month" } })],
  // "tiap tanggal 5" and "tiap jam 9": what follows is read by itself
  [
    regex(
      String.raw`(?:tiap|setiap)(?=\s+(?:tgl|tanggal)\.?\s*(?:[12]\d|3[01]|0?[1-9])${END}(?!\s+${MONTH}${END}))`,
      "iuy",
    ),
    () => ({ repeat: { every: "month" } }),
  ],
  [
    regex(String.raw`(?:tiap|setiap)(?=\s+${MARK}(?:1?\d|2[0-3])(?:[:.][0-5]\d)?${END})`, "iuy"),
    () => ({ repeat: { every: "day" } }),
  ],

  [here(String.raw`(?:the\s+)?day\s+after\s+tomorrow|(?:besok\s+)?lusa`), inDays(2)],
  [here(String.raw`today|hari\s+ini`), inDays(0)],
  [here(String.raw`tomorrow|(?:hari\s+)?b?esok`), inDays(1)],
  [here("tonight"), inDays(0, "night")],
  [
    here(
      String.raw`(?:nanti\s+(?<a>pagi|siang|sore|petang|malam)|this\s+(?<b>morning|afternoon|evening)|(?<c>pagi|siang|sore|petang|malam)\s+(?:ini|nanti))`,
    ),
    (m, place) => {
      const { a, b, c } = m.groups!;
      return c && MEAL.test(place.before) ? null : inDays(0, partOf(a ?? b ?? c))(m, place);
    },
  ],
  [
    here(String.raw`next\s+week|minggu\s+depan`),
    (_, { before }) => (NOT_A_DAY.test(before) ? null : { day: { type: "add", days: 7 }, next: "week" }),
  ],
  [
    here(String.raw`next\s+month|bulan\s+depan`),
    (_, { before, now }) =>
      NOT_A_DAY.test(before)
        ? null
        : { day: { type: "date", date: now.startOf("day").add(1, "month") }, next: "month" },
  ],
  [
    here(
      String.raw`(?:(?:(?:on|by|over|for)\s+the|this|(?<lead>next))\s+)?weekend|akhir\s+(?:pekan|minggu)(?:\s+(?:ini|(?<tail>depan)))?`,
    ),
    (m, { before, after }) =>
      NOT_A_DAY.test(before) || IS_PAST.test(after)
        ? null
        : {
            day:
              m.groups!.lead || m.groups!.tail
                ? { type: "weekday", weekday: 6, which: "next" }
                : { type: "weekend" },
          },
  ],

  [
    here(
      String.raw`(?:(?:hari\s+)?${WEEKDAY},?\s+)?(?:(?:tgl|tanggal)\.?\s*)?(?<day>\d{1,2})${NTH}(?:\s+of)?\s*(?<month>${MONTH})(?:\.(?=\s+\d{4}))?${YEAR}`,
    ),
    readDate,
  ],
  [
    here(
      String.raw`(?:(?:hari\s+)?${WEEKDAY},?\s+)?(?<month>${MONTH})\.?\s+(?<day>\d{1,2})${NTH}${YEAR}`,
    ),
    readDate,
  ],
  [
    here(
      String.raw`(?:(?:hari\s+)?${WEEKDAY},?\s+)?(?:tgl|tanggal)\.?\s*(?<day>[12]\d|3[01]|0?[1-9])(?:\s+bulan\s+ini)?`,
    ),
    (m, { before, after }) =>
      TO_NUMBER.test(after) || (NOT_A_DAY.test(before) && !/tiap\s+$/i.test(before))
        ? null
        : { day: { type: "monthday", day: Number(m.groups!.day), months: 0 } },
  ],
  [
    here(
      String.raw`(?:(?<lead>this|next|hari)\s+)?(?<name>${WEEKDAY})(?:\s+(?<tail>ini|depan|besok|nanti))?`,
    ),
    readWeekday,
  ],

  [here(String.raw`in\s+(?<count>\d{1,3})\s*${UNIT}`), readFromNow],
  [here(String.raw`in\s+(?<count>an|half\s+an)\s+(?<unit>hour)`), readFromNow],
  [here(String.raw`(?<count>\d{1,3})\s*${UNIT}\s+lagi`), readFromNow],
  [here(String.raw`(?<count>setengah\s+|se)(?<unit>jam|hari|minggu|bulan)\s+lagi`), (m, place) =>
    /^setengah/i.test(m[0]) && !/jam/i.test(m[0]) ? null : readFromNow(m, place),
  ],

  [here(String.raw`(?<mark>at\s+|${MARK}(?<half>setengah\s+)?)${HOUR}${HALF}?${ZONE}?`), readClock],
  [here(`${HOUR}(?:${HALF}${ZONE}?|${ZONE})`), readClock],
  [here(String.raw`(?<hour>[01]?\d|2[0-3]):(?<minute>[0-5]\d)`), readClock],
  // With a dot it is a time only on a step of five minutes: 22.04 is more likely a version
  [here(String.raw`(?<hour>[01]\d|2[0-3])\.(?<minute>[0-5][05])`), readClock],
  [
    here(String.raw`(?:at\s+)?noon|at\s+midnight`),
    (m, { before }) =>
      NOT_A_TIME.test(before)
        ? null
        : { clock: { hour: 12, minute: 0, half: /noon/i.test(m[0]) ? "pm" : "night", exact: false } },
  ],
];
const MEAL = wordsBefore("makan|tidur");

/** Words that lead to a date and leave the title with it */
const LEAD = regex(
  String.raw`(?:due\s+on|due|on|by|before|for|starting|pada|di(?=\s+hari\s)|sebelum|paling\s+lambat|mulai|nanti|untuk|buat)\s+`,
  "iuy",
);
const NEXT_PART = regex(String.raw`\s+(${PART})${END}`, "iuy");

const WORD = /[^\s([{,;:]+/gu;

/** Everything that speaks of a date, from left to right */
function findPieces(text: string, now: Dayjs): Piece[] {
  const pieces: Piece[] = [];
  let end = 0;
  /** The end of a match that was the start of a range or a list */
  let rangeFrom = -1;

  const read = (start: number, from: number): boolean => {
    for (const [pattern, meaning] of RULES) {
      pattern.lastIndex = from;
      const m = pattern.exec(text);
      if (!m) continue;
      const place: Place = {
        now,
        before: text.slice(Math.max(0, start - 40), start),
        after: text.slice(from + m[0].length, from + m[0].length + 40),
        follows: pieces.length > 0 && isGap(text, pieces[pieces.length - 1].end, start),
        led: from > start,
      };
      const isRange = rangeFrom >= 0 && BETWEEN.test(text.slice(rangeFrom, start));
      let meant = isRange ? null : meaning(m, place);
      // "9am, monday" is one date, "monday, tuesday" is not
      const isMore = TO_DAY.test(place.after) || (!!meant?.day && OR_DAY.test(place.after));
      if (isMore) meant = null;
      end = from + m[0].length;
      if (!meant) {
        if (isRange || isMore || TO_NUMBER.test(place.after)) rangeFrom = end;
        return true;
      }
      if (!meant.clock && !meant.part) {
        NEXT_PART.lastIndex = end;
        const part = NEXT_PART.exec(text);
        if (part) {
          meant.part = partOf(part[1]);
          meant.weak = false;
          end += part[0].length;
        }
      }
      pieces.push({ ...meant, start, end });
      return true;
    }
    return false;
  };

  for (const word of text.matchAll(WORD)) {
    const start = word.index!;
    // 10,000 and 12:30:45 go on after their comma or colon
    if (start < end || /\d[,:]$/.test(text.slice(Math.max(0, start - 2), start))) continue;
    LEAD.lastIndex = start;
    const lead = LEAD.exec(text);
    if (lead && read(start, start + lead[0].length)) continue;
    read(start, start);
  }
  return pieces;
}

const isGap = (text: string, from: number, to: number) => /^[\s,]*$/.test(text.slice(from, to));

/** Puts the pieces into one date. Those that say a second day or time stay text. */
function readPieces(text: string, all: Piece[], now: Dayjs): { spans: Piece[]; token: Token } | null {
  const pieces = all.filter(
    (p, i) =>
      !p.weak ||
      (all[i - 1]?.clock && isGap(text, all[i - 1].end, p.start)) ||
      (all[i + 1]?.clock && isGap(text, p.end, all[i + 1].start)),
  );
  const spans: Piece[] = [];
  let day: Day | undefined;
  let next: Meant["next"];
  let clock: Clock | undefined;
  let part: Part | undefined;
  let repeat: Repeat | undefined;
  for (const piece of pieces) {
    if (piece.repeat && repeat) continue;
    if (piece.clock && clock) continue;
    if (piece.day && day) {
      // "senin minggu depan", "tanggal 5 bulan depan", and the other way round
      const [one, shift] = piece.next ? [day, piece.next] : [piece.day, next];
      if (one.type === "weekday" && shift === "week") day = { ...one, which: "next" };
      else if (one.type === "monthday" && shift === "month") day = { ...one, months: 1 };
      // "hari ini jam 9 malam ini" says the same day twice
      else if (!(piece.clock && piece.day.type === "add" && day.type === "add" && day.days === 0)) continue;
      next = undefined;
    } else if (piece.day) {
      day = piece.day;
      next = piece.next;
    }
    repeat ??= piece.repeat;
    clock ??= piece.clock;
    part ??= piece.part;
    spans.push(piece);
  }
  if (spans.length === 0) return null;

  // The token is around the day, with everything directly beside it
  const main = Math.max(0, spans.findIndex((p) => p.repeat ?? p.day));
  let [first, last] = [main, main];
  while (first > 0 && isGap(text, spans[first - 1].end, spans[first].start)) first--;
  while (last < spans.length - 1 && isGap(text, spans[last].end, spans[last + 1].start)) last++;
  const { start } = spans[first];
  const { end } = spans[last];
  return {
    spans,
    token: { kind: "date", start, end, text: text.slice(start, end), ...resolve(now, day, clock, part, repeat) },
  };
}

/** Minutes after midnight. Midnight at the end of a day is 24:00. */
function toMinutes({ hour, minute, half, exact }: Clock, part: Part | undefined): number {
  const how = half ?? part;
  let h = hour;
  if (hour >= 1 && hour <= 12) {
    if (how === "am" || how === "morning") h = hour % 12;
    else if (how === "pm") h = (hour % 12) + 12;
    else if (how === "noon") h = hour <= 6 ? hour + 12 : hour;
    else if (how === "afternoon") h = hour <= 8 ? hour + 12 : hour;
    else if (how === "night") h = hour >= 5 ? hour + 12 : hour;
    else if (!exact) h = hour <= 6 ? hour + 12 : hour;
  }
  return h * 60 + minute;
}

function resolve(
  now: Dayjs,
  day: Day | undefined,
  clock: Clock | undefined,
  part: Part | undefined,
  repeat: Repeat | undefined,
): { date: string; time: string | null; repeat: string | null } {
  const today = now.startOf("day");
  const nowMinutes = now.hour() * 60 + now.minute();
  let minutes: number | null = clock ? toMinutes(clock, part) : part ? PART_HOUR[part] * 60 : null;
  if (minutes !== null) {
    if (repeat) minutes %= 1440;
    // "nanti malam jam 1" is after midnight
    const isTonight = day?.type === "add" && day.days === 0 && (clock?.half ?? part) === "night";
    if (isTonight && minutes < 300 && minutes <= nowMinutes) minutes += 1440;
  }
  const hasPassed = minutes !== null && minutes <= nowMinutes;
  const from = hasPassed && (repeat || !day) ? today.add(1, "day") : today;

  let date = day ? resolveDay(day, today, from, !!repeat) : from;
  let rule: string | null = null;
  if (repeat?.every === "weekdays") {
    const { days } = repeat;
    while (!days.includes(date.day())) date = date.add(1, "day");
    // As the task drawer writes it: one day is the day it is due, and Sunday is last
    const names = DAYS.filter((_, i) => days.includes(i));
    if (names[0] === "SU") names.push(names.shift()!);
    rule = names.length === 1 ? RULE.week : `${RULE.week};BYDAY=${names.join()}`;
  } else if (repeat) {
    rule = RULE[repeat.every];
    if (!day && hasPassed && repeat.every === "week") date = today.add(7, "day");
    if (!day && hasPassed && repeat.every === "month") {
      const start = today.format("YYYY-MM-DD");
      const following = getNextInstance(rule, start, start)!;
      date = dayjs(following.dueDate);
      rule = following.rule;
    }
  }

  // "tonight" at ten in the evening: the day is right, the usual hour is not
  if (!clock && hasPassed && date.isSame(today)) minutes = null;
  if (minutes !== null && minutes >= 1440) {
    date = date.add(1, "day");
    minutes -= 1440;
  }
  const two = (n: number) => String(n).padStart(2, "0");
  return {
    date: date.format("YYYY-MM-DD"),
    time: minutes === null ? null : `${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`,
    repeat: rule,
  };
}

function resolveDay(day: Day, today: Dayjs, from: Dayjs, repeats: boolean): Dayjs {
  switch (day.type) {
    case "add":
      return today.add(day.days, "day");
    case "date":
      return day.date;
    case "weekend":
      return today.add((6 - today.day() + 7) % 7, "day");
    case "weekday": {
      // In the week after this one, which starts on Monday
      if (day.which === "next") return today.add(7 - ((today.day() + 6) % 7) + ((day.weekday + 6) % 7), "day");
      if (repeats) return from.add((day.weekday - from.day() + 7) % 7, "day");
      const days = (day.weekday - today.day() + 7) % 7;
      return today.add(day.which === "this" ? days : days || 7, "day");
    }
    case "monthday": {
      if (day.months) {
        const month = today.startOf("month").add(1, "month");
        return month.date(Math.min(day.day, month.daysInMonth()));
      }
      let month = from.startOf("month");
      while (day.day > month.daysInMonth() || month.date(day.day).isBefore(from)) month = month.add(1, "month");
      return month.date(day.day);
    }
  }
}

const isWordChar = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}_]/u.test(char);
/** Not in the middle of a word, a number, or a name with dashes */
const endsWord = (text: string, end: number) =>
  !isWordChar(text[end]) && !(/[-.,:]/.test(text[end] ?? "") && isWordChar(text[end + 1]));
const startsWord = (text: string, start: number) => start === 0 || /[\s([{"“]/.test(text[start - 1]);

const isSeparator = (char: string) => /[\s_–-]/.test(char);

/** The end of a project name in the text, or -1. Case, dashes, and spaces don't matter. */
function matchName(text: string, start: number, name: string): number {
  let place = start;
  for (const char of name) {
    if (isSeparator(char)) continue;
    while (place > start && place < text.length && isSeparator(text[place])) place++;
    const said = text.slice(place, place + char.length);
    if (said !== char && said.toLowerCase() !== char.toLowerCase()) return -1;
    place += char.length;
  }
  return place > start && endsWord(text, place) ? place : -1;
}

function findProject(text: string, projects: ParseContext["projects"]): Token | null {
  let unknown: Token | null = null;
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    if (!startsWord(text, at)) continue;
    let end = -1;
    let found: { id: string; name: string } | null = null;
    for (const project of projects) {
      const place = matchName(text, at + 1, project.name);
      if (place > end || (place !== -1 && place === end && text.slice(at + 1, end) === project.name)) {
        end = place;
        found = project;
      }
    }
    if (found) return projectToken(text, at, end, found.id);
    const [word] = /^\S*/.exec(text.slice(at + 1))!;
    const query = word.replace(/[.,;:!?)\]}"”']+$/, "");
    // The last one is being typed
    if (query) unknown = projectToken(text, at, at + 1 + query.length, null);
  }
  return unknown;
}
const projectToken = (text: string, start: number, end: number, projectId: string | null): Token => ({
  kind: "project",
  start,
  end,
  text: text.slice(start, end),
  query: text.slice(start + 1, end),
  projectId,
});

const PRIORITY = /!(urgent|high|medium|low|mendesak|tinggi|sedang|rendah|[1-4])/giu;

function findPriority(text: string): Token | null {
  if (!text.includes("!")) return null;
  for (const m of text.matchAll(PRIORITY)) {
    const start = m.index!;
    const end = start + m[0].length;
    if (!startsWord(text, start) || !endsWord(text, end)) continue;
    const priority = PRIORITIES[m[1].toLowerCase() as keyof typeof PRIORITIES];
    return { kind: "priority", start, end, text: m[0], priority };
  }
  return null;
}

type Span = { start: number; end: number };

// Nothing matches it, and the places in the text stay the same
const HIDDEN = "\uE000";
const hide = (text: string, { start, end }: Span) =>
  text.slice(0, start) + HIDDEN.repeat(end - start) + text.slice(end);

function hideIgnored(text: string, ignored: string[]): string {
  for (const words of ignored) {
    if (!words) continue;
    const pattern = regex(words.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"), "giu");
    for (const m of text.matchAll(pattern)) {
      const start = m.index!;
      const end = start + m[0].length;
      if (!(isWordChar(words[0]) && isWordChar(text[start - 1])) && endsWord(text, end)) {
        text = hide(text, { start, end });
      }
    }
  }
  return text;
}

/** The text without some parts, and without the commas that stood between them */
function without(text: string, spans: Span[]): string {
  let title = "";
  let place = 0;
  for (const { start, end } of [...spans].sort((a, b) => a.start - b.start)) {
    title = join(title, text.slice(place, start), place > 0);
    place = end;
  }
  const rest = text.slice(place);
  title = join(title, rest, place > 0);
  if (place > 0) title = title.replace(/\(\s*\)|\[\s*\]/g, " ");
  if (place > 0 && !rest.trim()) title = title.replace(/(?:\s[-–—]|[,;:])\s*$/, "");
  return title.replace(/\s+/g, " ").trim();
}

function join(left: string, right: string, isCut: boolean): string {
  if (!isCut) return left + right;
  if (!left.trim()) return right.replace(/^\s*(?:[,;:]|[-–—.](?=\s|$))\s*/, "");
  if (/^\s*[,.;:!?)\]]+(?:\s|$)/.test(right)) return left.trimEnd() + right.trimStart();
  return /[([]\s*$/.test(left) ? left.trimEnd() + right.trimStart() : `${left} ${right}`;
}

/** Reads a day, time, repeat, project, and priority from one line of English or Indonesian. */
export function parseLine(text: string, { projects, now, ignored }: ParseContext): ParsedLine {
  let rest = ignored?.length ? hideIgnored(text, ignored) : text;
  if (rest.includes("://")) {
    for (const m of rest.matchAll(/[a-z]+:\/\/\S+/gi)) {
      rest = hide(rest, { start: m.index!, end: m.index! + m[0].length });
    }
  }

  const tokens: Token[] = [];
  const named = findProject(rest, projects);
  if (named) {
    tokens.push(named);
    rest = hide(rest, named);
  }
  const priority = findPriority(rest);
  if (priority) {
    tokens.push(priority);
    rest = hide(rest, priority);
  }
  // An unknown name may be a person or a handle, so it stays in the title
  const cut: Span[] = tokens.filter((t) => t.kind !== "project" || t.projectId !== null);

  const moment = dayjs(now);
  const date = readPieces(rest, findPieces(rest, moment), moment);
  if (date) tokens.push(date.token);
  tokens.sort((a, b) => a.start - b.start);

  const titles = [without(text, date ? [...cut, ...date.spans] : cut), without(text, cut)];
  // "besok!" would leave only its exclamation mark
  return { tokens, title: titles.find((title) => /[^\s\p{P}]/u.test(title)) ?? text.trim() };
}
