import type { Endpoint } from "./index.ts";
import { object } from "../schema.ts";
import { array, choice, integer, InvalidProductInput, string } from "./fields.ts";
import { parseTable } from "./table-deadline.ts";

const version = "ql-kr-notice-intel-2026.12";
const FORMATS = ["plain", "markdown", "html", "csv", "hwpx-xml"] as const;
type NoticeFormat = (typeof FORMATS)[number];

interface DeadlineItem {
  label: string;
  isoKst: string;
  hasExplicitTime: boolean;
  kind: "submission_deadline" | "announcement" | "evaluation" | "event_start" | "other";
  dDay: number;
  urgency: "expired" | "critical" | "urgent" | "soon" | "normal";
}

interface BudgetItem {
  category: "total_budget" | "grant_per_recipient" | "prize" | "fee_or_deposit" | "other";
  raw: string;
  normalizedAmount: string;
  currency: "KRW" | "USD" | "USDC" | "ETH";
  context: string;
}

interface RiskClause {
  code: string;
  severity: "high" | "medium" | "low";
  title: string;
  evidence: string;
}

interface CompactTable {
  headers: string[];
  rowCount: number;
  rows: string[][];
}

function isValidYmd(y: number, m: number, d: number): boolean {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function todayKstYmd(): string {
  return new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
}

function diffDaysYmd(targetYmd: string, refYmd: string): number {
  const t = Date.parse(targetYmd + "T00:00:00Z");
  const r = Date.parse(refYmd + "T00:00:00Z");
  return Math.round((t - r) / 86_400_000);
}

function urgencyForDDay(dDay: number): "expired" | "critical" | "urgent" | "soon" | "normal" {
  if (dDay < 0) return "expired";
  if (dDay <= 3) return "critical";
  if (dDay <= 7) return "urgent";
  if (dDay <= 14) return "soon";
  return "normal";
}

function decodeEntities(text: string): string {
  const map: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return text.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d{1,7}|#x[\da-f]{1,6});/gi, (all, key: string) => {
    if (key[0] !== "#") return map[key.toLowerCase()] ?? all;
    const n = key[1].toLowerCase() === "x" ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : all;
  });
}

function scaleDecimal(amount: string, places: number): string {
  const sign = amount.startsWith("-") ? "-" : "";
  const [whole, fraction = ""] = amount.replace(/^[+-]/, "").replaceAll(",", "").split(".");
  const intPart = (whole + fraction.padEnd(places, "0").slice(0, places)).replace(/^0+(?=\d)/, "");
  const rem = fraction.slice(places).replace(/0+$/, "");
  if (intPart === "0" && !rem) return "0";
  return sign + intPart + (rem ? "." + rem : "");
}

function addNonNegIntStrings(a: string, b: string): string {
  if (!a.includes(".") && !b.includes(".")) {
    return (BigInt(a || "0") + BigInt(b || "0")).toString();
  }
  const [aw, af = ""] = a.split(".");
  const [bw, bf = ""] = b.split(".");
  const scale = Math.max(af.length, bf.length);
  const sum = BigInt(aw + af.padEnd(scale, "0")) + BigInt(bw + bf.padEnd(scale, "0"));
  const s = sum.toString().padStart(scale + 1, "0");
  const whole = s.slice(0, s.length - scale).replace(/^0+(?=\d)/, "");
  const frac = s.slice(s.length - scale).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}

function compareDecimalStrings(a: string, b: string): number {
  const negA = a.startsWith("-");
  const negB = b.startsWith("-");
  if (negA !== negB) return negA ? -1 : 1;
  const [aw, af = ""] = a.replace(/^[+-]/, "").split(".");
  const [bw, bf = ""] = b.replace(/^[+-]/, "").split(".");
  const wa = BigInt(aw || "0");
  const wb = BigInt(bw || "0");
  let cmp = wa < wb ? -1 : wa > wb ? 1 : 0;
  if (cmp === 0) {
    const len = Math.max(af.length, bf.length);
    const fa = af.padEnd(len, "0");
    const fb = bf.padEnd(len, "0");
    cmp = fa < fb ? -1 : fa > fb ? 1 : 0;
  }
  return negA ? -cmp : cmp;
}

export function validateKrNoticeInput(input: Record<string, unknown>) {
  const content = typeof input.content === "string" ? input.content : "";
  if (!content.trim()) {
    throw new InvalidProductInput("empty_notice_content");
  }
  if (/<!DOCTYPE|<!ENTITY/i.test(content)) {
    throw new InvalidProductInput("unsupported_document_declaration");
  }
  if (input.referenceDate !== undefined && input.referenceDate !== "") {
    const ref = String(input.referenceDate);
    const m = /^(20\d{2})-(\d{2})-(\d{2})$/.exec(ref);
    if (!m || !isValidYmd(+m[1], +m[2], +m[3])) {
      throw new InvalidProductInput("invalid_reference_date");
    }
  }
}

