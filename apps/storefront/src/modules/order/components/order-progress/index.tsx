/** The way of an order, step by step. */
const OrderProgress = ({ steps }: { steps: ReadonlyArray<readonly [label: string, done: boolean]> }) => (
  <ol aria-label="Order progress" className="original-order-progress">
    {steps.map(([label, done]) => (
      <li key={label} className={done ? "original-step-complete" : "original-step-pending"}>
        <span className={done ? "font-semibold" : "text-ui-fg-subtle"}>
          {label}: {done ? "Complete" : "Pending"}
        </span>
      </li>
    ))}
  </ol>
)

export default OrderProgress
