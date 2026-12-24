import { renderDocument, type Brand } from "./layout"

export function renderDeliveryUpdate(
  data: {
    displayId: string
    kind: "out" | "changed"
    window: string
    eta: string | null
  },
  brand: Brand,
) {
  const heading =
    data.kind === "out"
      ? `Order #${data.displayId} is out for delivery`
      : `Delivery window changed for order #${data.displayId}`
  return renderDocument(
    {
      subject: heading,
      preheader: data.window,
      heading,
      blocks: [
        {
          type: "p",
          text:
            data.kind === "out"
              ? "Your order is out for delivery."
              : "Your delivery window has been updated.",
        },
        {
          type: "rows",
          title: "Delivery window",
          rows: [["Window", data.window]],
        },
        ...(data.eta ? [{ type: "p" as const, text: `ETA: ${data.eta}` }] : []),
      ],
    },
    brand,
  )
}
