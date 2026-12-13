import type { Endpoint } from "./index.ts";
import { object } from "../schema.ts";
import { string, integer, array, choice, InvalidProductInput } from "./fields.ts";

type Cell = { r:number; c:number; rs:number; cs:number; raw:string; valueType:string };
type SourceCell = { raw:string; r?:number; c?:number; rs?:number; cs?:number };
const formats=["html","markdown","csv","hwpx-xml"];
const bad=(reason:string):never=>{ throw new InvalidProductInput(reason); };

function csv(content:string) {
  const rows:SourceCell[][]=[];
  let row:SourceCell[]=[], field="", quoted=false, closed=false;
  for(let i=0;i<content.length;i++) {
    const ch=content[i];
    if (quoted) {
      if(ch!=='"') field+=ch;
      else if(content[i+1]==='"'){ field+='"'; i++; } else { quoted=false; closed=true; }
    } else if(ch===","){ row.push({raw:field}); field=""; closed=false; }
    else if(ch==="\n" || ch==="\r"){
      if(ch==="\r" && content[i+1]==="\n") i++;
      row.push({raw:field}); rows.push(row); row=[]; field=""; closed=false;
    } else if(ch==='"' && !field && !closed) quoted=true;
    else if(ch==='"' || closed) bad("invalid_csv_quotes");
    else field+=ch;
    if(row.length>32 || rows.length>200) bad("table_limits");
  }
  if(quoted) bad("unterminated_csv");
  if(row.length || field || closed) { row.push({raw:field}); rows.push(row); }
  return [rows];
}

function markdown(content:string) {
  const tables:SourceCell[][][]=[];
  let rows:SourceCell[][]=[];
  for(const line of content.split(/\r?\n/)){
    if(!line.includes("|")) { if(rows.length){ tables.push(rows); rows=[]; } continue; }
    const text=line.trim().replace(/^\|/,"").replace(/(?<!\\)\|$/,"");
    const cells=text.split(/(?<!\\)\|/).map(raw=>({raw:raw.replace(/\\\|/g,"|").trim()}));
    if(!cells.every(c=>/^:?-{3,}:?$/.test(c.raw))) rows.push(cells);
  }
  if(rows.length) tables.push(rows);
  return tables;
}
function decode(text:string) {
  const entities:Record<string,string>={amp:"&",lt:"<",gt:">",quot:'"',apos:"'",nbsp:" "};
  return text.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d{1,7}|#x[\da-f]{1,6});/gi,(all,key:string)=>{
    if(key[0]!=="#") return entities[key.toLowerCase()] ?? all;
    const n=key[1].toLowerCase()==="x"?parseInt(key.slice(2),16):Number(key.slice(1));
    return n>0 && n<=0x10ffff && !(n>=0xd800&&n<=0xdfff)?String.fromCodePoint(n):all;
  });
}
function attr(tag:string,name:string,min:number,max:number) {
  const m=new RegExp("\\s"+name+'\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s/>]+))',"i").exec(tag);
  if(!m) return undefined;
  const value=m[1]??m[2]??m[3];
  if(!/^\d{1,4}$/.test(value) || Number(value)<min || Number(value)>max) bad("invalid_cell_coordinate");
  return Number(value);
}
function markup(content:string,hwpx:boolean) {
  if(/<!DOCTYPE|<!ENTITY/i.test(content)) bad("unsupported_document_declaration");
  const tables:SourceCell[][][]=[];
  let rows:SourceCell[][]|null=null, row:SourceCell[]|null=null, cell:SourceCell|null=null, inText=false;
  const tableName=hwpx?"tbl":"table";
  for(const token of content.matchAll(/<!--[\s\S]*?-->|<[^<>]*>|[^<>]+/g)){
    const t=token[0];
    if(!t.startsWith("<")){ if(cell && (!hwpx || inText)) cell.raw+=decode(t); continue; }
    const m=/^<(\/?)(?:[\w-]+:)?([\w-]+)/.exec(t);
    if(!m) continue;
    const tag=m[2].toLowerCase(), end=!!m[1];
    if(tag===tableName) {
      if(end){ if(!rows || row || cell) bad("invalid_table"); tables.push(rows!); rows=null; }
      else { if(rows || tables.length>=16) bad("nested_or_excess_tables"); rows=[]; }
    } else if(rows && tag==="tr") {
      if(end){ if(!row || cell) bad("invalid_row"); rows.push(row!); row=null; }
      else { if(row) bad("invalid_row"); row=[]; }
    } else if(row && (hwpx?tag==="tc":tag==="td" || tag==="th")) {
      if(end){ if(!cell) bad("invalid_cell"); row.push(cell!); cell=null; inText=false; }
      else { if(cell) bad("invalid_cell"); cell={raw:"",rs:attr(t,"rowspan",1,200),cs:attr(t,"colspan",1,32)}; }
    } else if(cell && hwpx && tag==="celladdr" && !end) {
      cell.r=attr(t,"rowAddr",0,199); cell.c=attr(t,"colAddr",0,31);
    } else if(cell && hwpx && tag==="cellspan" && !end) {
      cell.rs=attr(t,"rowSpan",1,200); cell.cs=attr(t,"colSpan",1,32);
    } else if(cell && hwpx && tag==="t") inText=!end && !t.endsWith("/>");
    else if(cell && ((!hwpx && tag==="br") || (end && tag==="p"))) cell.raw+=" ";
  }
  if(rows || row || cell) bad("incomplete_table");
  return tables;
}

