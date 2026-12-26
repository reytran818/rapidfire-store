/**
 * Did an answer stop half way, because the connection dropped or because the visitor is leaving? Safari ends every
 * running request as soon as a page is left, and no event tells an iPhone page in time that it is being left. The part
 * of the page that was on its way (after a change of the cart the server sends the page again) then fails, and its error
 * page took the screen until the next page was there. Such an error page is empty for its first 3 seconds (.rf-cut-off
 * in globals.css), so only somebody who is still here reads it. Every other error is shown at once.
 * The words are those of Safari, Chrome and Firefox for a request and for its body, of React, and of Next.
 */
const CUT_OFF = /^(load failed|failed to fetch|network ?error|error in input stream|connection closed|the .*connection)/i

export const cutOff = (error: Error) => CUT_OFF.test(error.message)

/**
 * In the <head> of every page. The Back button can bring a page back from the browser's memory just as it was left: when
 * it lost a part while it was being left, it is loaded again, or the shopper would find its error page there.
 */
export const CUT_OFF_BOOT = `addEventListener("pageshow",function(e){e.persisted&&document.querySelector(".rf-cut-off")&&location.reload()})`
