import { OrderHeader, PlayerDetail, ProductImage, ProductLineItem } from "@/types";
import {
  productSchemas,
  isConditionMet,
  COLLAR_TYPE_OPTIONS,
  SIZE_OPTIONS,
  NUMERIC_SIZE_OPTIONS,
} from "@/config/product-schemas";

/**
 * One description of an order that both the on-screen order form and the PDF draw from.
 * Everything is driven by what the customer picked: questions they never saw or left empty
 * are left out, and follow-up answers are joined to the question they belong to.
 */

export interface SpecLine {
  label: string;
  value: string;
  imageUrl?: string; // picture of the chosen option, e.g. the collar
}

/** Picture for an answer that has one (collar types) */
function optionImage(fieldId: string, value: string): string | undefined {
  if (fieldId !== "collarType") return undefined;
  return COLLAR_TYPE_OPTIONS.find((o) => o.value === value)?.imageUrl || undefined;
}

export interface PrintSide {
  side: "Front" | "Back" | "Goal Keeper";
  type?: string;
  description?: string;
  images: ProductImage[];
}

export interface AttachedFile {
  label: string;
  name: string;
  url: string;
}

export interface ProductSummary {
  index: number;
  productType: string;
  totalQty: number;
  specs: SpecLine[];
  sizes: { size: string; quantity: number }[];
  nameList: PlayerDetail[]; // sorted by size, then number
  pastedList: string; // name list pasted as text, printed exactly as pasted
  front?: PrintSide;
  goalKeeper?: PrintSide;
  back?: PrintSide;
  files: AttachedFile[];
}

export interface OrderSummary {
  date: string;
  customerName: string;
  customerPhone: string;
  customerAddress: string;
  fromName: string;
  signName: string;
  branch: string;
  marketingPerson: string;
  deliveryDate: string;
  remarks: string;
  products: ProductSummary[];
  grandTotal: number;
  totalLabel: string; // "7 SETS", or "14 PCS" when jerseys and shorts don't match up
  totalDetail: string; // "7 JERSEY + 7 SHORTS"; empty for a single product type
}

// Print answers have their own section, so they're kept out of the spec list
const PRINT_FIELD_IDS = new Set([
  "frontPrint",
  "printType",
  "printTypeOtherText",
  "frontPrintDescription",
  "backPrint",
  "backPrintType",
  "backPrintDescription",
  "goalKeeper",
  "goalKeeperDescription",
  "goalKeeperFiles",
  "nameListText", // pasted name list: printed as its own block
]);

const SIZE_ORDER = [...SIZE_OPTIONS, ...NUMERIC_SIZE_OPTIONS];
const sizeRank = (s?: string) => {
  const i = SIZE_ORDER.indexOf(s || "");
  return i === -1 ? SIZE_ORDER.length : i;
};

const isYes = (v: unknown) => /^yes$/i.test(String(v ?? "").trim());

