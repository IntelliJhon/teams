import { jsPDF } from "jspdf";
import { OrderHeader, ProductImage, ProductLineItem } from "@/types";
import { buildOrderSummary, groupNamesBySize, PrintSide, ProductSummary } from "@/lib/orderSummary";
import { isPdfFile, pdfPreviewUrl } from "@/lib/fileHelpers";

interface GeneratePdfProps {
  customer: OrderHeader;
  items: ProductLineItem[];
  /** Site address for app pictures (/collars/…) when the PDF is made on the server */
  baseUrl?: string;
}

/**
 * Safely resolves an image URL or thumbnail to a base64 Data URL for jsPDF embedding
 */
async function resolveImageDataUrl(img: { url: string; thumbnail?: string }, baseUrl = ""): Promise<string | null> {
  if (img.thumbnail && img.thumbnail.startsWith("data:")) {
    return img.thumbnail;
  }
  if (!img.url) return null;
  if (img.url.startsWith("data:")) return img.url;
  // App pictures like /collars/collar1.png need the site address
  if (img.url.startsWith("/")) {
    const origin = typeof window !== "undefined" ? window.location.origin : baseUrl;
    if (!origin) return null;
    img = { ...img, url: `${origin.replace(/\/+$/, "")}${img.url}` };
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    const res = await fetch(img.url, { signal: controller.signal });
    clearTimeout(timeout);
    if (!res.ok) return null;

    if (typeof window !== "undefined") {
      const blob = await res.blob();
      return new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve((reader.result as string) || "");
        reader.onerror = () => resolve("");
        reader.readAsDataURL(blob);
      });
    } else {
      const buf = Buffer.from(await res.arrayBuffer());
      const mime = res.headers.get("content-type") || "image/jpeg";
      return `data:${mime};base64,${buf.toString("base64")}`;
    }
  } catch {
    return null;
  }
}

// Official company name and address (printed at the top of the order form)
export const COMPANY_NAME = "JRJ COTTONS INTERNATIONAL (P) LTD.";
export const COMPANY_ADDRESS = "17/67, Areeckal Jn., Karukutty, Angamaly - Ernakulam, Kerala, 683576";

// A4 portrait, millimetres
const PAGE_H = 297;
const LEFT = 14;
const RIGHT = 196;
const WIDTH = RIGHT - LEFT;
const BOTTOM_LIMIT = 280; // keep room for the page number line

type RGB = [number, number, number];
const GREY_FILL: RGB = [229, 231, 235];
const DARK_FILL: RGB = [34, 34, 34];

/**
 * Builds the ICE FASHIONS order form from what the customer actually selected:
 * one section per product (specifications, sizes, name list, printing with photos,
 * attached files), flowing onto as many pages as needed.
 */
