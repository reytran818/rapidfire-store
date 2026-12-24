/**
 * The footer sunset's only script, as a plain inline initializer: no client component, so no route pays JavaScript for
 * this decoration. `SUNSET_POINTER_INIT` is a function expression (hand-minified, ES5 syntax) that takes the art wrapper.
 * It runs once per wrapper (a second call is a no-op), never with reduced motion. While the footer is near the viewport
 * it marks the wrapper `data-live` (the stylesheet promotes the moving layers and runs the ambient loops only then), and on a desktop pointer it
 * writes two numbers (-1 to 1) onto the wrapper as CSS variables, one write per frame: the stylesheet turns them into a
 * small tilt of the whole scene. No pointer listener on touch, and none while the footer is away from the viewport (a
 * wrapper removed from the page reports "not near", which removes the listener).
 *
 * It is printed as the load handler of an empty style element, not as a script element: React never runs a script
 * element it creates in the browser, so a footer mounted by a client-side navigation (from checkout or an email page
 * into the store) would stay still. A load handler runs both when the server's HTML is parsed and when React inserts
 * the markup. The source may hold no single quote, ampersand or angle bracket (it sits in a single-quoted attribute).
 */
export const SUNSET_POINTER_INIT =
  'function(h){if(!h||h.rfSunset||matchMedia("(prefers-reduced-motion: reduce)").matches)return;h.rfSunset=1;' +
  'var f=matchMedia("(hover: hover) and (pointer: fine)").matches,r=0,x=0,y=0,' +
  'p=function(){r=0;h.style.setProperty("--sunset-x",x.toFixed(3));h.style.setProperty("--sunset-y",y.toFixed(3))},' +
  "m=function(e){x=e.clientX/innerWidth*2-1;y=e.clientY/innerHeight*2-1;r=r||requestAnimationFrame(p)};" +
  'new IntersectionObserver(function(e){var v=e[e.length-1].isIntersecting;h.toggleAttribute("data-live",v);' +
  'if(f)(v?addEventListener:removeEventListener)("pointermove",m,{passive:true})},{rootMargin:"200px"}).observe(h)}'

/** What the footer prints inside a hidden span, the last child of the art wrapper: the handler's element is two levels below the wrapper. */
export const SUNSET_POINTER_MARKUP = `<style onload='(${SUNSET_POINTER_INIT})(this.parentNode.parentNode)'></style>`
