import fs from "node:fs"
import path from "node:path"
import ts from "typescript"

/**
 * Next redacts the message of an error thrown from a server action in production, so an exported action of a
 * "use server" file must RETURN `{ ok: false, message }` (see `runAction` in `@lib/util/action-result`).
 * This guard flags, in the exported functions of every "use server" file:
 *   - a `throw` that is not inside a `try` block or a `runAction(...)` body, and
 *   - `.catch(medusaError)` / a bare `medusaError(...)` outside a `try`, which throw.
 *   - an `await` of a backend call (`sdk.*`, `fetch`, `withShopperIp`) that is not inside a `try` block (with a catch that does not rethrow), a `runAction(...)` body or
 *     a `.catch(handler)` with a handler other than `medusaError`: a rejected SDK call rejects the action the same way.
 * Only exported functions of "use server" files are inspected: a helper that is not exported, or code called from
 * another file, is NOT checked. A read that is only called from server components may throw on purpose: put
 * `// action-throws-ok: <reason>` on the line above the function.
 */
const dataDir = path.resolve(__dirname, "..")
const srcDir = path.resolve(dataDir, "..", "..")

const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.name === "__tests__" || e.name === "node_modules") return []
    return e.isDirectory() ? walk(p) : /\.tsx?$/.test(e.name) ? [p] : []
  })

const containsThrow = (root: ts.Node, medusa = true): boolean => {
  let found = false
  const look = (n: ts.Node) => {
    if (ts.isThrowStatement(n) || (medusa && ts.isIdentifier(n) && n.text === "medusaError")) found = true
    else ts.forEachChild(n, look)
  }
  look(root)
  return found
}

const BACKEND = ["sdk", "fetch", "withShopperIp"]

/** `x.catch(handler)` with a handler that does not rethrow (medusaError does), or a `runAction(...)` call. */
const isHandledCall = (n: ts.Node): boolean =>
  ts.isCallExpression(n) &&
  ((ts.isIdentifier(n.expression) && n.expression.text === "runAction") ||
    (ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "catch" &&
      n.arguments.length > 0 && !containsThrow(n.arguments[0])))

/**
 * True when evaluating `root` can reject: it calls the backend (`sdk`, `fetch`, `withShopperIp`) or a function
 * known to throw (`throwing`), outside a handled call (`.catch(handler)` or `runAction`).
 */
const mayReject = (root: ts.Node, throwing: ReadonlySet<string>): boolean => {
  let found = false
  const look = (n: ts.Node) => {
    if (found) return
    if (isHandledCall(n)) return
    if (ts.isIdentifier(n) && BACKEND.includes(n.text)) found = true
    else if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && throwing.has(n.expression.text)) found = true
    else ts.forEachChild(n, look)
  }
  look(root)
  return found
}

type Fn = { name: string; exported: boolean; allowed: boolean; body: ts.Node; ast: ts.SourceFile; file: string; useServer: boolean }

const parse = (file: string, source: string): { ast: ts.SourceFile; fns: Fn[] } => {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const first = ast.statements[0]
  const useServer = !!first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text === "use server"
  const hasExport = (n: ts.Node) => !!ts.canHaveModifiers(n) && !!ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
  const allowed = (n: ts.Node) => /action-throws-ok:/.test(source.slice(n.getFullStart(), n.getStart()))
  const fns: Fn[] = []
  for (const st of ast.statements) {
    if (ts.isFunctionDeclaration(st) && st.body) {
      fns.push({ name: st.name?.text ?? "default", exported: hasExport(st), allowed: allowed(st), body: st.body, ast, file, useServer })
    }
    if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        const init = d.initializer
        if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
          fns.push({ name: d.name.getText(), exported: hasExport(st), allowed: allowed(st), body: init.body, ast, file, useServer })
        }
      }
    }
  }
  return { ast, fns }
}