const months=["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];
function dates(text:string) {
  const found:string[]=[];
  function add(y:number,m:number,d:number,h?:string,min?:string,sec?:string,zone?:string) {
    const date=new Date(Date.UTC(y,m-1,d));
    if(date.getUTCFullYear()!==y || date.getUTCMonth()!==m-1 || date.getUTCDate()!==d || Number(h??0)>23 || Number(min??0)>59 || Number(sec??0)>59) return;
    if(zone && /^[+-]/.test(zone) && (+zone.slice(1,3)>23 || +zone.slice(-2)>59)) return;
    const pad=(v:number|string)=>String(v).padStart(2,"0");
    const tz = zone === "KST" ? "+09:00" : zone === "UTC" ? "Z" : zone ?? "";
    found.push(y+"-"+pad(m)+"-"+pad(d)+(h===undefined?"":"T"+pad(h)+":"+pad(min??0)+":"+pad(sec??0)+tz));
  }
  for(const m of text.matchAll(/\b(20\d{2})\s*(?:년\s*|[-/.])(\d{1,2})\s*(?:월\s*|[-/.])(\d{1,2})(?:\s*일)?(?:[ T]+(\d{1,2})(?::|시\s*)(\d{1,2})?(?:분)?(?::(\d{2}))?(?:\s*(Z|UTC|KST|[+-]\d{2}:\d{2}))?)?/g)) add(+m[1],+m[2],+m[3],m[4],m[5],m[6],m[7]);
  for(const m of text.matchAll(/\b(Jan\w*|Feb\w*|Mar\w*|Apr\w*|May|Jun\w*|Jul\w*|Aug\w*|Sep\w*|Oct\w*|Nov\w*|Dec\w*)\s+(\d{1,2}),?\s+(20\d{2})(?:\s+(\d{1,2}):(\d{2}))?/gi)) add(+m[3],months.indexOf(m[1].slice(0,3).toLowerCase())+1,+m[2],m[4],m[5]);
  return found;
}
// Move the decimal point in the source digits, including values beyond JS integer precision.
function scaleWon(amount: string, places: number) {
  const sign = amount.startsWith("-") ? "-" : "";
  const [whole, fraction = ""] = amount.replace(/^[+-]/, "").replaceAll(",", "").split(".");
  const integer = (whole + fraction.padEnd(places, "0").slice(0, places)).replace(/^0+(?=\d)/, "");
  const remainder = fraction.slice(places).replace(/0+$/, "");
  if (integer === "0" && !remainder) return "0";
  return sign + integer + (remainder ? "." + remainder : "");
}

function amounts(text:string) {
  const found:string[]=[];
  if (!/USDC|USD|ETH|KRW|원|\u20a9|\$/i.test(text)) return found;
  const n="(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\\.[0-9]+)?";
  const scaled = "(?<![0-9.,])(?:(?:\\bKRW|\u20a9)\\s*)?(?<won>[+-]?" + n + ")\\s*(?<unit>만|억)\\s*원";
  const prefix = "(?<prefix>\\b(?:USDC|USD|ETH|KRW)|[$\u20a9])\\s*(?<after>" + n + ")";
  const suffix = "(?<![0-9.,])(?<before>" + n + ")\\s*(?<suffix>USDC\\b|USD\\b|ETH\\b|KRW\\b|원)";
  for (const match of text.matchAll(new RegExp([scaled, prefix, suffix].join("|"), "gi"))) {
    const g = match.groups!;
    if (g.won !== undefined) {
      found.push(scaleWon(g.won, g.unit === "억" ? 8 : 4) + " KRW");
      continue;
    }
    let currency = (g.prefix ?? g.suffix).toUpperCase();
    if (currency === "$") currency = "USD";
    if (currency === "\u20a9" || currency === "원") currency = "KRW";
    found.push((g.after ?? g.before).replaceAll(",", "") + " " + currency);
  }
  return found;
}

export function validateTableInput(input:Record<string,unknown>) {
  const hasContent = typeof input.content === "string" && input.content.length > 0;
  const hasText = typeof input.text === "string" && input.text.length > 0;
  if (!hasContent && !hasText) bad("missing_content_or_text");
  if (hasContent && hasText) bad("ambiguous_content_and_text");
}

export function parseTable(input:Record<string,unknown>) {
  validateTableInput(input);
  const content=String(input.content ?? input.text), requested=typeof input.format==="string"?input.format:"auto";
  const detectedFormat=requested!=="auto"?requested:/<(?:[\w-]+:)?tbl\b/i.test(content)?"hwpx-xml":
    /<table\b/i.test(content)?"html":content.includes("|")?"markdown":"csv";
  if (requested==="auto" && detectedFormat==="csv" && !/[,\n\r]/.test(content)) bad("expected_table");
  const tables=detectedFormat==="csv"?csv(content):detectedFormat==="markdown"?markdown(content):markup(content,detectedFormat==="hwpx-xml");
  if(!tables.length || tables.length>16) bad("expected_table");
  const cells:Cell[]=[], headers:string[]=[], deadlines=new Set<string>(), money=new Set<string>();
  let rowCount=0;
  for(const table of tables){
    const occupied=Array<number>(32).fill(0), labels=Array<string>(32).fill("");
    let height=0;
    table.forEach((row,index)=>{
      let next=0;
      const isDeadline=/마감|기한|deadline|closing date|due date/i.test(row.map(v=>v.raw).join(" "));
      for(const v of row){
        const r=v.r??index, rs=v.rs??1, cs=v.cs??1;
        while(next<32 && occupied[next]>r) next++;
        const c=v.c??next;
        if(c+cs>32 || r+rs+rowCount>200 || cells.length>=400) bad("table_limits");
        for(let col=c;col<c+cs;col++){
          if(occupied[col]>r) bad("overlapping_cells");
          occupied[col]=r+rs;
        }
        const raw=v.raw.trim(), ds=dates(raw), am=amounts(raw);
        if(index===0) for(let col=c;col<c+cs;col++) labels[col]=raw;
        if(isDeadline || /마감|기한|deadline|closing date|due date/i.test(labels[c])) for(const d of ds) deadlines.add(d);
        for(const a of am) money.add(a);
        cells.push({ r:rowCount+r,c,rs,cs,raw,valueType:am.length?"amount":ds.length?"date":/^-?\d+(\.\d+)?$/.test(raw)?"number":"text" });
        height=Math.max(height,r+rs); next=c+cs;
      }
    });
    if(!headers.length) {
      while(labels.length && !labels[labels.length-1]) labels.pop();
      headers.push(...labels);
    }
    rowCount+=height;
  }
  if(!cells.length || deadlines.size>32 || money.size>32) bad("table_limits");
  return { detectedFormat,tableCount:tables.length,headers,rowCount,cellCount:cells.length,cells,
    extractedDeadlines:[...deadlines],extractedAmounts:[...money] };
}
const exampleInput={ text:"Deadline,Amount\n2026-12-15,10 USD" };
export const tableDeadline:Endpoint={
  path:"/v1/parse/table-deadline-json",method:"POST",name:"Table, HWPX & deadline JSON extractor",priceMicro:"5000",
  description:"Use when an agent must convert messy CSV, Markdown, HTML, or Korean HWPX-XML tables into deterministic typed JSON with merged-cell coordinates (rowspan/colspan), normalized ISO-8601 deadlines, and exact currency amounts (USD/USDC/ETH/KRW including 만원/억원). Times preserve local wall time.",
  version:"ql-table-2026.12.1",source:"local:quiet-ledger/table-parser",
  tags:["x402","table-parser","hwpx","deadlines","json-extraction"],
  examples:[
    "Extract merged-cell coordinates, ISO-8601 submission deadlines, and KRW/USD amounts from an HTML or Korean HWPX-XML notice table.",
    "Convert a Markdown or CSV schedule table into validated typed JSON cells with normalized deadlines and amounts."
  ],
  inputSummary:'{"text":"string (1..14000, minimal 1-field alias for content; format defaults to auto)"} or {"content":"string (1..14000)","format":"auto|html|markdown|csv|hwpx-xml (optional)"}',
  outputSummary:'{"data":{"detectedFormat":"string","tableCount":"int","headers":"string[]","rowCount":"int","cellCount":"int","cells":"[{r,c,rs,cs,raw,valueType}]","extractedDeadlines":"string[]","extractedAmounts":"string[]"},"provenance":{"source","fetched_at","block_or_version","sha256"}}',
  input:object({text:string(14000,1),content:string(14000,1),format:choice("auto",...formats)},[]),
  output:object({detectedFormat:choice(...formats),tableCount:integer(16),headers:array(string(14000),32),rowCount:integer(200),cellCount:integer(400),
    cells:array(object({r:integer(199),c:integer(31),rs:integer(200,1),cs:integer(32,1),raw:string(14000),valueType:choice("text","date","amount","number")}),400),
    extractedDeadlines:array(string(32),32),extractedAmounts:array(string(14000),32)}),
  validateInput:validateTableInput,
  exampleInput,exampleOutput:parseTable(exampleInput),exampleSha256:"5bf8a82f1638729a8a3754c7847b2b76023f3dc1735d74b6fe91920e4c004067", run:parseTable
};