export async function generateIceFashionsPdf({ customer, items, baseUrl }: GeneratePdfProps): Promise<jsPDF> {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const summary = buildOrderSummary(customer, items);
  // Order number given at submit (00001…); a draft PDF before submitting has none yet
  const orderNumber = customer.orderNo || `IF-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;

  // Photos are fetched up front, in parallel
  const allImages: ProductImage[] = summary.products.flatMap((p) => [
    ...(p.front?.images ?? []),
    ...(p.back?.images ?? []),
    ...(p.goalKeeper?.images ?? []),
  ]);
  const resolved = new Map<ProductImage, string | null>();
  // Option pictures (collar) by URL
  const specImages = new Map<string, string | null>();
  const specUrls = [...new Set(summary.products.flatMap((p) => p.specs.map((s) => s.imageUrl).filter(Boolean)))] as string[];
  await Promise.all([
    // PDFs: page 1 as a JPG when Cloudinary hosts it, otherwise a "PDF" tile
    ...allImages.map(async (img) =>
      resolved.set(
        img,
        isPdfFile(img)
          ? pdfPreviewUrl(img.url)
            ? await resolveImageDataUrl({ url: pdfPreviewUrl(img.url) })
            : null
          : await resolveImageDataUrl(img)
      )
    ),
    ...specUrls.map(async (url) => specImages.set(url, await resolveImageDataUrl({ url }, baseUrl))),
  ]);

  let y = 0;

  const setFont = (style: "normal" | "bold", size: number, color: RGB = [0, 0, 0]) => {
    doc.setFont("helvetica", style);
    doc.setFontSize(size);
    doc.setTextColor(color[0], color[1], color[2]);
  };

  const cell = (x: number, top: number, w: number, h: number, fill?: RGB) => {
    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(0.25);
    if (fill) {
      doc.setFillColor(fill[0], fill[1], fill[2]);
      doc.rect(x, top, w, h, "FD");
    } else {
      doc.rect(x, top, w, h);
    }
  };

  const drawFirstHeader = () => {
    setFont("bold", 17);
    doc.text(COMPANY_NAME, 105, 13, { align: "center" });
    setFont("normal", 8.5);
    doc.text(`${COMPANY_ADDRESS} | Mob: 8086863111`, 105, 19, { align: "center" });

    // No. & Date bar
    cell(LEFT, 23, WIDTH, 8);
    doc.line(105, 23, 105, 31);
    setFont("bold", 9);
    doc.text(`No: ${orderNumber}`, LEFT + 4, 28.5);
    doc.text(`Date: ${summary.date}`, 109, 28.5);
    doc.setFillColor(...DARK_FILL);
    doc.rect(RIGHT - 30, 23, 30, 8, "F");
    setFont("bold", 8, [255, 255, 255]);
    doc.text("ORDER FORM", RIGHT - 15, 28.3, { align: "center" });

    // Customer details, then From (and branch / marketing when picked)
    let lineY = 37;
    const labelled = (label: string, text: string, maxLines: number) => {
      setFont("bold", 12);
      doc.text(label, LEFT, lineY);
      setFont("normal", 12);
      const lines = (doc.splitTextToSize(text || "—", WIDTH - 30) as string[]).slice(0, maxLines);
      doc.text(lines, LEFT + 30, lineY);
      lineY += lines.length * 5.4 + 1.8;
    };
    labelled(
      "CUSTOMER:",
      [
        summary.customerName || "—",
        summary.customerPhone ? `(${summary.customerPhone})` : "",
        summary.customerAddress ? `- ${summary.customerAddress}` : "",
      ]
        .filter(Boolean)
        .join(" "),
      2
    );
    labelled("FROM:", summary.fromName, 1);
    const extra = [
      summary.branch ? `Branch: ${summary.branch}` : "",
      summary.marketingPerson ? `Marketing: ${summary.marketingPerson}` : "",
    ]
      .filter(Boolean)
      .join("   ·   ");
    if (extra) {
      setFont("normal", 8, [80, 80, 80]);
      doc.text(extra, LEFT, lineY);
      doc.setTextColor(0, 0, 0);
      lineY += 4.5;
    }
    y = lineY + 0.5;
  };

  const drawContinuedHeader = () => {
    setFont("bold", 11);
    doc.text(COMPANY_NAME, LEFT, 12);
    setFont("normal", 8, [90, 90, 90]);
    doc.text(`Order ${orderNumber} · ${summary.customerName || ""} (continued)`, RIGHT, 12, { align: "right" });
    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(0.4);
    doc.line(LEFT, 14.5, RIGHT, 14.5);
    y = 19;
  };

  /** Starts a new page when the next block of height h won't fit */
  const ensure = (h: number) => {
    if (y + h > BOTTOM_LIMIT) {
      doc.addPage();
      drawContinuedHeader();
    }
  };

  const sectionLabel = (text: string, x = LEFT, w = WIDTH) => {
    cell(x, y, w, 7.4, GREY_FILL);
    setFont("bold", 10.5);
    doc.text(text.toUpperCase(), x + 2, y + 5.2);
    y += 7.4;
  };

  // ── Specifications (left) + sizes (right), row by row ──
  const drawSpecsAndSizes = (p: ProductSummary) => {
    const specX = LEFT;
    const specW = 122;
    const labelW = 44;
    const sizeX = LEFT + specW;
    const sizeW = WIDTH - specW;

    ensure(12);
    cell(specX, y, specW, 7.4, GREY_FILL);
    cell(sizeX, y, sizeW, 7.4, GREY_FILL);
    setFont("bold", 10.5);
    doc.text("SPECIFICATIONS", specX + 2, y + 5.2);
    doc.text("SIZE", sizeX + 2, y + 5.2);
    doc.text("QTY", RIGHT - 2, y + 5.2, { align: "right" });
    y += 7.4;

    const sizeRows: { left: string; right: string; bold?: boolean }[] = [
      ...p.sizes.map((s) => ({ left: s.size, right: String(s.quantity) })),
      { left: "TOTAL", right: `${p.totalQty} PCS`, bold: true },
    ];
    const specs = p.specs.length ? p.specs : [{ label: "—", value: "" }];
    const rows = Math.max(specs.length, sizeRows.length);

    for (let r = 0; r < rows; r++) {
      const spec = specs[r];
      setFont("bold", 11.5);
      const pic = spec?.imageUrl ? specImages.get(spec.imageUrl) : null;
      const picW = pic ? 22 : 0;
      const valueLines = spec ? (doc.splitTextToSize(spec.value, specW - labelW - 4 - picW) as string[]) : [];
      const h = Math.max(pic ? 17 : 7.8, valueLines.length * 5 + 2.8);
      ensure(h);

      cell(specX, y, labelW, h);
      cell(specX + labelW, y, specW - labelW, h);
      if (spec) {
        setFont("normal", 11.5, [60, 60, 60]);
        doc.text(spec.label, specX + 2, y + 5.5);
        setFont("bold", 11.5);
        doc.text(valueLines, specX + labelW + 2, y + 5.5);
        if (pic) {
          // Fit the picture into a box at the right of the value cell, keeping its shape
          try {
            const props = doc.getImageProperties(pic);
            const boxW = picW - 2;
            const boxH = h - 2;
            const scale = Math.min(boxW / props.width, boxH / props.height);
            const w = props.width * scale;
            const ih = props.height * scale;
            const format = (pic.includes("image/png") ? "PNG" : "JPEG") as "PNG" | "JPEG";
            doc.addImage(pic, format, specX + specW - 1 - boxW + (boxW - w) / 2, y + 1 + (boxH - ih) / 2, w, ih);
          } catch (e) {
            console.warn("Could not add option picture to PDF:", e);
          }
        }
      }

      cell(sizeX, y, sizeW, h, sizeRows[r]?.bold ? [243, 244, 246] : undefined);
      const sr = sizeRows[r];
      if (sr) {
        setFont(sr.bold ? "bold" : "normal", 11.5);
        doc.text(sr.left, sizeX + 2, y + 5.5);
        setFont("bold", 11.5);
        doc.text(sr.right, RIGHT - 2, y + 5.5, { align: "right" });
      }
      y += h;
    }
  };

  // ── Name list grouped by size, three players per line; headings repeat on every page ──
  const drawNameList = (p: ProductSummary) => {
    if (p.nameList.length === 0) return;
    const title = `Name list · #${p.index} ${p.productType} (${p.nameList.length} players)`;
    ensure(16);
    sectionLabel(title);
    const sizeColW = 20;
    const perLine = 3;
    const colW = (WIDTH - sizeColW) / perLine;
    const rowH = 7.4;

    for (const g of groupNamesBySize(p.nameList)) {
      for (let i = 0; i < g.players.length; i += perLine) {
        const pageBefore = doc.getNumberOfPages();
        ensure(rowH);
        const newPage = doc.getNumberOfPages() !== pageBefore;
        if (newPage) sectionLabel(`${title} — continued`);
        const showSize = i === 0 || newPage;
        cell(LEFT, y, sizeColW, rowH);
        cell(LEFT + sizeColW, y, WIDTH - sizeColW, rowH);
        if (showSize) {
          setFont("bold", 11.5);
          doc.text(i === 0 ? `${g.size}  × ${g.players.length}` : `${g.size} (cont.)`, LEFT + 2, y + 5.2);
        }
        g.players.slice(i, i + perLine).forEach((pl, k) => {
          const x = LEFT + sizeColW + k * colW + 2;
          setFont("bold", 11.5);
          doc.text(pl.number || "–", x, y + 5.2);
          setFont("normal", 11.5);
          const name = doc.splitTextToSize((pl.name || "—").toUpperCase(), colW - 14) as string[];
          doc.text(name[0] || "", x + 11, y + 5.2);
        });
        y += rowH;
      }
    }
  };

  // ── Printing: selected sides only, photos with their position, each a link ──
  const drawPrinting = (p: ProductSummary, only?: PrintSide[]) => {
    const sides = (only ?? [p.front, p.back]).filter(Boolean) as PrintSide[];
    if (sides.length === 0) return;

    const colW = WIDTH / sides.length;
    const perRow = sides.length === 1 ? 4 : 2;
    const badgeW = (colW - 4 - (perRow - 1) * 2) / perRow;
    const badgeH = 14;
    const rowsNeeded = Math.max(...sides.map((s) => Math.ceil(s.images.length / perRow)));
    // Optional description under the print type, up to 6 lines per side
    setFont("normal", 10.5);
    const descLines = sides.map((s) =>
      s.description ? (doc.splitTextToSize(`Notes: ${s.description}`, colW - 4) as string[]).slice(0, 6) : []
    );
    const descH = Math.max(0, ...descLines.map((l) => l.length)) * 4.6;
    const imgTop = 15 + (descH ? descH + 1 : 0);
    const blockH = imgTop + rowsNeeded * (badgeH + 2) + (rowsNeeded ? 1 : 0);
    ensure(Math.min(blockH, BOTTOM_LIMIT - 25));

    const top = y;
    sides.forEach((side, si) => {
      const x0 = LEFT + si * colW;
      cell(x0, top, colW, blockH);
      setFont("bold", 11.5);
      doc.text(side.side === "Goal Keeper" ? "GOAL KEEPER: YES" : `${side.side.toUpperCase()} PRINT: YES`, x0 + 2, top + 5.6);
      if (side.type) {
        setFont("normal", 11.5);
        const t = doc.splitTextToSize(`Type: ${side.type}`, colW - 4) as string[];
        doc.text(t[0] || "", x0 + 2, top + 11);
      }
      if (descLines[si].length) {
        setFont("normal", 10.5, [55, 65, 81]);
        doc.text(descLines[si], x0 + 2, top + 15.6);
        doc.setTextColor(0, 0, 0);
      }

      side.images.forEach((img, idx) => {
        const bx = x0 + 2 + (idx % perRow) * (badgeW + 2);
        const by = top + imgTop + Math.floor(idx / perRow) * (badgeH + 2);
        doc.setFillColor(243, 248, 255);
        doc.setDrawColor(147, 197, 253);
        doc.setLineWidth(0.3);
        doc.roundedRect(bx, by, badgeW, badgeH, 1.2, 1.2, "FD");
        if (img.url) doc.link(bx, by, badgeW, badgeH, { url: img.url });

        const photo = badgeH - 2.4;
        const data = resolved.get(img);
        if (data) {
          try {
            const format = (data.includes("image/png") ? "PNG" : "JPEG") as "PNG" | "JPEG";
            doc.addImage(data, format, bx + 1.2, by + 1.2, photo, photo);
          } catch (e) {
            console.warn(`Could not add ${side.side} photo to PDF:`, e);
          }
        } else if (isPdfFile(img)) {
          doc.setFillColor(254, 226, 226);
          doc.rect(bx + 1.2, by + 1.2, photo, photo, "F");
          setFont("bold", 7, [185, 28, 28]);
          doc.text("PDF", bx + 1.2 + photo / 2, by + 1.2 + photo / 2 + 1.2, { align: "center" });
        } else {
          doc.setFillColor(224, 231, 255);
          doc.rect(bx + 1.2, by + 1.2, photo, photo, "F");
        }

        const tx = bx + photo + 2.6;
        const label = doc.splitTextToSize(img.position || `${side.side} #${idx + 1}`, badgeW - photo - 3.5) as string[];
        setFont("bold", 9.5, [29, 78, 216]);
        doc.text(label.slice(0, 2), tx, by + 4.8);
        setFont("normal", 7, [37, 99, 235]);
        doc.text(isPdfFile(img) ? "Open PDF" : "Open photo", tx, by + badgeH - 2);
      });
      doc.setTextColor(0, 0, 0);
      doc.setDrawColor(0, 0, 0);
    });
    y = top + blockH;
  };

  const drawFiles = (p: ProductSummary) => {
    if (p.files.length === 0) return;
    const h = 5 + p.files.length * 6.2;
    ensure(h);
    cell(LEFT, y, WIDTH, h);
    p.files.forEach((f, i) => {
      const ty = y + 5.3 + i * 6.2;
      setFont("bold", 10.5);
      doc.text(`${f.label}:`, LEFT + 2, ty);
      setFont("normal", 10.5, [29, 78, 216]);
      doc.textWithLink(f.name, LEFT + 40, ty, { url: f.url });
    });
    doc.setTextColor(0, 0, 0);
    y += h;
  };

  // ── Name list exactly as pasted, line by line, over as many pages as needed ──
  const drawPastedList = (p: ProductSummary) => {
    if (!p.pastedList) return;
    const title = `Name list (as pasted) · #${p.index} ${p.productType}`;
    ensure(14);
    sectionLabel(title);
    doc.setFont("courier", "normal");
    doc.setFontSize(12);
    // The PDF font only has Latin letters: drop emojis / other scripts (they print as garbage)
    const printable = (l: string) => l.replace(/\t/g, "    ").replace(/[^\x20-\x7E\xA0-\xFF]/g, "").replace(/\s+$/, "");
    const lines = p.pastedList
      .split(/\r?\n/)
      .map(printable)
      .flatMap((l) => (l.trim() ? (doc.splitTextToSize(l, WIDTH - 4) as string[]) : [" "]));
    const lineH = 5.4;
    let boxTop = y;
    for (const line of lines) {
      if (y + lineH > BOTTOM_LIMIT) {
        // Close this page's box, continue on the next page
        cell(LEFT, boxTop, WIDTH, y - boxTop + 1.5);
        doc.addPage();
        drawContinuedHeader();
        sectionLabel(`${title} — continued`);
        doc.setFont("courier", "normal");
        doc.setFontSize(12);
        boxTop = y;
      }
      doc.text(line, LEFT + 2, y + 4.4);
      y += lineH;
    }
    cell(LEFT, boxTop, WIDTH, y - boxTop + 1.5);
    y += 1.5;
  };

  // ── Build the document ──
  drawFirstHeader();

  if (summary.products.length === 0) {
    ensure(10);
    cell(LEFT, y, WIDTH, 10);
    setFont("normal", 9, [110, 110, 110]);
    doc.text("No products in this order.", 105, y + 6, { align: "center" });
    y += 14;
  }

  for (const p of summary.products) {
    // Keep the product heading together with its spec table where possible
    const specRows = Math.max(p.specs.length, p.sizes.length + 1);
    ensure(Math.min(12.5 + specRows * 5.8, 120));
    doc.setFillColor(...DARK_FILL);
    doc.rect(LEFT, y, WIDTH, 9.5, "F");
    setFont("bold", 13.5, [255, 255, 255]);
    doc.text(`#${p.index}  ${p.productType.toUpperCase()}`, LEFT + 2.5, y + 6.4);
    doc.text(`${p.totalQty} PCS`, RIGHT - 2.5, y + 6.4, { align: "right" });
    y += 9.5;

    drawSpecsAndSizes(p);
    drawPrinting(p);
    if (p.goalKeeper) drawPrinting(p, [p.goalKeeper]);
    drawFiles(p);
    drawPastedList(p);
    if (p.nameList.length > 0) {
      ensure(6);
      cell(LEFT, y, WIDTH, 6, [238, 242, 255]);
      setFont("bold", 10.5, [55, 48, 163]);
      doc.text(`Name list: ${p.nameList.length} players — see "Name list · #${p.index}" after the signature`, LEFT + 2, y + 4.1);
      doc.setTextColor(0, 0, 0);
      y += 6;
    }
    y += 5;
  }

  // Remarks + order total
  setFont("normal", 11.5);
  const remarkLines = doc.splitTextToSize(summary.remarks || "None", 118) as string[];
  const remarksH = Math.max(20, 12 + remarkLines.length * 5);
  ensure(remarksH + 14);
  cell(LEFT, y, 124, remarksH);
  cell(LEFT + 124, y, WIDTH - 124, remarksH, [243, 244, 246]);
  setFont("bold", 11.5);
  doc.text("SPECIAL NOTES / REMARKS:", LEFT + 2, y + 6);
  setFont("normal", 11.5);
  doc.text(remarkLines, LEFT + 2, y + 12);
  setFont("bold", 10, [80, 80, 80]);
  doc.text("TOTAL QUANTITY", LEFT + 124 + (WIDTH - 124) / 2, y + remarksH / 2 - 1.5, { align: "center" });
  setFont("bold", 17);
  doc.text(`${summary.grandTotal} PCS`, LEFT + 124 + (WIDTH - 124) / 2, y + remarksH / 2 + 4.5, { align: "center" });
  y += remarksH + 10;

  // Footer: Delivery Date & Name/Sign
  setFont("bold", 12);
  doc.text("Delivery Date", LEFT, y);
  setFont("normal", 12);
  doc.text(summary.deliveryDate || "—", 44, y);
  doc.setLineWidth(0.4);
  doc.line(42, y + 1, 98, y + 1);
  setFont("bold", 12);
  doc.text("NAME/SIGN", 110, y);
  setFont("normal", 12);
  doc.text(summary.signName || "", 140, y);
  doc.line(138, y + 1, RIGHT, y + 1);
  y += 8;

  // Name lists come last so the order details stay together on the first page(s)
  const withNames = summary.products.filter((p) => p.nameList.length > 0);
  withNames.forEach((p, i) => {
    if (i === 0) {
      doc.addPage();
      drawContinuedHeader();
    } else {
      y += 4;
    }
    drawNameList(p);
  });

  // Page numbers on every page
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    setFont("normal", 7.5, [120, 120, 120]);
    doc.text(`Page ${i} of ${pages}`, RIGHT, PAGE_H - 8, { align: "right" });
    doc.text(`${COMPANY_NAME} · ${orderNumber}`, LEFT, PAGE_H - 8);
  }
  doc.setTextColor(0, 0, 0);

  return doc;
}
