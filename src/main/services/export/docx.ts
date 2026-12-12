import { Buffer } from "node:buffer";

import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  ImageRun,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type ITableBordersOptions,
} from "docx";
import { lexer, type Token, type Tokens } from "marked";

/**
 * Word（`.docx`）生成：Markdown → docx 元素。
 *
 * 用 `marked` 的 lexer 拿 token，再映射到 `docx` 的 Paragraph / Table / ImageRun。
 * 覆盖简历与报告最常见的结构：标题、段落、粗体 / 斜体、行内代码、链接、有序 /
 * 无序列表、引用、代码块、分隔线、表格、正文图片。
 *
 * 排版按中文文档习惯：A4、四边 1cm、正文 11pt、1.5 倍行距，中文字体显式写
 * Microsoft YaHei（Windows 缺失时会回退，但不会把段落打成宋体错位）。
 */

/** A4（twips）：21cm × 29.7cm。 */
const PAGE_WIDTH = 11_906;
const PAGE_HEIGHT = 16_838;
/** 页边距 1cm。 */
const MARGIN = 567;
/** 正文可用宽度（像素，96dpi）：给图片缩放用。 */
const CONTENT_WIDTH_PX = 600;

const BODY_FONT = "Microsoft YaHei";
const MONO_FONT = "Consolas";

const TABLE_BORDERS: ITableBordersOptions = {
  top: { style: BorderStyle.SINGLE, size: 4, color: "D0D0D0" },
  bottom: { style: BorderStyle.SINGLE, size: 4, color: "D0D0D0" },
  left: { style: BorderStyle.SINGLE, size: 4, color: "D0D0D0" },
  right: { style: BorderStyle.SINGLE, size: 4, color: "D0D0D0" },
  insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: "D0D0D0" },
  insideVertical: { style: BorderStyle.SINGLE, size: 4, color: "D0D0D0" },
};

export interface DocxImage {
  /** 图片格式（只收 png / jpg）。 */
  type: "png" | "jpg";
  data: Buffer;
}

/** `buildDocx` 的入参：图片按 Markdown 里的 href（如 `upload/a.png`）取。 */
export interface DocxOptions {
  title?: string;
  images?: Record<string, DocxImage>;
}

export async function buildDocx(markdown: string, options: DocxOptions = {}): Promise<Buffer> {
  if (markdown.trim() === "") throw new Error("内容是空的，没有可导出的东西。");
  const tokens = lexer(markdown);
  const ctx: RenderContext = { images: options.images ?? {} };
  const children: (Paragraph | Table)[] = [];

  const first = tokens[0];
  if (options.title !== undefined && options.title.trim() !== "" && first?.type !== "heading") {
    children.push(
      new Paragraph({
        heading: HeadingLevel.TITLE,
        spacing: { after: 240 },
        children: [new TextRun({ text: options.title.trim(), font: BODY_FONT })],
      }),
    );
  }
  for (const token of tokens) children.push(...blockToken(token, ctx, 0));

  const doc = new Document({
    creator: "GoodJob",
    title: options.title ?? "GoodJob 导出",
    styles: {
      default: {
        document: {
          run: { font: BODY_FONT, size: 22 },
          paragraph: { spacing: { line: 360, after: 120 } },
        },
        // 标题也显式指定中文字体：Word 默认标题是 Calibri Light，中文会回退成宋体。
        title: { run: { font: BODY_FONT, size: 36, bold: true, color: "222222" } },
        heading1: { run: { font: BODY_FONT, size: 32, bold: true, color: "222222" } },
        heading2: { run: { font: BODY_FONT, size: 28, bold: true, color: "222222" } },
        heading3: { run: { font: BODY_FONT, size: 24, bold: true } },
        heading4: { run: { font: BODY_FONT, size: 22, bold: true } },
      },
    },
    numbering: {
      config: [
        {
          reference: "ordered",
          levels: [0, 1, 2, 3, 4].map((level) => ({
            level,
            format: "decimal",
            text: `%${level + 1}.`,
            alignment: AlignmentType.LEFT,
          })),
        },
      ],
    },
    sections: [
      {
        properties: {
          page: {
            size: { width: PAGE_WIDTH, height: PAGE_HEIGHT },
            margin: { top: MARGIN, right: MARGIN, bottom: MARGIN, left: MARGIN },
          },
        },
        children,
      },
    ],
  });

  return Packer.toBuffer(doc);
}

interface RenderContext {
  images: Record<string, DocxImage>;
}