/** "SELECT YOUR FABRIC" → "Fabric", "Select Collar Type" → "Collar Type" */
export function cleanLabel(label: string): string {
  const stripped = label.replace(/^select\s+(your\s+)?/i, "").trim();
  if (stripped === stripped.toUpperCase()) {
    return stripped.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return stripped;
}

/** camelCase keys that aren't in the product's form, e.g. "sleeveTipping" → "Sleeve Tipping" */
function labelFromKey(key: string): string {
  return key
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Follow-up label without the words it shares with the start of its parent's label:
 * "Collar Tipping Colour" under "Collar Tipping" → "Colour", "Collar Colour" under
 * "Collar Type" → "Colour", "Inner Padi Colour" under "Collar Padi" stays as is.
 */
function followUpLabel(parentLabel: string, label: string): string {
  const parentWords = cleanLabel(parentLabel).toLowerCase().split(/\s+/);
  const words = cleanLabel(label).split(/\s+/);
  let shared = 0;
  while (shared < words.length - 1 && words[shared].toLowerCase() === parentWords[shared]) shared++;
  return words.slice(shared).join(" ");
}

function str(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return String(v).trim();
}

function buildSpecs(item: ProductLineItem): SpecLine[] {
  const fields = (item.fields || {}) as Record<string, string | boolean | undefined>;
  const schema = productSchemas[item.productType] ?? [];
  const specs: SpecLine[] = [];
  const used = new Set<string>();

  for (const f of schema) {
    if (PRINT_FIELD_IDS.has(f.id) || f.conditionalOn) continue;
    const value = str(fields[f.id]);
    used.add(f.id);
    if (!value) continue;

    // Answers that only appear because of this one, e.g. tipping line + colour
    const extras = schema
      .filter((c) => c.conditionalOn?.field === f.id && isConditionMet(c.conditionalOn, fields))
      .map((c) => {
        used.add(c.id);
        const v = str(fields[c.id]);
        return v ? `${followUpLabel(f.label, c.label)}: ${v}` : "";
      })
      .filter(Boolean);

    specs.push({
      label: cleanLabel(f.label),
      value: extras.length ? `${value} (${extras.join(", ")})` : value,
      imageUrl: optionImage(f.id, value),
    });
  }

  // Anything saved that this product's form doesn't know about (older orders, custom keys)
  for (const [key, raw] of Object.entries(fields)) {
    if (used.has(key) || PRINT_FIELD_IDS.has(key) || schema.some((f) => f.id === key)) continue;
    const value = str(raw);
    if (value) specs.push({ label: labelFromKey(key), value });
  }
  return specs;
}

/** Goal keeper kit (Jersey / Shorts): description + pictures / PDFs, when GOAL KEEPER is YES */
function buildGoalKeeper(item: ProductLineItem): PrintSide | undefined {
  const fields = (item.fields || {}) as Record<string, string | boolean | undefined>;
  if (!isYes(fields.goalKeeper)) return undefined;
  let images: ProductImage[] = [];
  try {
    const list = JSON.parse(String(fields.goalKeeperFiles || "[]"));
    if (Array.isArray(list)) images = list.filter((f) => f && typeof f.url === "string");
  } catch {
    images = [];
  }
  return {
    side: "Goal Keeper",
    description: str(fields.goalKeeperDescription) || undefined,
    images,
  };
}

function buildPrintSides(item: ProductLineItem): { front?: PrintSide; back?: PrintSide } {
  const fields = (item.fields || {}) as Record<string, string | boolean | undefined>;
  const schema = productSchemas[item.productType] ?? [];
  const hasFrontQ = schema.some((f) => f.id === "frontPrint");
  const hasBackQ = schema.some((f) => f.id === "backPrint");

  let frontImages = (item.frontImages ?? []).filter((i) => i?.url || i?.thumbnail);
  let backImages = (item.backImages ?? []).filter((i) => i?.url || i?.thumbnail);
  // Very old orders only have one mixed image list
  if (!item.frontImages && !item.backImages && item.images?.length) {
    frontImages = item.images.filter((_, i) => i % 2 === 0);
    backImages = item.images.filter((_, i) => i % 2 === 1);
  }

  const frontType = [str(fields.printType), str(fields.printTypeOtherText)].filter(Boolean).join(" — ");
  const front =
    (hasFrontQ ? isYes(fields.frontPrint) : frontImages.length > 0)
      ? {
          side: "Front" as const,
          type: frontType || undefined,
          description: str(fields.frontPrintDescription) || undefined,
          images: frontImages,
        }
      : undefined;
  const back =
    (hasBackQ ? isYes(fields.backPrint) : backImages.length > 0)
      ? {
          side: "Back" as const,
          type: str(fields.backPrintType) || undefined,
          description: str(fields.backPrintDescription) || undefined,
          images: backImages,
        }
      : undefined;
  return { front, back };
}

function buildNameList(item: ProductLineItem): PlayerDetail[] {
  const filled = (p: PlayerDetail) => (p.number || "").trim() || (p.name || "").trim();
  const list = item.nameList?.length
    ? item.nameList.filter(filled)
    : item.sizeQuantities.flatMap((r) => (r.players ?? []).filter(filled).map((p) => ({ ...p, size: r.size })));
  return [...list].sort(
    (a, b) =>
      sizeRank(a.size) - sizeRank(b.size) ||
      (parseInt(a.number || "", 10) || 9999) - (parseInt(b.number || "", 10) || 9999)
  );
}

export function buildOrderSummary(customer: Partial<OrderHeader>, items: ProductLineItem[]): OrderSummary {
  const products = items.map((item, i): ProductSummary => {
    const sizes = (item.sizeQuantities ?? [])
      .filter((s) => s.size && s.quantity > 0)
      .map((s) => ({ size: s.size, quantity: s.quantity }));
    const files: AttachedFile[] = [
      ...(item.repeatOrderFiles ?? []).map((f, n) => ({
        label: "Previous order",
        name: f.name || `File ${n + 1}`,
        url: f.url,
      })),
      ...(item.nameListFiles ?? []).map((f, n) => ({
        label: "Name list file",
        name: f.name || `List ${n + 1}`,
        url: f.url,
      })),
    ].filter((f) => f.url && !f.url.startsWith("data:"));

    return {
      index: i + 1,
      productType: item.productType || "Product",
      totalQty: sizes.reduce((sum, s) => sum + s.quantity, 0),
      specs: buildSpecs(item),
      sizes,
      nameList: buildNameList(item),
      pastedList: String(((item.fields || {}) as Record<string, unknown>).nameListText ?? "").replace(/\s+$/, ""),
      ...buildPrintSides(item),
      goalKeeper: buildGoalKeeper(item),
      files,
    };
  });

  return {
    date: fmtDate(new Date()),
    customerName: customer.customerName || "",
    customerPhone: customer.customerPhone || "",
    customerAddress: customer.customerAddress || "",
    fromName: customer.fromName || "",
    signName: customer.signName || "",
    branch: customer.branch || "",
    marketingPerson: customer.marketingPerson || "",
    deliveryDate: customer.dispatchDate ? fmtDate(customer.dispatchDate) : "",
    remarks: customer.remarks || "",
    products,
    grandTotal: products.reduce((sum, p) => sum + p.totalQty, 0),
    ...buildTotals(products),
  };
}

/** "2026-11-23" or a Date → "23 Nov 2026" (anything else is shown as it is) */
export function fmtDate(value: string | Date): string {
  const d =
    value instanceof Date
      ? value
      : /^\d{4}-\d{2}-\d{2}$/.test(value)
        ? new Date(`${value}T00:00:00`)
        : null;
  if (!d || isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
}

/** Name list split into per-size groups for display */
export function groupNamesBySize(list: PlayerDetail[]): { size: string; players: PlayerDetail[] }[] {
  const groups: { size: string; players: PlayerDetail[] }[] = [];
  for (const p of list) {
    const size = p.size || "No size";
    const g = groups.find((x) => x.size === size);
    if (g) g.players.push(p);
    else groups.push({ size, players: [p] });
  }
  return groups;
}

export const countLabel = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Order total: equal numbers of jerseys and shorts are counted as sets */
export function buildTotals(products: ProductSummary[]): { totalLabel: string; totalDetail: string } {
  const byType = new Map<string, number>();
  for (const p of products) byType.set(p.productType, (byType.get(p.productType) ?? 0) + p.totalQty);
  const total = products.reduce((sum, p) => sum + p.totalQty, 0);
  const jerseys = byType.get("Jersey") ?? 0;
  const shorts = byType.get("Shorts") ?? 0;
  const totalDetail =
    byType.size > 1 ? [...byType].map(([type, qty]) => `${qty} ${type.toUpperCase()}`).join(" + ") : "";
  if (jerseys > 0 && jerseys === shorts) {
    const rest = total - jerseys - shorts;
    return { totalLabel: countLabel(jerseys, "SET", "SETS") + (rest ? ` + ${rest} PCS` : ""), totalDetail };
  }
  return { totalLabel: `${total} PCS`, totalDetail };
}

/**
 * Puts each Jersey with its Shorts so they print side by side: same quantity first, then
 * whatever is left in the order it was entered. Everything else stays on its own.
 */
export function groupSets(products: ProductSummary[]): ProductSummary[][] {
  const shorts = products.filter((p) => p.productType === "Shorts");
  const partner = new Map<ProductSummary, ProductSummary>();
  const taken = new Set<ProductSummary>();
  const jerseys = products.filter((p) => p.productType === "Jersey");
  const pair = (matches: (j: ProductSummary, s: ProductSummary) => boolean) => {
    for (const j of jerseys) {
      if (partner.has(j)) continue;
      const found = shorts.find((x) => !taken.has(x) && matches(j, x));
      if (found) {
        partner.set(j, found);
        taken.add(found);
      }
    }
  };
  pair((j, x) => j.totalQty === x.totalQty);
  pair(() => true);
  return products
    .filter((p) => !taken.has(p))
    .map((p) => (partner.has(p) ? [p, partner.get(p)!] : [p]));
}

/**
 * A pasted name list as rows, without guessing what each part means. Columns are split only
 * where the paste itself has them: Excel tabs, or the same separator the same number of times
 * on every line. Anything else stays one line, with uneven separators spaced out to read easily.
 */
export function pastedRows(text: string): string[][] {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+$/, "")).filter((l) => l.trim());
  if (lines.some((l) => l.includes("\t"))) return lines.map((l) => l.split("\t").map((c) => c.trim()));
  for (const sep of [":", "|", ",", ";"]) {
    const counts = lines.map((l) => l.split(sep).length - 1);
    if (!counts.length || Math.min(...counts) < 2) continue;
    if (counts.every((c) => c === counts[0])) return lines.map((l) => l.split(sep).map((c) => c.trim()));
    return lines.map((l) => [l.split(sep).map((c) => c.trim()).join(`  ${sep}  `)]);
  }
  return lines.map((l) => [l]);
}
