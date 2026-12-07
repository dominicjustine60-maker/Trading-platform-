import zlib from "zlib";

const FORMULA_START = ["=", "+", "-", "@", "\t", "\r"];

export function safeCell(v: unknown): unknown {
  if (typeof v === "string" && FORMULA_START.some((p) => v.startsWith(p))) {
    return "'" + v;
  }
  return v;
}

export function fmtDuration(sec: number | null): string {
  if (sec === null || sec === undefined) return "";
  const s = Math.max(0, Math.trunc(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

export const TRADE_COLUMNS: [string, string][] = [
  ["Account", "account_name"],
  ["Broker", "broker_name"],
  ["Ticket", "ticket"],
  ["Symbol", "symbol"],
  ["Type", "side"],
  ["Lots", "volume"],
  ["Entry price", "open_price"],
  ["Exit price", "close_price"],
  ["Stop loss", "sl"],
  ["Take profit", "tp"],
  ["Opened", "open_time"],
  ["Closed", "close_time"],
  ["Duration", "duration"],
  ["Gross P/L", "gross_profit"],
  ["Commission", "commission"],
  ["Swap", "swap"],
  ["Net P/L", "net_profit"],
  ["Magic", "magic"],
  ["Comment", "comment"],
  ["Status", "status"],
];

function csvEscape(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = String(safeCell(v));
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCsv(header: string[], rows: unknown[][]): Buffer {
  const lines = [header.map(csvEscape).join(",")];
  for (const row of rows) {
    lines.push(row.map(csvEscape).join(","));
  }
  return Buffer.from("\ufeff" + lines.join("\r\n") + "\r\n", "utf8");
}

export function tradesCsv(rows: Record<string, unknown>[]): Buffer {
  return toCsv(
    TRADE_COLUMNS.map(([label]) => label),
    rows.map((r) => TRADE_COLUMNS.map(([, key]) => r[key]))
  );
}

// ---------- Minimal OOXML (.xlsx) builder using Node zlib ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries: { name: string; data: Buffer }[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, "utf8");
    const crc = crc32(e.data);
    const compressed = zlib.deflateRawSync(e.data);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x5421, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x5421, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(e.data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    localParts.push(local, compressed);
    centralParts.push(central);
    offset += local.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function xmlEsc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function colRef(colIdx0: number): string {
  let n = colIdx0 + 1;
  let out = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function sheetXml(header: string[], rows: unknown[][]): string {
  const all = [header, ...rows.map((r) => r.map(safeCell))];
  const rowXml: string[] = [];
  for (let r = 0; r < all.length; r++) {
    const cells: string[] = [];
    for (let c = 0; c < all[r].length; c++) {
      const val = all[r][c];
      if (val === null || val === undefined || val === "") continue;
      const ref = `${colRef(c)}${r + 1}`;
      const style = r === 0 ? ' s="1"' : "";
      if (typeof val === "number" && Number.isFinite(val)) {
        cells.push(`<c r="${ref}"${style}><v>${val}</v></c>`);
      } else {
        cells.push(`<c r="${ref}" t="inlineStr"${style}><is><t>${xmlEsc(String(val))}</t></is></c>`);
      }
    }
    rowXml.push(`<row r="${r + 1}">${cells.join("")}</row>`);
  }
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetData>${rowXml.join("")}</sheetData>` +
    "</worksheet>"
  );
}

export function buildXlsx(sheets: { name: string; header: string[]; rows: unknown[][] }[]): Buffer {
  const entries: { name: string; data: Buffer }[] = [];
  const overrides = sheets
    .map(
      (_, idx) =>
        `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join("");
  entries.push({
    name: "[Content_Types].xml",
    data: Buffer.from(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        overrides +
        "</Types>",
      "utf8"
    ),
  });
  entries.push({
    name: "_rels/.rels",
    data: Buffer.from(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        "</Relationships>",
      "utf8"
    ),
  });
  const sheetTags = sheets
    .map((s, idx) => `<sheet name="${xmlEsc(s.name.slice(0, 31))}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`)
    .join("");
  entries.push({
    name: "xl/workbook.xml",
    data: Buffer.from(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        `<sheets>${sheetTags}</sheets></workbook>`,
      "utf8"
    ),
  });
  const relTags = sheets
    .map(
      (_, idx) =>
        `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`
    )
    .join("");
  entries.push({
    name: "xl/_rels/workbook.xml.rels",
    data: Buffer.from(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        relTags +
        `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
        "</Relationships>",
      "utf8"
    ),
  });
  entries.push({
    name: "xl/styles.xml",
    data: Buffer.from(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts>' +
        '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF0B1220"/></patternFill></fill></fills>' +
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
        '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs>' +
        "</styleSheet>",
      "utf8"
    ),
  });
  sheets.forEach((s, idx) => {
    entries.push({
      name: `xl/worksheets/sheet${idx + 1}.xml`,
      data: Buffer.from(sheetXml(s.header, s.rows), "utf8"),
    });
  });
  return buildZip(entries);
}

// ---------- Minimal multi-page PDF-1.4 builder using built-in Type1 Helvetica ----------
function pdfEsc(s: string): string {
  return s
    .replace(/[^\x20-\x7e]/g, "?")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

export interface PdfBlock {
  type: "heading" | "text" | "table";
  text?: string;
  header?: string[];
  rows?: (string | number | null | undefined)[][];
  widths?: number[];
}

export function buildPdf(title: string, subtitle: string, blocks: PdfBlock[], wide = false): Buffer {
  const pageW = wide ? 842 : 595;
  const pageH = wide ? 595 : 842;
  const margin = 32;
  const lineH = 14;

  const pages: string[][] = [[]];
  let y = pageH - margin;

  const pushCmd = (cmd: string) => {
    pages[pages.length - 1].push(cmd);
  };
  const newPage = () => {
    pages.push([]);
    y = pageH - margin;
  };
  const ensure = (h: number) => {
    if (y - h < margin) newPage();
  };

  // Title & subtitle
  pushCmd(`BT /F2 16 Tf 0.04 0.07 0.13 rg ${margin} ${y} Td (${pdfEsc(title)}) Tj ET`);
  y -= 18;
  pushCmd(`BT /F1 9 Tf 0.35 0.41 0.51 rg ${margin} ${y} Td (${pdfEsc(subtitle)}) Tj ET`);
  y -= 18;

  for (const b of blocks) {
    if (b.type === "heading") {
      ensure(24);
      y -= 6;
      pushCmd(`BT /F2 11 Tf 0.04 0.07 0.13 rg ${margin} ${y} Td (${pdfEsc(b.text ?? "")}) Tj ET`);
      y -= 16;
    } else if (b.type === "text") {
      ensure(16);
      pushCmd(`BT /F1 8.5 Tf 0.35 0.41 0.51 rg ${margin} ${y} Td (${pdfEsc(b.text ?? "")}) Tj ET`);
      y -= 14;
    } else if (b.type === "table" && b.header && b.rows) {
      const widths = b.widths ?? b.header.map(() => Math.floor((pageW - margin * 2) / b.header!.length));
      const drawRow = (cols: (string | number | null | undefined)[], isHeader: boolean, rowIdx: number) => {
        if (isHeader) {
          pushCmd(`0.04 0.07 0.13 rg ${margin} ${y - 10} ${widths.reduce((a, c) => a + c, 0)} ${lineH} re f`);
        } else if (rowIdx % 2 === 1) {
          pushCmd(`0.95 0.96 0.98 rg ${margin} ${y - 10} ${widths.reduce((a, c) => a + c, 0)} ${lineH} re f`);
        }
        let x = margin + 3;
        cols.forEach((cell, idx) => {
          const w = widths[idx] ?? 60;
          const maxChars = Math.max(3, Math.floor((w - 6) / 4.3));
          const raw = cell === null || cell === undefined ? "" : String(cell);
          const clipped = raw.length > maxChars ? raw.slice(0, maxChars - 1) + "~" : raw;
          if (isHeader) {
            pushCmd(`BT /F2 7.5 Tf 1 1 1 rg ${x} ${y - 6} Td (${pdfEsc(clipped)}) Tj ET`);
          } else {
            pushCmd(`BT /F1 7.5 Tf 0.10 0.14 0.20 rg ${x} ${y - 6} Td (${pdfEsc(clipped)}) Tj ET`);
          }
          x += w;
        });
        y -= lineH;
      };

      ensure(lineH * 2);
      drawRow(b.header, true, 0);
      b.rows.forEach((r, idx) => {
        if (y - lineH < margin) {
          newPage();
          drawRow(b.header!, true, 0);
        }
        drawRow(r, false, idx);
      });
      y -= 6;
    }
  }

  const objects: string[] = [];
  // 1: Catalog, 2: Pages, 3: F1 Helvetica, 4: F2 Helvetica-Bold, then per-page [Page, Contents]
  objects.push("1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj");
  const pageObjNums: number[] = [];
  for (let i = 0; i < pages.length; i++) pageObjNums.push(5 + i * 2);
  objects.push(`2 0 obj << /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(" ")}] /Count ${pages.length} >> endobj`);
  objects.push("3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj");
  objects.push("4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >> endobj");

  pages.forEach((cmds, idx) => {
    const pageId = 5 + idx * 2;
    const contentId = pageId + 1;
    const stream = cmds.join("\n");
    objects.push(
      `${pageId} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >> endobj`
    );
    objects.push(
      `${contentId} 0 obj << /Length ${Buffer.byteLength(stream, "latin1")} >> stream\n${stream}\nendstream endobj`
    );
  });

  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n", "latin1")];
  const offsets: number[] = [0];
  let cursor = chunks[0].length;
  for (const obj of objects) {
    offsets.push(cursor);
    const b = Buffer.from(obj + "\n", "latin1");
    chunks.push(b);
    cursor += b.length;
  }
  const xrefPos = cursor;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f `];
  for (let i = 1; i <= objects.length; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, "0")} 00000 n `);
  }
  xrefLines.push(`trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);
  chunks.push(Buffer.from(xrefLines.join("\n"), "latin1"));
  return Buffer.concat(chunks);
}