/** 把 Markdown 的 href 归一成图片表的 key（去掉前导 `./`）。 */
function imageKey(href: string): string {
  return href.replace(/^\.\//, "");
}

/* ———————————————— 块级 ———————————————— */

function blockToken(token: Token, ctx: RenderContext, depth: number): (Paragraph | Table)[] {
  switch (token.type) {
    case "heading": {
      const heading = token as Tokens.Heading;
      return [
        new Paragraph({
          heading: HEADINGS[Math.min(heading.depth, 6) - 1] ?? HeadingLevel.HEADING_6,
          spacing: { before: 240, after: 120 },
          children: inlineRuns(heading.tokens, ctx),
        }),
      ];
    }
    case "paragraph": {
      const paragraph = token as Tokens.Paragraph;
      return [new Paragraph({ children: inlineRuns(paragraph.tokens, ctx) })];
    }
    case "text": {
      const text = token as Tokens.Text;
      return [new Paragraph({ children: inlineRuns(text.tokens ?? [text], ctx) })];
    }
    case "list": {
      const list = token as Tokens.List;
      return list.items.flatMap((item) =>
        item.tokens.flatMap((child) =>
          child.type === "list"
            ? blockToken(child, ctx, depth + 1)
            : [listItemParagraph(child, ctx, depth, list.ordered)],
        ),
      );
    }
    case "blockquote": {
      const quote = token as Tokens.Blockquote;
      const border = {
        left: { style: BorderStyle.SINGLE, size: 12, color: "BFBFBF", space: 12 },
      } as const;
      const paragraphs = quote.tokens.flatMap((child) =>
        child.type === "paragraph"
          ? [
              new Paragraph({
                indent: { left: 420 },
                border,
                children: inlineRuns((child as Tokens.Paragraph).tokens, ctx, {
                  color: "666666",
                }),
              }),
            ]
          : blockToken(child, ctx, depth),
      );
      return paragraphs.length > 0
        ? paragraphs
        : [
            new Paragraph({
              indent: { left: 420 },
              border,
              children: inlineRuns(quote.tokens, ctx, { color: "666666" }),
            }),
          ];
    }
    case "code": {
      const code = token as Tokens.Code;
      return [
        new Paragraph({
          spacing: { before: 120, after: 120, line: 260 },
          shading: { type: "clear", fill: "F4F4F4" },
          children: [
            new TextRun({ text: code.text, font: MONO_FONT, size: 18, color: "333333" }),
          ],
        }),
      ];
    }
    case "table": {
      return [tableToken(token as Tokens.Table, ctx)];
    }
    case "hr": {
      return [
        new Paragraph({
          border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "D0D0D0" } },
          children: [new TextRun({ text: "" })],
        }),
      ];
    }
    case "space":
      return [];
    case "html": {
      const raw = (token as Tokens.HTML).text.replace(/<[^>]+>/g, "").trim();
      return raw === "" ? [] : [new Paragraph({ children: [new TextRun(raw)] })];
    }
    default: {
      // 未知块级 token 退化成它自己的 raw 文本，别整段丢掉。
      const raw = (token as Tokens.Generic).raw;
      return typeof raw === "string" && raw.trim() !== ""
        ? [new Paragraph({ children: [new TextRun(raw)] })]
        : [];
    }
  }
}

const HEADINGS = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
] as const;

function listItemParagraph(
  token: Token,
  ctx: RenderContext,
  depth: number,
  ordered: boolean,
): Paragraph {
  const tokens =
    token.type === "text" ? (token as Tokens.Text).tokens ?? [token] : [token];
  return new Paragraph({
    ...(ordered
      ? { numbering: { reference: "ordered", level: Math.min(depth, 4) } }
      : { bullet: { level: Math.min(depth, 4) } }),
    children:
      tokens.length === 1 && tokens[0]?.type === "text"
        ? inlineRuns([tokens[0] as Tokens.Text], ctx)
        : inlineRuns(tokens, ctx),
  });
}

function tableToken(token: Tokens.Table, ctx: RenderContext): Table {
  const header = new TableRow({
    tableHeader: true,
    children: token.header.map(
      (cell) =>
        new TableCell({
          shading: { type: "clear", fill: "EFEFEF" },
          margins: { top: 60, bottom: 60, left: 100, right: 100 },
          children: [
            new Paragraph({ children: inlineRuns(cell.tokens, ctx, { bold: true }) }),
          ],
        }),
    ),
  });
  const rows = token.rows.map(
    (row) =>
      new TableRow({
        children: row.map(
          (cell) =>
            new TableCell({
              margins: { top: 60, bottom: 60, left: 100, right: 100 },
              children: [new Paragraph({ children: inlineRuns(cell.tokens, ctx) })],
            }),
        ),
      }),
  );
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: TABLE_BORDERS,
    rows: [header, ...rows],
  });
}

