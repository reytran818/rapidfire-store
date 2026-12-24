const loadingLabels = {
  about: "Loading About",
  help: "Loading Help and FAQ",
  legal: "Loading policy",
}

export default function SkeletonReadingPage({ page }: { page: keyof typeof loadingLabels }) {
  const isAbout = page === "about"
  const isHelp = page === "help"
  const isLegal = page === "legal"

  return (
    <div className="rf-ux-loading overflow-x-clip">
      <p className="sr-only" role="status">{loadingLabels[page]}</p>
      <div
        aria-hidden="true"
        className={isAbout ? "content-container rf-ux-content-split desktop:grid desktop:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]" : "content-container"}
      >
        <div className="rf-ux-content-heading relative isolate grid content-start gap-4 py-8 desktop:py-12">
          <div className="w-11 border-t-2 border-hairline-strong" />
          <div className="h-[calc(var(--rf-fs-display)*1.02)] w-4/5 max-w-sm rounded-panel bg-hairline-strong" />
          {!isAbout && <div className="h-4 w-3/5 max-w-md rounded-panel bg-hairline-strong" />}
        </div>
        <div className={isAbout ? "min-w-0 py-8 desktop:py-12 desktop:pl-8" : "min-w-0 py-8 desktop:py-12"}>
          <div className={isLegal ? "grid items-start gap-8 desktop:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]" : isHelp ? "grid items-start gap-8 desktop:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]" : ""}>
            {isLegal && (
              <div className="grid max-w-[65ch] gap-x-6 gap-y-1 rounded-panel border border-hairline bg-panel p-4 small:grid-cols-2 small:p-6 desktop:grid-cols-1">
                {Array.from({ length: 5 }, (_, index) => (
                  <div key={index} className="flex h-11 items-center">
                    <div className="h-4 w-3/5 rounded-panel bg-canvas" />
                  </div>
                ))}
              </div>
            )}
            <div className="grid min-w-0 max-w-[65ch] gap-8 text-prose">
              {[0, 1].map((index) => (
                <div key={index} className="grid gap-3 border-b border-hairline pb-8">
                  <div className="h-[calc(var(--rf-fs-section-title)*1.15)] w-2/3 rounded-panel bg-panel-sunken" />
                  <div className={isHelp ? "grid divide-y divide-hairline border-t border-hairline" : "grid gap-3"}>
                    {["w-4/5", "w-3/5", "w-2/3"].map((width) => (
                      <div key={width} className={isHelp ? "flex h-11 items-center px-4 small:px-6" : ""}>
                        <div className={`h-4 ${width} rounded-panel bg-panel-sunken`} />
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            {isHelp && <div className="h-[calc(var(--rf-fs-section-title)*1.15)] w-2/3 rounded-panel bg-panel-sunken" />}
          </div>
        </div>
      </div>
    </div>
  )
}
