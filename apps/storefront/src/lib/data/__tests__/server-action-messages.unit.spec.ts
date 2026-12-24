import fs from "node:fs"
import path from "node:path"
import ts from "typescript"

/**
 * An action that RETURNS a failure must not show a raw error message: a lost connection ("fetch failed"), a 5xx or
 * an internal text would reach the shopper. `messageOf` filters thrown errors; response readers need a status/type
 * boundary pinned by runtime tests. This scan flags, in every "use server" file and the recommendations reader:
 *   - a local function or constant named `messageOf` (a second, laxer copy);
 *   - `.message` read anywhere, or `String(e)` / `e.toString()` used in a catch or rejection callback, unless the statement carries
 *     `// message-ok: <why>` on the line above (for example the message is only compared with known codes).
 */
const srcDir = path.resolve(__dirname, "..", "..", "..")

const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.name === "__tests__" || e.name === "node_modules") return []
    return e.isDirectory() ? walk(p) : /\.tsx?$/.test(e.name) ? [p] : []
  })

export function findRawMessages(file: string, source: string): string[] {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const first = ast.statements[0]
  if (!(first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text === "use server") && path.basename(file) !== "recommendations.ts") return []
  const problems: string[] = []
  const at = (n: ts.Node) => `${path.relative(srcDir, file)} (line ${ast.getLineAndCharacterOfPosition(n.getStart()).line + 1})`
  const statementOf = (n: ts.Node): ts.Node => {
    let cur: ts.Node = n
    while (cur.parent && !ts.isStatement(cur)) cur = cur.parent
    return cur
  }
  const okComment = (n: ts.Node) => {
    const st = statementOf(n)
    return /message-ok:/.test(source.slice(st.getFullStart(), st.getStart()))
  }

  const visit = (n: ts.Node, catchVar: string | null) => {
    if (ts.isFunctionDeclaration(n) && n.name?.text === "messageOf") problems.push(`${at(n)} defines its own messageOf`)
    if (ts.isVariableDeclaration(n) && n.name.getText() === "messageOf") problems.push(`${at(n)} defines its own messageOf`)
    if (ts.isCatchClause(n)) {
      const name = n.variableDeclaration && ts.isIdentifier(n.variableDeclaration.name) ? n.variableDeclaration.name.text : null
      ts.forEachChild(n.block, (c) => visit(c, name))
      return
    }
    if (((ts.isPropertyAccessExpression(n) && n.name.text === "message") ||
      (ts.isElementAccessExpression(n) && n.argumentExpression && ts.isStringLiteral(n.argumentExpression) && n.argumentExpression.text === "message")) && !okComment(n)) {
      problems.push(`${at(n)} reads a raw message`)
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "catch") {
      for (const arg of n.arguments) {
        if (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)) {
          const param = arg.parameters[0]?.name
          visit(arg.body, param && ts.isIdentifier(param) ? param.text : null)
        } else visit(arg, catchVar)
      }
      visit(n.expression.expression, catchVar)
      return
    }
    if (catchVar !== null) {
      if (ts.isPropertyAccessExpression(n) && n.name.text === "toString" && n.expression.getText().includes(catchVar) && !okComment(n)) problems.push(`${at(n)} formats the caught error`)
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "String" && n.arguments[0]?.getText() === catchVar && !okComment(n)) problems.push(`${at(n)} formats the caught error`)
    }
    ts.forEachChild(n, (c) => visit(c, catchVar))
  }
  visit(ast, null)
  return problems
}

it("no 'use server' file shows a raw error message or defines its own messageOf", () => {
  const problems = walk(srcDir).flatMap((f) => findRawMessages(f, fs.readFileSync(f, "utf8")))
  expect(problems).toEqual([])
})

it("the scan flags a local messageOf, a raw message and a formatted error, and honours message-ok", () => {
  const bad = `"use server"\nconst messageOf = (e: unknown) => String(e)\nexport async function a() { try { await x() } catch (e) { return { ok: false, message: (e as Error).message } } }\nexport async function b() { try { await x() } catch (e) { return { message: String(e) } } }\nexport async function c() { try { await x() } catch (e) { return { message: e.toString() } } }\n`
  expect(findRawMessages("x.ts", bad)).toHaveLength(4)
  const ok = `"use server"\nexport async function a() { try { await x() } catch (e) {\n // message-ok: only compared with known codes\n const m = (e as Error).message\n return m === "expired" } }\n`
  expect(findRawMessages("x.ts", ok)).toEqual([])
  expect(findRawMessages("y.ts", `export async function a() { try { x() } catch (e) { return (e as Error).message } }`)).toEqual([])
})

it("flags response/result messages outside catches and rejection callbacks", () => {
  for (const expression of ["body.message", "body?.message", 'body["message"]', "cartRes.error.message"]) {
    expect(findRawMessages("x.ts", `"use server"; export async function a() { return ${expression} }`)).not.toEqual([])
  }
  for (const expression of ["e.message", "String(e)", "e.toString()"] ) {
    expect(findRawMessages("x.ts", `"use server"; export async function a() { return x().catch(e => ${expression}) }`)).not.toEqual([])
    expect(findRawMessages("x.ts", `"use server"; export async function a() { return x().catch(function(e) { return ${expression} }) }`)).not.toEqual([])
  }
  expect(findRawMessages("recommendations.ts", "export async function reorder() { return body.message }")).toHaveLength(1)
  expect(findRawMessages("x.ts", `"use server"; export async function a() {
 // message-ok: validated action failure passed through unchanged
 return result.message
 }`)).toEqual([])
})
