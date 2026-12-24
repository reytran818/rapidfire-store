const Radio = ({ checked, 'data-testid': dataTestId }: { checked: boolean, 'data-testid'?: string }) => {
  return (
    <>
      {/* Purely visual: the enclosing option (Headless UI Radio) is the control.
          It used to be a nested role="radio" button, which is invalid and unnamed. */}
      <span
        aria-hidden
        data-state={checked ? "checked" : "unchecked"}
        className="group relative flex h-5 w-5 items-center justify-center"
        data-testid={dataTestId || 'radio-button'}
      >
        <div className="border border-hairline-strong bg-panel-sunken group-data-[state=checked]:bg-action group-data-[state=checked]:shadow-borders-interactive group-focus:!shadow-borders-interactive-with-focus group-disabled:!bg-panel-sunken group-disabled:!shadow-none flex h-[14px] w-[14px] items-center justify-center rounded-full">
          {checked && (
            <span
              data-state={checked ? "checked" : "unchecked"}
              className="group flex items-center justify-center"
            >
              <div className="bg-action-fg group-disabled:bg-hairline-strong rounded-full group-disabled:shadow-none h-1.5 w-1.5"></div>
            </span>
          )}
        </div>
      </span>
    </>
  )
}

export default Radio
