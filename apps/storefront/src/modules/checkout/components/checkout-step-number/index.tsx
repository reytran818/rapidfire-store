export default function CheckoutStepNumber({ number }: { number: number }) {
  return (
    <span aria-hidden className="rf-checkout-task-number">
      {String(number).padStart(2, "0")}
    </span>
  )
}
