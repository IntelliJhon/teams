import { NextRequest, NextResponse } from "next/server";
import { n8nAdmin } from "@/lib/adminAuth";
import { buildAdminOrders, headerOfOrder } from "@/lib/adminOrders";
import { generateIceFashionsPdf } from "@/lib/generateIceFashionsPdf";

// Leaves time to read the order and fetch its photos
export const maxDuration = 60;

/**
 * The saved order as a PDF: the same order form staff download in the admin panel.
 * Opens with the order's invoice token, or its edit token (the page after an edit has that one).
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ orderId: string }> }
) {
  const { orderId } = await params;
  const url = new URL(req.url);
  const token = url.searchParams.get("token") || "";

  try {
    const { base, key } = n8nAdmin();
    const resp = await fetch(`${base}/teams-admin-data`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-admin-key": key },
      body: "{}",
      cache: "no-store",
    });
    const data = await resp.json().catch(() => null);
    if (!resp.ok || !data) {
      return NextResponse.json({ error: `Could not load the order (${resp.status})` }, { status: 502 });
    }

    const rows: Record<string, unknown>[] = data.orders ?? [];
    const row = rows.find((o) => String(o.order_id ?? "").trim() === orderId);
    const tokens = [row?.invoice_token, row?.edit_token].map((t) => String(t ?? "").trim()).filter(Boolean);
    if (!row || !tokens.includes(token)) {
      return NextResponse.json({ error: "Invalid link" }, { status: 403 });
    }

    const [order] = buildAdminOrders({ orders: [row], items: data.items });
    const doc = await generateIceFashionsPdf({
      customer: headerOfOrder(order),
      items: order.items,
      baseUrl: url.origin,
    });

    return new NextResponse(new Uint8Array(doc.output("arraybuffer")), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="JRJ_COTTONS_ORDER_${order.orderNo || order.orderId}.pdf"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    console.error("[Invoice] PDF failed:", err);
    return NextResponse.json({ error: "Could not make the PDF. Please try again." }, { status: 500 });
  }
}