/** Why a function body can reject (empty when it cannot). */
const scanFn = (fn: Fn, throwing: ReadonlySet<string>): string[] => {
  const problems: string[] = []
  const at = (node: ts.Node) => `${path.relative(srcDir, fn.file)}: ${fn.name} (line ${fn.ast.getLineAndCharacterOfPosition(node.getStart()).line + 1})`
  // inTry: an await here is caught. inRun: a promise handed back from here is awaited inside runAction's try.
  const visit = (node: ts.Node, inTry: boolean, inRun: boolean) => {
    if (ts.isTryStatement(node)) {
      const rethrows = !node.catchClause || containsThrow(node.catchClause, false)
      visit(node.tryBlock, inTry || !rethrows, inRun)
      if (node.catchClause) visit(node.catchClause, inTry, inRun)
      if (node.finallyBlock) visit(node.finallyBlock, inTry, inRun)
      return
    }
    // The body handed to runAction has its errors turned into a returned failure.
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "runAction") {
      ts.forEachChild(node, (c) => visit(c, true, true))
      return
    }
    // `x.catch(handler)` with a handler that is not medusaError (which rethrows) returns instead of rejecting.
    if (isHandledCall(node)) {
      ts.forEachChild(node, (c) => visit(c, true, inRun))
      return
    }
    if (ts.isAwaitExpression(node) && !inTry && mayReject(node.expression, throwing)) problems.push(`${at(node)} awaits a call that can reject outside try/runAction`)
    // A promise handed back without `await` is not caught by an enclosing try; the caller sees the rejection.
    if (ts.isReturnStatement(node) && node.expression && !inRun && !ts.isAwaitExpression(node.expression) && mayReject(node.expression, throwing)) {
      problems.push(`${at(node)} returns a promise that can reject (await it inside try, or use runAction)`)
    }
    // A floating call whose rejection nobody handles.
    if (ts.isExpressionStatement(node) && !inRun && !ts.isAwaitExpression(node.expression) && ts.isCallExpression(node.expression) && mayReject(node.expression, new Set(Array.from(throwing).filter((n) => n !== "medusaError")))) {
      problems.push(`${at(node)} calls something that can reject without await or catch`)
    }
    if (ts.isThrowStatement(node) && !inTry) problems.push(`${at(node)} throws`)
    if (ts.isIdentifier(node) && node.text === "medusaError" && !inTry && !ts.isImportSpecifier(node.parent) && !ts.isImportClause(node.parent)) {
      problems.push(`${at(node)} uses medusaError (it throws)`)
    }
    // Nested functions run later; their own awaits are not this function's, but a thrown error inside still is theirs.
    ts.forEachChild(node, (c) => visit(c, inTry, inRun))
  }
  // A concise arrow body is a return.
  if (!ts.isBlock(fn.body)) {
    if (!ts.isAwaitExpression(fn.body) && mayReject(fn.body, throwing) && !isHandledCall(fn.body)) {
      problems.push(`${at(fn.body)} returns a promise that can reject (await it inside try, or use runAction)`)
    }
  }
  visit(fn.body, false, false)
  return problems
}

/** Names of top-level functions (any file) that can reject, to a fixed point: calling one outside try is as bad as a bare `sdk` call. */
export function throwingNames(all: Fn[]): Set<string> {
  const set = new Set<string>()
  for (let changed = true; changed; ) {
    changed = false
    for (const fn of all) {
      if (!set.has(fn.name) && scanFn(fn, set).length > 0) {
        set.add(fn.name)
        changed = true
      }
    }
  }
  return set
}

export function findThrowingActions(file: string, source: string, others: Fn[] = []): string[] {
  const { fns } = parse(file, source)
  const throwing = throwingNames([...fns, ...others])
  return fns.filter((f) => f.useServer && f.exported && !f.allowed).flatMap((f) => scanFn(f, throwing))
}

const parseAll = (): Fn[] => walk(srcDir).flatMap((f) => parse(f, fs.readFileSync(f, "utf8")).fns)

it("no exported server action throws for a user-facing error", () => {
  const all = parseAll()
  const throwing = throwingNames(all)
  const problems = all.filter((f) => f.useServer && f.exported && !f.allowed).flatMap((f) => scanFn(f, throwing))
  expect(problems).toEqual([])
})

