// Inline script for the root layout (runs before the app bundle, so it does not depend on it). Two jobs.
// 1. A `/_next/static/` script that did not arrive is asked for again: after 0.5, 1, 2, 4 and then every 8 seconds, about as long as
//    the bundle's own loader waits (2 minutes). The waits start again when the browser says it is back online, which is often a
//    moment before requests get through. Until then nobody else hears of the failure. Without this one dropped connection was the end of the page: React throws for a part whose script failed, and the
//    error page took the place of everything on it.
// 2. If the server does not have the script (404: a stale page from before a deploy) or the page has not started React within
//    HEAL_AFTER_MS, it unregisters the service workers, clears this app's page, static, shell and data caches and reloads ONCE
//    (sessionStorage flag; cleared again by a page that did start, so a later deploy can heal). A page that has not started is only
//    given up when the server answers for it: with no connection, or a server that is down or too busy, the reload would put an
//    error page in place of a page the shopper can read. It is asked again after the same time. A page that started while the server
//    was being asked is left alone: the shopper may be typing in it.
// The server is asked because an error alone proves nothing: Safari reports one for every script it was still loading when the
// shopper taps a link, and the reload then threw them back to the page they were leaving.
// Allowed by the CSP as an inline script, like the boot scripts beside it. Keep it tiny.
export const HEAL_AFTER_MS = 12000

export const SELF_HEAL_BOOT = `(function(){var K="rf-heal",T=${HEAL_AFTER_MS},w=window,D=document,H;function heal(){if(H)return 1;try{if(sessionStorage.getItem(K))return;sessionStorage.setItem(K,"1")}catch(e){return}H=1;var p=[];try{navigator.serviceWorker&&p.push(navigator.serviceWorker.getRegistrations().then(function(r){return Promise.all(r.map(function(x){return x.unregister()}))}));w.caches&&p.push(caches.keys().then(function(k){return Promise.all(k.filter(function(n){return/^rf-(pages|static|shell|data)-/.test(n)}).map(function(n){return caches.delete(n)}))}))}catch(e){}Promise.all(p).catch(function(){}).then(function(){location.reload()});return 1}function ask(s,e,n){function later(){var i;function go(o){clearTimeout(i);removeEventListener("online",go);ask(s,e,o?0:n+1)}n<18&&(i=setTimeout(go,500<<Math.min(n,4)),addEventListener("online",go))}w.fetch(s.src,{cache:"reload"}).then(function(r){if(r.status==404)return heal()||s.onerror&&s.onerror(e);if(!r.ok)return later();var t=D.createElement("script");t.rf=1;t.onerror=later;t.src=s.src;D.head.appendChild(t)},later)}addEventListener("error",function(e){var t=e.target;t&&t.src&&t.tagName=="SCRIPT"&&!t.rf&&t.src.indexOf("/_next/static/")>-1&&(e.stopPropagation(),ask(t,e,0))},true);setTimeout(function due(){function up(){return Object.keys(D).some(function(k){return k.indexOf("__reactContainer")==0})}function wait(){setTimeout(due,T)}if(up()){try{sessionStorage.removeItem(K)}catch(e){}}else w.fetch(location.href,{method:"HEAD",cache:"reload"}).then(function(r){r.status<429&&!up()?heal():wait()},wait)},T)})()`
