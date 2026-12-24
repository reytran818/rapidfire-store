// Inline script for the root layout (runs before the app bundle, so it does not depend on it). If a build's
// scripts cannot be loaded (a `/_next/static/` script errors, not a font or stylesheet that a passing network drop could fail: a stale page from before a deploy) or the page has not
// started React within HEAL_AFTER_MS, it unregisters the service workers, clears this app's page, static, shell and
// data caches and reloads ONCE (sessionStorage flag; cleared again by a page that did start, so a later deploy can
// heal). Allowed by the CSP as an inline script, like the boot scripts beside it. Keep it tiny.
export const HEAL_AFTER_MS = 12000

export const SELF_HEAL_BOOT = `(function(){var K="rf-heal",w=window;function heal(){try{if(sessionStorage.getItem(K))return;sessionStorage.setItem(K,"1")}catch(e){return}var p=[];try{navigator.serviceWorker&&p.push(navigator.serviceWorker.getRegistrations().then(function(r){return Promise.all(r.map(function(x){return x.unregister()}))}));w.caches&&p.push(caches.keys().then(function(k){return Promise.all(k.filter(function(n){return/^rf-(pages|static|shell|data)-/.test(n)}).map(function(n){return caches.delete(n)}))}))}catch(e){}Promise.all(p).catch(function(){}).then(function(){location.reload()})}addEventListener("error",function(e){var t=e.target,u=t&&(t.src||t.href);u&&t.tagName=="SCRIPT"&&u.indexOf("/_next/static/")>-1&&heal()},true);setTimeout(function(){if(Object.keys(document).some(function(k){return k.indexOf("__reactContainer")==0})){try{sessionStorage.removeItem(K)}catch(e){}}else heal()},${HEAL_AFTER_MS})})()`
