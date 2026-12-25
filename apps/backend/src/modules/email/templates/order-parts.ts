import type { Block } from "./layout"
import type { OrderView, PaymentInstructions } from "./types"

export function orderSummaryBlocks(order: OrderView): Block[] {
  const rows: Array<[string, string]> = [["Order", `#${order.displayId}`]]
  if (order.placedOn) {
    rows.push(["Placed", order.placedOn])
  }
  return [
    { type: "rows", rows },
    { type: "items", items: order.items, totals: order.totals },
  ]
}

export function deliveryBlocks(order: OrderView): Block[] {
  const lines: string[] = []
  if (order.address?.name) {
    lines.push(order.address.name)
  }
  if (order.address) {
    lines.push(...order.address.lines)
  }
  if (!lines.length && !order.shippingMethod && !order.deliveryWindow) {
    return []
  }
  const blocks: Block[] = []
  if (order.deliveryWindow) blocks.push({ type: "rows", title: "Delivery window", rows: [["Window", order.deliveryWindow]] })
  if (order.shippingMethod) {
    blocks.push({ type: "rows", title: "Delivery", rows: [["Method", order.shippingMethod]] })
  }
  if (lines.length) {
    blocks.push({ type: "notice", title: "Ship to", lines })
  }
  return blocks
}

/** Method-specific payment section: instructions to pay, or a receipt once paid. */
export function paymentBlocks(order: OrderView): Block[] {
  const { payment } = order
  const ins: PaymentInstructions | null = payment.instructions
  if (!ins) {
    return payment.methodLabel
      ? [
          {
            type: "rows",
            title: "Payment",
            rows: [
              ["Method", payment.methodLabel],
              ["Status", payment.paid ? "Received" : "Pending"],
            ],
          },
        ]
      : []
  }

  if (ins.kind === "crypto") {
    const rows: Array<[string, string]> = [
      ["Amount", `${ins.amount} ${ins.symbol}`],
      ["Network", ins.network],
    ]
    if (ins.reference) {
      rows.push(["Reference", ins.reference])
    }
    if (ins.paid) {
      return [
        { type: "rows", title: "Payment received (crypto)", rows },
        { type: "p", muted: true, text: "Your transfer is confirmed on the network. Nothing more to send." },
      ]
    }
    return [
      {
        type: "notice",
        title: "How to pay with crypto",
        lines: [
          `Send exactly ${ins.amount} ${ins.symbol} on ${ins.network} to:`,
          ins.address,
          ...(ins.expiresAt ? [`This quote is valid until ${ins.expiresAt} Pacific time.`] : []),
        ],
      },
      { type: "rows", rows },
      ...(ins.notes.length ? [{ type: "list", title: "Important", items: ins.notes } as Block] : []),
    ]
  }

  const rows: Array<[string, string]> = [["Amount", ins.amount]]
  if (ins.cashtag) {
    rows.push(["Send to", ins.cashtag])
  }
  if (ins.reference) {
    rows.push(["Note / reference", ins.reference])
  }
  if (ins.paid) {
    return [{ type: "rows", title: "Payment received (Cash App)", rows }]
  }
  const blocks: Block[] = [
    {
      type: "notice",
      title: "How to pay with Cash App",
      lines: [
        `Send ${ins.amount}${ins.cashtag ? ` to ${ins.cashtag}` : ""} in Cash App.` +
          (ins.reference ? ` Put ${ins.reference} in the note so we can match your payment.` : ""),
        ...(ins.expiresAt ? [`Unpaid orders are cancelled on ${ins.expiresAt} Pacific time.`] : []),
        "We will email you again as soon as your payment is confirmed.",
      ],
    },
    { type: "rows", rows },
  ]
  if (ins.payUrl) {
    blocks.push({ type: "button", label: "Open Cash App to pay", url: ins.payUrl })
  }
  if (ins.notes.length) {
    blocks.push({ type: "list", title: "Important", items: ins.notes })
  }
  return blocks
}