function detectFormat(content: string, requested: string): NoticeFormat {
  if (requested !== "auto" && (FORMATS as readonly string[]).includes(requested)) {
    return requested as NoticeFormat;
  }
  if (/<(?:[\w-]+:)?(?:tbl|p|sec)\b/i.test(content) && /<\/(?:[\w-]+:)?(?:tbl|p|t|tc)\s*>/i.test(content)) {
    return "hwpx-xml";
  }
  if (/<(?:table|html|body|div|tr|td|th|h[1-6]|p|li)\b/i.test(content)) {
    return "html";
  }
  const lines = content.split(/\r?\n/);
  const hasMdTable = lines.some(l => /^\s*\|?\s*:?-{3,}:?\s*\|/.test(l));
  const hasMdHeading = lines.some(l => /^\s*#{1,4}\s+\S/.test(l));
  if (hasMdTable || hasMdHeading) return "markdown";
  const nonEmpty = lines.filter(l => l.trim().length > 0);
  if (nonEmpty.length >= 2) {
    const commaCounts = nonEmpty.slice(0, 6).map(l => (l.match(/,/g) ?? []).length);
    if (commaCounts[0] >= 1 && commaCounts.every(c => c === commaCounts[0]) && nonEmpty[0].length < 160) {
      return "csv";
    }
  }
  return "plain";
}

function extractCleanLines(content: string, format: NoticeFormat): string[] {
  if (format === "hwpx-xml") {
    const lines: string[] = [];
    let current = "";
    let inT = false;
    for (const tok of content.matchAll(/<!--[\s\S]*?-->|<[^<>]*>|[^<>]+/g)) {
      const t = tok[0];
      if (!t.startsWith("<")) {
        if (inT) current += decodeEntities(t);
        continue;
      }
      const m = /^<(\/?)(?:[\w-]+:)?([\w-]+)/.exec(t);
      if (!m) continue;
      const end = Boolean(m[1]);
      const tag = m[2].toLowerCase();
      if (tag === "t") {
        inT = !end && !t.endsWith("/>");
      } else if (end && (tag === "p" || tag === "tr")) {
        const cleaned = current.replace(/\s+/g, " ").trim();
        if (cleaned) lines.push(cleaned);
        current = "";
      } else if (end && tag === "tc") {
        if (current && !current.endsWith(" | ")) current += " | ";
      }
    }
    const tail = current.replace(/\s+/g, " ").trim();
    if (tail) lines.push(tail);
    return lines;
  }

  if (format === "html") {
    const prepared = content
      .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, "\n")
      .replace(/<(?:br|hr)\s*\/?>/gi, "\n")
      .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|title)>/gi, "\n")
      .replace(/<\/(?:td|th)>/gi, " | ")
      .replace(/<[^>]+>/g, " ");
    return decodeEntities(prepared)
      .split(/\r?\n/)
      .map(l => l.replace(/\s+/g, " ").replace(/\|\s*$/, "").trim())
      .filter(Boolean);
  }

  return content
    .split(/\r?\n/)
    .map(l => l.replace(/^\s*#{1,6}\s+/, "").replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\s+/g, " ").trim())
    .filter(l => l.length > 0 && !/^\|?\s*:?-{3,}:?(?:\s*\|\s*:?-{3,}:?)*\s*\|?$/.test(l));
}

function extractEmbeddedTables(content: string, format: NoticeFormat): { tableCount: number; tables: CompactTable[] } {
  const canTryTable =
    format === "csv" ||
    (format === "hwpx-xml" && /<(?:[\w-]+:)?tbl\b/i.test(content)) ||
    (format === "html" && /<table\b/i.test(content)) ||
    (format === "markdown" && /^\s*\|?\s*:?-{3,}:?\s*\|/m.test(content));

  if (!canTryTable) return { tableCount: 0, tables: [] };

  try {
    const parsed = parseTable({ content, format });
    const rowsByIndex = new Map<number, string[]>();
    let maxCol = 0;
    for (const cell of parsed.cells) {
      if (cell.r >= 25 || cell.c >= 12) continue;
      maxCol = Math.max(maxCol, cell.c);
      const arr = rowsByIndex.get(cell.r) ?? [];
      arr[cell.c] = cell.raw.slice(0, 120);
      rowsByIndex.set(cell.r, arr);
    }
    const width = Math.min(12, maxCol + 1);
    const sortedRows = [...rowsByIndex.entries()]
      .sort((a, b) => a[0] - b[0])
      .slice(0, 20)
      .map(([, row]) => Array.from({ length: width }, (_, i) => (row[i] ?? "").slice(0, 120)));

    const headers = parsed.headers.slice(0, 12).map(h => h.slice(0, 100));
    const table: CompactTable = {
      headers,
      rowCount: parsed.rowCount,
      rows: sortedRows
    };
    return {
      tableCount: parsed.tableCount,
      tables: sortedRows.length > 0 ? [table] : []
    };
  } catch {
    return { tableCount: 0, tables: [] };
  }
}

function classifyNoticeType(fullText: string): "public_tender" | "grant_support" | "contest" | "hiring" | "general" {
  const scores: Record<"public_tender" | "grant_support" | "contest" | "hiring", number> = {
    public_tender: 0,
    grant_support: 0,
    contest: 0,
    hiring: 0
  };
  const countMatches = (re: RegExp) => (fullText.match(re) ?? []).length;
  scores.public_tender += countMatches(/입찰|조달|나라장터|제안요청서|RFP|용역|발주|과업지시서|낙찰|협상에\s*의한\s*계약/gi);
  scores.grant_support += countMatches(/지원사업|보조금|바우처|지원금|창업지원|R&D|과제\s*모집|수혜기업|사업비|자부담|K-Startup/gi);
  scores.contest += countMatches(/공모전|경진대회|해커톤|시상|상금|수상작|대상\s*상금|출품|아이디어\s*공모/gi);
  scores.hiring += countMatches(/채용|입사지원|정규직|계약직|인턴|서류전형|면접전형|연봉|경력직|신입사원/gi);

  let best: "public_tender" | "grant_support" | "contest" | "hiring" | "general" = "general";
  let bestScore = 0;
  for (const [k, v] of Object.entries(scores) as [keyof typeof scores, number][]) {
    if (v > bestScore) {
      bestScore = v;
      best = k;
    }
  }
  return bestScore > 0 ? best : "general";
}

function extractTitleAndOrganizer(lines: string[], content: string, format: NoticeFormat) {
  let title = "";
  let organizer = "";

  if (format === "html") {
    const h1 = /<(?:h1|title)[^>]*>([\s\S]*?)<\/(?:h1|title)>/i.exec(content);
    if (h1) title = decodeEntities(h1[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim().slice(0, 180);
  }

  for (const line of lines.slice(0, 25)) {
    if (!title) {
      const m = /^(?:공고명|사업명|과제명|대회명|입찰명|채용공고명|공모명|제목)\s*[:：|]\s*(.+)$/.exec(line);
      if (m && m[1].trim().length >= 3) {
        title = m[1].replace(/\s*\|\s*$/, "").trim().slice(0, 180);
      }
    }
    if (!organizer) {
      const om = /(?:주관기관|주최기관|주최\s*[/·]\s*주관|발주기관|수요기관|공고기관|시행기관|시행처|주최|주관)\s*[:：|]\s*([^|;\n]{2,80})/.exec(line);
      if (om) {
        organizer = om[1].trim().replace(/[.,]+$/, "").slice(0, 100);
      }
    }
  }

  if (!title) {
    const candidate = lines.slice(0, 8).find(l =>
      l.length >= 6 && l.length <= 160 && !/^(?:공고\s*제|제\s*20\d{2}|http|www\.)/i.test(l) &&
      (/공고|모집|입찰|공모|지원|선정|채용|대회|사업/.test(l) || lines.indexOf(l) === 0)
    ) ?? lines[0] ?? "";
    title = candidate.slice(0, 180);
  }

  if (!organizer) {
    for (const line of lines.slice(0, 30)) {
      const m = /([가-힣A-Za-z0-9()·\s]{2,40}(?:위원회|진흥원|연구원|재단|공사|공단|청|부|시청|구청|군청|광역시|특별시|도청|대학교|산학협력단|테크노파크|센터|협회|주식회사))/.exec(line);
      if (m) {
        const cleaned = m[1].replace(/^.*(?:주최|주관|기관|발주|[:：|])\s*/, "").trim();
        if (cleaned.length >= 3) {
          organizer = cleaned.slice(0, 100);
          break;
        }
      }
    }
  }

  return { title, organizer };
}

function classifyDateKind(line: string, isRangeEnd: boolean, isRangeStart: boolean): DeadlineItem["kind"] {
  if (isRangeEnd && /접수|신청|제출|마감|입찰|응모|지원|모집/.test(line)) return "submission_deadline";
  if (isRangeStart && /접수|신청|제출|입찰|응모|지원|모집/.test(line)) return "event_start";
  if (/마감|기한|제출|접수\s*종료|입찰\s*마감|신청\s*마감|까지|deadline|due\s*date|closing/i.test(line)) return "submission_deadline";
  if (/발표|선정\s*결과|합격자|통보/.test(line)) return "announcement";
  if (/심사|평가|면접|발표평가|오디션/.test(line)) return "evaluation";
  if (/개시|시작|공고일|접수\s*시작|설명회|오리엔테이션/.test(line)) return "event_start";
  return "other";
}

function normalizeTime(ampm: string | undefined, hRaw: string | undefined, minRaw: string | undefined, secRaw: string | undefined) {
  if (hRaw === undefined) return { hasTime: false, timePart: "23:59:59" };
  let h = Number(hRaw);
  const m = Number(minRaw ?? "0");
  const s = Number(secRaw ?? "0");
  if (ampm === "오후" || ampm?.toLowerCase() === "pm") {
    if (h >= 1 && h <= 11) h += 12;
  } else if ((ampm === "오전" || ampm?.toLowerCase() === "am") && h === 12) {
    h = 0;
  }
  if (h === 24 && m === 0 && s === 0) {
    return { hasTime: true, timePart: "23:59:59" };
  }
  if (h < 0 || h > 23 || m < 0 || m > 59 || s < 0 || s > 59) return null;
  const pad = (v: number) => String(v).padStart(2, "0");
  return { hasTime: true, timePart: `${pad(h)}:${pad(m)}:${pad(s)}` };
}

function extractDeadlines(lines: string[], refYmd: string): DeadlineItem[] {
  const results: DeadlineItem[] = [];
  const seen = new Set<string>();
  const pad = (v: number) => String(v).padStart(2, "0");

  const pushDate = (
    y: number,
    m: number,
    d: number,
    ampm: string | undefined,
    hRaw: string | undefined,
    minRaw: string | undefined,
    secRaw: string | undefined,
    line: string,
    isRangeStart: boolean,
    isRangeEnd: boolean
  ) => {
    if (!isValidYmd(y, m, d)) return;
    const norm = normalizeTime(ampm, hRaw, minRaw, secRaw);
    if (!norm) return;
    const ymd = `${y}-${pad(m)}-${pad(d)}`;
    const isoKst = `${ymd}T${norm.timePart}+09:00`;
    const kind = classifyDateKind(line, isRangeEnd, isRangeStart);
    const key = `${isoKst}|${kind}`;
    if (seen.has(key) || results.length >= 16) return;
    seen.add(key);
    const dDay = diffDaysYmd(ymd, refYmd);
    results.push({
      label: line.slice(0, 80),
      isoKst,
      hasExplicitTime: norm.hasTime,
      kind,
      dDay,
      urgency: urgencyForDDay(dDay)
    });
  };

  const fullDateRe = /(20\d{2})\s*(?:년\s*|[-/.]\s*)(\d{1,2})\s*(?:월\s*|[-/.]\s*)(\d{1,2})(?:\s*일|\.)?(?:\s*\([월화수목금토일]\))?(?:\s*(?:(오전|오후|AM|PM)\s*)?(\d{1,2})(?:\s*시\s*|:)(\d{1,2})?(?:\s*분)?(?::(\d{2}))?)?/gi;

  for (const line of lines) {
    // Check range syntax on this line: e.g. 2026.12.10 ~ 2026.12.20 18:00 OR 2026.12.10 ~ 12.20 18:00
    const matches = [...line.matchAll(fullDateRe)];
    const hasRangeSep = /[~～〜]/.test(line);
    if (matches.length >= 2 && hasRangeSep) {
      for (let i = 0; i < matches.length; i++) {
        const m = matches[i];
        pushDate(+m[1], +m[2], +m[3], m[4], m[5], m[6], m[7], line, i === 0, i === matches.length - 1);
      }
      continue;
    }
    if (matches.length === 1) {
      const m = matches[0];
      const baseYear = +m[1];
      const baseMonth = +m[2];
      // Check abbreviated range end after ~: e.g. ~ 12.20 18:00 or ~ 12월 20일 18시 or ~ 20일 18:00
      const after = line.slice((m.index ?? 0) + m[0].length);
      const shortMd = /^\s*(?:까지)?\s*[~～〜]\s*(\d{1,2})\s*(?:월\s*|[-/.]\s*)(\d{1,2})(?:\s*일|\.)?(?:\s*\([월화수목금토일]\))?(?:\s*(?:(오전|오후|AM|PM)\s*)?(\d{1,2})(?:\s*시\s*|:)(\d{1,2})?(?:\s*분)?(?::(\d{2}))?)?/i.exec(after);
      const shortDay = !shortMd ? /^\s*[~～〜]\s*(\d{1,2})\s*일(?:\s*\([월화수목금토일]\))?(?:\s*(?:(오전|오후|AM|PM)\s*)?(\d{1,2})(?:\s*시\s*|:)(\d{1,2})?(?:\s*분)?(?::(\d{2}))?)?/i.exec(after) : null;
      if (shortMd) {
        pushDate(baseYear, baseMonth, +m[3], m[4], m[5], m[6], m[7], line, true, false);
        const endMonth = +shortMd[1];
        const endYear = endMonth < baseMonth ? baseYear + 1 : baseYear;
        pushDate(endYear, endMonth, +shortMd[2], shortMd[3], shortMd[4], shortMd[5], shortMd[6], line, false, true);
      } else if (shortDay) {
        pushDate(baseYear, baseMonth, +m[3], m[4], m[5], m[6], m[7], line, true, false);
        pushDate(baseYear, baseMonth, +shortDay[1], shortDay[2], shortDay[3], shortDay[4], shortDay[5], line, false, true);
      } else {
        pushDate(baseYear, baseMonth, +m[3], m[4], m[5], m[6], m[7], line, false, false);
      }
    } else if (matches.length > 1) {
      for (const m of matches) {
        pushDate(+m[1], +m[2], +m[3], m[4], m[5], m[6], m[7], line, false, false);
      }
    }
  }

  return results;
}

function classifyBudgetCategory(line: string): BudgetItem["category"] {
  if (/참가비|보증금|수수료|출품료|등록비|예치금/.test(line)) return "fee_or_deposit";
  if (/상금|시상|대상|최우수상|우수상|장려상|총상금/.test(line)) return "prize";
  if (/총\s*예산|총\s*사업비|추정가격|배정예산|기초금액|총\s*지원\s*규모|사업\s*예산/.test(line)) return "total_budget";
  if (/지원금|지원\s*한도|기업당|팀당|과제당|최대|지원액|바우처/.test(line)) return "grant_per_recipient";
  return "other";
}

function extractBudgets(lines: string[]): { budgets: BudgetItem[]; maxKrwAmount: string; vatIncluded: "included" | "excluded" | "unspecified" } {
  const budgets: BudgetItem[] = [];
  const seen = new Set<string>();
  let maxKrw = "0";
  let vatIncluded: "included" | "excluded" | "unspecified" = "unspecified";

  const fullText = lines.join("\n");
  if (/부가(?:가치)?세\s*포함|VAT\s*포함|부가세\s*포함/i.test(fullText)) vatIncluded = "included";
  else if (/부가(?:가치)?세\s*별도|VAT\s*별도|부가세\s*별도/i.test(fullText)) vatIncluded = "excluded";

  const num = "(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\\.[0-9]+)?";
  // Order matters: compound "X억 Y천/백/만원" BEFORE standalone units to avoid duplicate partial matches!
  const compoundEokMan = `(?<cEok>${num})\\s*억\\s*(?:(?<cCheon>[0-9]+)\\s*천\\s*)?(?:(?<cBaek>[0-9]+)\\s*백\\s*)?(?:(?<cMan>${num})\\s*)?만\\s*원?`;
  const koreanScaled = `(?<kNum>${num})\\s*(?<kUnit>억|천만|백만|만|천)\\s*원`;
  const prefixCurr = `(?<pCurr>\\b(?:USDC|USD|ETH|KRW)|[$\u20a9])\\s*(?<pNum>${num})`;
  const suffixCurr = `(?<![0-9.,])(?<sNum>${num})\\s*(?<sCurr>USDC\\b|USD\\b|ETH\\b|KRW\\b|원)`;
  const combined = new RegExp([compoundEokMan, koreanScaled, prefixCurr, suffixCurr].join("|"), "gi");

  for (const line of lines) {
    if (!/원|\u20a9|\$|USD|USDC|ETH|KRW|억|만/i.test(line)) continue;
    for (const m of line.matchAll(combined)) {
      if (budgets.length >= 16) break;
      const g = m.groups!;
      let normalizedAmount = "";
      let currency: BudgetItem["currency"] = "KRW";

      if (g.cEok !== undefined) {
        let total = scaleDecimal(g.cEok, 8);
        if (g.cCheon) total = addNonNegIntStrings(total, scaleDecimal(g.cCheon, 7));
        if (g.cBaek) total = addNonNegIntStrings(total, scaleDecimal(g.cBaek, 6));
        if (g.cMan) total = addNonNegIntStrings(total, scaleDecimal(g.cMan, 4));
        normalizedAmount = total;
        currency = "KRW";
      } else if (g.kNum !== undefined && g.kUnit !== undefined) {
        const places =
          g.kUnit === "억" ? 8
            : g.kUnit === "천만" ? 7
              : g.kUnit === "백만" ? 6
                : g.kUnit === "만" ? 4
                  : 3; // 천원
        normalizedAmount = scaleDecimal(g.kNum, places);
        currency = "KRW";
      } else {
        const rawCurr = (g.pCurr ?? g.sCurr ?? "").toUpperCase();
        const rawVal = (g.pNum ?? g.sNum ?? "0").replaceAll(",", "");
        if (rawCurr === "$") currency = "USD";
        else if (rawCurr === "\u20a9" || rawCurr === "원") currency = "KRW";
        else if (rawCurr === "USD" || rawCurr === "USDC" || rawCurr === "ETH" || rawCurr === "KRW") currency = rawCurr;
        else continue;
        normalizedAmount = rawVal;
      }

      if (!normalizedAmount || normalizedAmount === "0") continue;
      const localCtx = line.slice(Math.max(0, (m.index ?? 0) - 24), (m.index ?? 0) + m[0].length + 12);
      const category = classifyBudgetCategory(localCtx) !== "other"
        ? classifyBudgetCategory(localCtx)
        : classifyBudgetCategory(line);
      const dedupKey = `${normalizedAmount}|${currency}|${category}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);

      budgets.push({
        category,
        raw: m[0].trim().slice(0, 60),
        normalizedAmount: normalizedAmount.slice(0, 40),
        currency,
        context: line.slice(0, 80)
      });

      if (currency === "KRW" && category !== "fee_or_deposit" && compareDecimalStrings(normalizedAmount, maxKrw) > 0) {
        maxKrw = normalizedAmount;
      }
    }
  }

  return { budgets, maxKrwAmount: maxKrw.slice(0, 40), vatIncluded };
}

function extractSections(lines: string[]) {
  const eligibility: string[] = [];
  const exclusions: string[] = [];
  const requiredDocuments: string[] = [];
  let submissionChannel = "";

  type Section = "none" | "eligibility" | "exclusions" | "documents";
  let section: Section = "none";

  const addUnique = (arr: string[], text: string, maxLen: number, maxItems: number) => {
    const cleaned = text.replace(/^[-•*·▪▫○●◦▸►\d.)\]]+\s*/, "").trim().slice(0, maxLen);
    if (cleaned.length < 3 || arr.length >= maxItems || arr.includes(cleaned)) return;
    arr.push(cleaned);
  };

  for (const line of lines) {
    if (!submissionChannel) {
      const ch = /(?:접수방법|제출방법|접수처|신청방법|신청사이트|접수\s*URL)\s*[:：|]\s*(.+)/.exec(line);
      if (ch) {
        submissionChannel = ch[1].trim().slice(0, 120);
      } else {
        const portal = /(나라장터|K-Startup|기업마당|온통청년|고용24|잡코리아|사람인|이메일\s*접수|온라인\s*접수|https?:\/\/[^\s<>")]+)/i.exec(line);
        if (portal) submissionChannel = portal[1].slice(0, 120);
      }
    }

    // Inline key-value extraction (works inside tables or key:value lines)
    const inlineElig = /^(?:신청자격|지원자격|참가자격|지원대상|참가대상|응모자격|자격요건|모집대상)\s*[:：|]\s*(.+)$/.exec(line);
    if (inlineElig) {
      addUnique(eligibility, inlineElig[1], 180, 12);
      section = "eligibility";
      continue;
    }
    const inlineExcl = /^(?:제외대상|지원제외|신청제외|결격사유|참가제한|제외사유|신청\s*제외\s*대상)\s*[:：|]\s*(.+)$/.exec(line);
    if (inlineExcl) {
      addUnique(exclusions, inlineExcl[1], 180, 12);
      section = "exclusions";
      continue;
    }
    const inlineDoc = /^(?:제출서류|구비서류|필수서류|신청서류|접수서류|제출물)\s*[:：|]\s*(.+)$/.exec(line);
    if (inlineDoc) {
      for (const part of inlineDoc[1].split(/[,/·]|(?:\s+\d+\)\s+)/)) {
        if (part.trim().length >= 2) addUnique(requiredDocuments, part, 140, 16);
      }
      section = "documents";
      continue;
    }

    // Section heading detection
    const isShortHeading = line.length <= 50;
    if (isShortHeading && /(?:제외대상|지원제외|신청제외|결격사유|참가제한|제외사유)/.test(line)) {
      section = "exclusions";
      continue;
    }
    if (isShortHeading && /(?:신청자격|지원자격|참가자격|지원대상|참가대상|응모자격|자격요건|모집대상)/.test(line)) {
      section = "eligibility";
      continue;
    }
    if (isShortHeading && /(?:제출서류|구비서류|필수서류|신청서류|접수서류|제출물)/.test(line)) {
      section = "documents";
      continue;
    }
    if (isShortHeading && /(?:사업목적|사업개요|추진일정|선정절차|평가기준|심사기준|문의처|유의사항|지원내용|시상내역|접수방법|일정안내)/.test(line)) {
      section = "none";
      continue;
    }

    if (section === "eligibility") addUnique(eligibility, line, 180, 12);
    else if (section === "exclusions") addUnique(exclusions, line, 180, 12);
    else if (section === "documents") {
      const stripped = line.replace(/^[-•*·▪▫○●◦▸►\d.)\]]+\s*/, "").trim();
      const parts = stripped.includes(",") && stripped.length < 140 ? stripped.split(/\s*,\s*/) : [stripped];
      for (const part of parts) addUnique(requiredDocuments, part, 140, 16);
    }
    else {
      // Fallback inline detection for unsectioned plain-text notices
      if (/(?:제외|불가|결격|제한됩니다|신청할 수 없|지원 불가)/.test(line) && /(?:체납|휴업|폐업|부도|중복|채무불이행|참여제한|불성실)/.test(line)) {
        addUnique(exclusions, line, 180, 12);
      }
      if (/(?:사업자등록증|참가신청서|사업계획서|제안서|재무제표|견적서|이력서|포트폴리오|서약서|납세증명서)/.test(line)) {
        addUnique(requiredDocuments, line, 140, 16);
      }
    }
  }

  return { eligibility, exclusions, requiredDocuments, submissionChannel };
}

function extractRiskClauses(lines: string[], primaryDDay: number | null): RiskClause[] {
  const rules: readonly { code: string; severity: RiskClause["severity"]; title: string; re: RegExp }[] = [
    {
      code: "co_funding_required",
      severity: "high",
      title: "Co-funding / self-matching capital required (자부담·대응자금)",
      re: /자부담|자기부담|민간부담|대응자금|현금부담|매칭\s*(?:펀드|비율|자금)/i
    },
    {
      code: "upfront_fee_or_bond",
      severity: "high",
      title: "Upfront fee, deposit, or bid/performance bond required (참가비·보증금·선결제)",
      re: /참가비|입찰보증금|계약보증금|이행보증보험|선결제|보증금\s*납부|출품료|등록비/i
    },
    {
      code: "ip_or_copyright_transfer",
      severity: "high",
      title: "IP / copyright transfer or broad organizer ownership clause (저작권·지식재산권 귀속)",
      re: /(?:저작권|지식재산권|지적재산권|소유권|판권|권리\s*일체|2차적\s*저작물).{0,25}(?:귀속|양도|이양|포기|소유)|(?:발주처|주최측|주관기관|발주기관).{0,15}(?:귀속|소유)/i
    },
    {
      code: "regional_restriction",
      severity: "medium",
      title: "Regional / local headquarters restriction (지역·소재지 제한)",
      re: /(?:본사|사업장|주된\s*영업소|주소지|거주지|소재지).{0,25}(?:소재|제한|소재한|거주|등록)|관내\s*(?:기업|사업자|거주)|(?:도내|시내|구내)\s*(?:기업|소재)|수도권\s*제외|지역\s*제한/i
    },
    {
      code: "onsite_mandatory",
      severity: "medium",
      title: "Mandatory onsite / in-person attendance (현장·대면 필수 참석)",
      re: /(?:현장|오프라인|대면)\s*(?:참석|발표|심사|평가|설명회|시상식)|필수\s*참석/i
    },
    {
      code: "penalty_or_clawback",
      severity: "medium",
      title: "Clawback, penalty, or liquidated damages clause (환수·위약금·지체상금)",
      re: /환수|부정수급|제재부가금|지체상금|위약금|참여제한/i
    },
    {
      code: "no_duplicate_support",
      severity: "low",
      title: "Duplicate grant or prior-winner exclusion (중복 수혜·기수상 제한)",
      re: /중복\s*(?:수혜|지원|지급|신청)\s*(?:불가|제한|제외)|기존\s*수상작\s*(?:제외|불가)/i
    }
  ];

  const found: RiskClause[] = [];
  const seen = new Set<string>();

  for (const rule of rules) {
    for (const line of lines) {
      if (rule.re.test(line)) {
        if (!seen.has(rule.code)) {
          seen.add(rule.code);
          found.push({
            code: rule.code,
            severity: rule.severity,
            title: rule.title,
            evidence: line.slice(0, 150)
          });
        }
        break;
      }
    }
  }

  if (primaryDDay !== null && primaryDDay < 0) {
    found.push({
      code: "deadline_expired",
      severity: "high",
      title: "Primary submission deadline has already passed",
      evidence: `Primary deadline is ${Math.abs(primaryDDay)} day(s) past referenceDate.`
    });
  } else if (primaryDDay !== null && primaryDDay <= 3) {
    found.push({
      code: "short_turnaround",
      severity: "high",
      title: "Critical submission window (<= 3 days remaining)",
      evidence: `Primary deadline is D-${primaryDDay} from referenceDate.`
    });
  }

  return found.slice(0, 12);
}

export function analyzeKrNotice(input: Record<string, unknown>) {
  validateKrNoticeInput(input);
  const content = String(input.content);
  const requestedFormat = typeof input.format === "string" && input.format.length > 0 ? input.format : "auto";
  const referenceDate = typeof input.referenceDate === "string" && input.referenceDate.length > 0
    ? input.referenceDate
    : todayKstYmd();

  const detectedFormat = detectFormat(content, requestedFormat);
  const lines = extractCleanLines(content, detectedFormat);
  const fullText = lines.join("\n");

  const noticeType = classifyNoticeType(fullText);
  const { title, organizer } = extractTitleAndOrganizer(lines, content, detectedFormat);
  const deadlines = extractDeadlines(lines, referenceDate);

  const subDeadlines = deadlines.filter(d => d.kind === "submission_deadline");
  const upcomingSub = subDeadlines.filter(d => d.dDay >= 0).sort((a, b) => a.dDay - b.dDay);
  const primary = upcomingSub[0]
    ?? subDeadlines.sort((a, b) => b.dDay - a.dDay)[0]
    ?? deadlines.filter(d => d.dDay >= 0).sort((a, b) => a.dDay - b.dDay)[0]
    ?? deadlines[0]
    ?? null;

  const { budgets, maxKrwAmount, vatIncluded } = extractBudgets(lines);
  const { eligibility, exclusions, requiredDocuments, submissionChannel } = extractSections(lines);
  const riskClauses = extractRiskClauses(lines, primary ? primary.dDay : null);

  const highCount = riskClauses.filter(r => r.severity === "high").length;
  const mediumCount = riskClauses.filter(r => r.severity === "medium").length;
  const lowCount = riskClauses.filter(r => r.severity === "low").length;
  const overallRisk: "LOW" | "MODERATE" | "HIGH" =
    highCount >= 1 ? "HIGH" : mediumCount >= 2 ? "MODERATE" : "LOW";

  const { tableCount, tables } = extractEmbeddedTables(content, detectedFormat);

  const result = {
    detectedFormat,
    referenceDate,
    noticeType,
    title,
    organizer,
    submissionChannel,
    primaryDeadlineKst: primary ? primary.isoKst : "",
    primaryDDay: primary ? primary.dDay : -9999,
    overallUrgency: primary ? primary.urgency : "none" as const,
    deadlines,
    maxKrwAmount,
    vatIncluded,
    budgets,
    eligibility,
    exclusions,
    requiredDocuments,
    riskSummary: {
      highCount,
      mediumCount,
      lowCount,
      overallRisk
    },
    riskClauses,
    tableCount,
    tables
  };

  // Guarantee deterministic <16KB bound even on dense 14KB notices with large tables.
  if (new TextEncoder().encode(JSON.stringify(result)).length > 14_500 && result.tables.length > 0) {
    result.tables = result.tables.map(t => ({
      headers: t.headers.slice(0, 8).map(h => h.slice(0, 48)),
      rowCount: t.rowCount,
      rows: t.rows.slice(0, 8).map(r => r.slice(0, 8).map(c => c.slice(0, 48)))
    }));
  }

  return result;
}

const exampleInput = {
  format: "markdown",
  referenceDate: "2026-12-10",
  content: [
    "# 2026년 AI 에이전트 공공데이터 활용 지원사업 모집공고",
    "주관기관: 한국지능정보사회진흥원",
    "접수방법: 온라인 접수 (https://www.k-startup.go.kr)",
    "총 사업비: 1억 5,000만원 (부가세 포함), 기업당 최대 지원금 3,000만원",
    "접수기간: 2026년 12월 10일 ~ 2026년 12월 15일 18:00",
    "선정결과 발표: 2026.12.22",
    "## 신청자격",
    "- 공고일 기준 국내 법인 또는 개인사업자",
    "## 제외대상",
    "- 국세 또는 지방세 체납 기업 및 휴·폐업 기업",
    "## 제출서류",
    "- 참가신청서, 사업계획서, 사업자등록증",
    "## 유의사항",
    "- 총 사업비의 20% 이상 현금 자부담 필수이며, 결과물 저작권은 주관기관에 귀속됩니다.",
    "| 항목 | 금액 | 마감일 |",
    "|---|---|---|",
    "| 총예산 | 1억 5,000만원 | 2026-12-15 18:00 |"
  ].join("\n")
};

const exampleOutput = analyzeKrNotice(exampleInput);

export const krNoticeIntel: Endpoint = {
  path: "/v1/kr/notice-intel",
  method: "POST",
  name: "Korean notice, RFP & HWPX intelligence extractor",
  priceMicro: "50000",
  description: "Use when an agent must analyze Korean public tender, grant, hiring, or contest announcements (Markdown, HTML, CSV, HWPX-XML, or plain text) in one deterministic local call to extract notice title, organizer, KST ISO-8601 deadlines with D-day urgency, exact KRW/만원/억원/USD budgets, eligibility and disqualification rules, required submission documents, hidden risk clauses (co-funding, upfront fees, IP transfer, regional restrictions), and embedded structured tables.",
  source: "local:quiet-ledger/kr-notice-intel",
  version,
  tags: ["x402", "korean", "hwpx", "rfp-notice", "json-extraction"],
  examples: [
    "Extract deadlines (KST ISO-8601 + D-day), exact KRW budgets (만원/억원/천원), eligibility, documents, risk clauses (자부담/저작권귀속/지역제한), and tables from a Korean RFP or grant notice.",
    "Parse a Korean HWPX-XML or HTML public tender announcement into structured go/no-go decision JSON in one $0.05 call."
  ],
  inputSummary: '{"content":"string (1..14000, required)","format":"auto|plain|markdown|html|csv|hwpx-xml (optional)","referenceDate":"YYYY-MM-DD (optional KST base date)"}',
  outputSummary: '{"data":{"detectedFormat":"string","noticeType":"public_tender|grant_support|contest|hiring|general","title":"string","organizer":"string","primaryDeadlineKst":"string","primaryDDay":"int","overallUrgency":"string","deadlines":"array","maxKrwAmount":"string","budgets":"array","eligibility":"string[]","exclusions":"string[]","requiredDocuments":"string[]","riskSummary":{...},"riskClauses":"array","tableCount":"int","tables":"array"},"provenance":{...}}',
  input: object({
    content: string(14000, 1),
    format: choice("auto", ...FORMATS),
    referenceDate: { type: "string", minLength: 0, maxLength: 10, pattern: "^(?:20\\d{2}-\\d{2}-\\d{2})?$" }
  }, ["content"]),
  output: object({
    detectedFormat: choice(...FORMATS),
    referenceDate: string(10, 10),
    noticeType: choice("public_tender", "grant_support", "contest", "hiring", "general"),
    title: string(180),
    organizer: string(100),
    submissionChannel: string(120),
    primaryDeadlineKst: string(32),
    primaryDDay: integer(36500, -36500),
    overallUrgency: choice("expired", "critical", "urgent", "soon", "normal", "none"),
    deadlines: array(object({
      label: string(80),
      isoKst: string(32),
      hasExplicitTime: { type: "boolean" },
      kind: choice("submission_deadline", "announcement", "evaluation", "event_start", "other"),
      dDay: integer(36500, -36500),
      urgency: choice("expired", "critical", "urgent", "soon", "normal")
    }), 16),
    maxKrwAmount: string(40),
    vatIncluded: choice("included", "excluded", "unspecified"),
    budgets: array(object({
      category: choice("total_budget", "grant_per_recipient", "prize", "fee_or_deposit", "other"),
      raw: string(60),
      normalizedAmount: string(40),
      currency: choice("KRW", "USD", "USDC", "ETH"),
      context: string(80)
    }), 16),
    eligibility: array(string(180), 12),
    exclusions: array(string(180), 12),
    requiredDocuments: array(string(140), 16),
    riskSummary: object({
      highCount: integer(12),
      mediumCount: integer(12),
      lowCount: integer(12),
      overallRisk: choice("LOW", "MODERATE", "HIGH")
    }),
    riskClauses: array(object({
      code: string(64),
      severity: choice("high", "medium", "low"),
      title: string(120),
      evidence: string(160)
    }), 12),
    tableCount: integer(16),
    tables: array(object({
      headers: array(string(100), 12),
      rowCount: integer(200),
      rows: array(array(string(120), 12), 20)
    }), 4)
  }),
  exampleInput,
  exampleOutput,
  exampleSha256: "2b6ae5f446def6773ec936d17fd9c718111b456d0b26a9e3e52d7000dcfd138d",
  validateInput: validateKrNoticeInput,
  run: analyzeKrNotice
};