/* ———————————————— 行内 ———————————————— */

interface RunStyle {
  bold?: boolean;
  italics?: boolean;
  strike?: boolean;
  color?: string;
}

function inlineRuns(
  tokens: readonly Token[] | undefined,
  ctx: RenderContext,
  style: RunStyle = {},
): (TextRun | ImageRun)[] {
  if (tokens === undefined) return [];
  const runs: (TextRun | ImageRun)[] = [];
  for (const token of tokens) runs.push(...inlineToken(token, ctx, style));
  return runs;
}

function inlineToken(
  token: Token,
  ctx: RenderContext,
  style: RunStyle,
): (TextRun | ImageRun)[] {
  switch (token.type) {
    case "text": {
      const text = token as Tokens.Text;
      if (text.tokens !== undefined && text.tokens.length > 0) {
        return inlineRuns(text.tokens, ctx, style);
      }
      return text.text === "" ? [] : [run(text.text, style)];
    }
    case "escape":
      return [run((token as Tokens.Escape).text, style)];
    case "strong":
      return inlineRuns((token as Tokens.Strong).tokens, ctx, { ...style, bold: true });
    case "em":
      return inlineRuns((token as Tokens.Em).tokens, ctx, { ...style, italics: true });
    case "del":
      return inlineRuns((token as Tokens.Del).tokens, ctx, { ...style, strike: true });
    case "codespan": {
      const code = token as Tokens.Codespan;
      return [
        new TextRun({
          text: code.text,
          font: MONO_FONT,
          color: style.color ?? "B31D28",
          bold: style.bold,
          italics: style.italics,
          size: 20,
        }),
      ];
    }
    case "link": {
      const link = token as Tokens.Link;
      const label = inlineRuns(link.tokens, ctx, { ...style, color: "1A0DAB" });
      const plain = link.tokens.map((item) => ("text" in item ? item.text : "")).join("");
      if (link.href !== "" && link.href !== plain) {
        label.push(run(` (${link.href})`, { ...style, color: "1A0DAB" }));
      }
      return label;
    }
    case "image": {
      const image = token as Tokens.Image;
      const picture = imageRun(image.href, ctx);
      return picture === null ? [run(image.text || image.href, style)] : [picture];
    }
    case "br":
      return [new TextRun({ text: "", break: 1 })];
    case "html": {
      const raw = (token as Tokens.HTML).text.replace(/<[^>]+>/g, "");
      return raw === "" ? [] : [run(raw, style)];
    }
    default: {
      const raw = (token as Tokens.Generic).raw;
      return typeof raw === "string" && raw !== "" ? [run(raw, style)] : [];
    }
  }
}

function run(text: string, style: RunStyle): TextRun {
  return new TextRun({
    text,
    bold: style.bold,
    italics: style.italics,
    strike: style.strike,
    color: style.color,
  });
}

/* ———————————————— 图片 ———————————————— */

function imageRun(href: string, ctx: RenderContext): ImageRun | null {
  const image = ctx.images[imageKey(href)];
  if (image === undefined) return null;
  const size = imageSize(image);
  return new ImageRun({
    type: image.type,
    data: image.data,
    transformation: size,
  });
}

/** 图片显示尺寸：按 96dpi 的自然尺寸缩到正文宽度以内；解不出来就用 4:3。 */
function imageSize(image: DocxImage): { width: number; height: number } {
  const natural = intrinsicSize(image);
  if (natural === null) return { width: 480, height: 320 };
  const width = Math.min(natural.width, CONTENT_WIDTH_PX);
  const height = Math.max(1, Math.round((natural.height * width) / natural.width));
  return { width, height };
}

function intrinsicSize(image: DocxImage): { width: number; height: number } | null {
  const bytes = image.data;
  if (image.type === "png") {
    if (bytes.length < 24) return null;
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  // JPEG：扫 SOFn 段拿宽高。
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1] ?? 0;
    const length = bytes.readUInt16BE(offset + 2);
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      return { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) };
    }
    offset += 2 + length;
  }
  return null;
}