it("the guard flags an unprotected await and a try that rethrows", () => {
  const awaits = `"use server"\nexport async function a() { const r = await fetch("/"); return r }\n`
  expect(findThrowingActions("x.ts", awaits)).toHaveLength(1)
  const rethrow = `"use server"\nexport async function a() { try { await fetch("/") } catch (e) { throw e } }\n`
  expect(findThrowingActions("x.ts", rethrow).length).toBeGreaterThan(0)
  const handled = `"use server"\nexport async function a() { try { await fetch("/") } catch (e) { return null } }\nexport async function b() { return await fetch("/").catch(() => null) }\n`
  expect(findThrowingActions("x.ts", handled)).toEqual([])
})

it("the guard flags a plain throw and medusaError, and honours the allow comment", () => {
  const bad = `"use server"\nexport async function a() { throw new Error("x") }\nexport const b = async () => fetch("/").catch(medusaError)\n`
  expect(findThrowingActions("x.ts", bad).length).toBeGreaterThanOrEqual(2)
  const wrapped = `"use server"\nexport const c = async () => runAction(async () => { await fetch("/").catch(medusaError) })\n`
  expect(findThrowingActions("x.ts", wrapped)).toEqual([])
  const ok = `"use server"\n// action-throws-ok: read for server components\nexport async function a() { throw new Error("x") }\nexport async function b() { try { return 1 } catch (e) { return { ok: false } } }\n`
  expect(findThrowingActions("x.ts", ok)).toEqual([])
  expect(findThrowingActions("y.ts", `export async function a() { throw new Error("x") }`)).toEqual([])
})

it("the guard flags a returned or chained promise that nobody handles", () => {
  const bare = `"use server"\nexport async function a(id: string) { return sdk.client.fetch(id) }\n`
  expect(findThrowingActions("x.ts", bare)).toHaveLength(1)
  const concise = `"use server"\nexport const b = async (id: string) => sdk.client.fetch(id).then((r) => r.x)\n`
  expect(findThrowingActions("x.ts", concise)).toHaveLength(1)
  // `return` without await inside a try is not caught by it.
  const inTry = `"use server"\nexport async function c() { try { return sdk.client.fetch("/") } catch { return null } }\n`
  expect(findThrowingActions("x.ts", inTry)).toHaveLength(1)
  const floating = `"use server"\nexport async function d() { sdk.client.fetch("/") }\n`
  expect(findThrowingActions("x.ts", floating)).toHaveLength(1)
  const fine = `"use server"\nexport async function e() { try { return await sdk.client.fetch("/") } catch { return null } }\nexport const f = async () => sdk.client.fetch("/").catch(() => null)\nexport const g = () => runAction(async () => sdk.client.fetch("/"))\n`
  expect(findThrowingActions("x.ts", fine)).toEqual([])
})

it("the guard flags a call to a helper that can reject, in the same file or another", () => {
  const sameFile = `"use server"\nasync function helper() { return await sdk.client.fetch("/") }\nexport async function a() { return await helper() }\n`
  expect(findThrowingActions("x.ts", sameFile)).toHaveLength(1)
  const chain = `"use server"\nasync function h1() { return await sdk.client.fetch("/") }\nasync function h2() { return await h1() }\nexport async function a() { const x = await h2(); return x }\n`
  expect(findThrowingActions("x.ts", chain)).toHaveLength(1)
  const protectedCall = `"use server"\nasync function helper() { return await sdk.client.fetch("/") }\nexport async function a() { try { return await helper() } catch { return null } }\nexport async function b() { return await helper().catch(() => null) }\n`
  expect(findThrowingActions("x.ts", protectedCall)).toEqual([])
  // A helper defined in another file is known by name.
  const other = parse("other.ts", `export async function getOrSetCart() { return await sdk.client.fetch("/") }\n`).fns
  const caller = `"use server"\nexport async function a() { const cart = await getOrSetCart(); return cart }\n`
  expect(findThrowingActions("x.ts", caller, other)).toHaveLength(1)
  expect(findThrowingActions("x.ts", caller)).toEqual([])
})

it("the guard is not silent: the real tree has throwing helpers it knows about", () => {
  const throwing = throwingNames(parseAll())
  for (const name of ["medusaError", "getOrSetCart", "retrieveSettledCart"]) expect(throwing.has(name)).toBe(true)
})
