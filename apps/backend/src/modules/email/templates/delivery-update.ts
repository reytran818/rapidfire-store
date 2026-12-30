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
      order: { number: data.displayId, stage: data.kind === "out" ? "Out for delivery" : "Window changed" },
      hero: data.kind === "out"
        ? { art: "parcel", lines: ["Out for", "delivery."] }
        : { lines: ["New delivery", "window."] },
      blocks: [
        {
          type: "p",
          text:
            data.kind === "out"
              ? "Your order is out for delivery."
              : "Your delivery window has been updated.",
        },
        {
          type: "notice",
          title: "Delivery window",
          lines: [data.window, ...(data.eta ? [`ETA: ${data.eta}`] : [])],
        },
      ],
    },
    brand,
  )
}
