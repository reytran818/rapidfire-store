import fs from "fs"
import path from "path"
import ts from "typescript"

const sourceRoot = path.resolve(__dirname, "../../..")
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
  entry.name === "__tests__" ? [] : entry.isDirectory() ? files(path.join(dir, entry.name)) : /\.tsx?$/.test(entry.name) ? [path.join(dir, entry.name)] : [])
const parse = (file: string) => ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)

it("contains every direct server action call from client modules, including form state actions", () => {
  const failures: string[] = []
  for (const file of files(path.join(sourceRoot, "modules"))) {
    const source = parse(file)
    // Modules are also imported beneath client boundaries without their own directive.
    const actions = new Set<string>()
    for (const node of source.statements) {
      if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue
      const spec = node.moduleSpecifier.text
      if (!/^@lib\/(data\/|bag\/actions)/.test(spec)) continue
      const target = path.join(sourceRoot, "lib", spec.slice(5) + ".ts")
      if (!spec.includes("bag/actions") && (!fs.existsSync(target) || !/^['"]use server['"]/.test(fs.readFileSync(target, "utf8")))) continue
      const bindings = node.importClause?.namedBindings
      if (bindings && ts.isNamedImports(bindings)) bindings.elements.filter(e => !e.isTypeOnly).forEach(e => actions.add(e.name.text))
    }
    // A server component cannot be an event-handler consumer.
    if (!/useState|useActionState|useTransition|useEffect|onClick|onSubmit/.test(source.text)) continue
    const protectedCall = (node: ts.Node): boolean => {
      for (let parent = node.parent; parent; parent = parent.parent) {
        if (ts.isTryStatement(parent) && parent.catchClause && node.pos >= parent.tryBlock.pos && node.end <= parent.tryBlock.end) return true
        if (ts.isCallExpression(parent)) {
          if (ts.isIdentifier(parent.expression) && parent.expression.text === "withClientFallback") return true
          if (ts.isPropertyAccessExpression(parent.expression) && parent.expression.name.text === "catch") return true
        }
        if (ts.isFunctionLike(parent)) {
          // This async IIFE is immediately caught; a normal callback is not protected by an outer try.
          const call = parent.parent
          if (ts.isParenthesizedExpression(call) && ts.isCallExpression(call.parent)) return protectedCall(call.parent)
          // A local runner is safe only when it awaits this callback inside its own catch.
          if (ts.isCallExpression(call) && ts.isIdentifier(call.expression)) {
            let safe = false
            const findRunner = (candidate: ts.Node) => {
              if (ts.isVariableDeclaration(candidate) && candidate.name.getText(source) === call.expression.getText(source) && candidate.initializer && ts.isArrowFunction(candidate.initializer)) {
                const callback = candidate.initializer.parameters[0]?.name.getText(source)
                const inspect = (part: ts.Node) => {
                  if (ts.isTryStatement(part) && part.catchClause && callback) {
                    const body = part.tryBlock.getText(source)
                    if (new RegExp(`await ${callback}\\(`).test(body) && !/throw\b/.test(part.catchClause.getText(source))) safe = true
                  }
                  ts.forEachChild(part, inspect)
                }
                inspect(candidate.initializer.body)
              }
              ts.forEachChild(candidate, findRunner)
            }
            findRunner(source)
            if (safe) return true
          }
          return false
        }
      }
      return false
    }
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        if (ts.isIdentifier(node.expression) && actions.has(node.expression.text) && !protectedCall(node)) {
          failures.push(`${path.relative(sourceRoot, file)}: ${node.expression.text}`)
        }
        if (ts.isIdentifier(node.expression) && ["useActionState", "useCurrentActionState"].includes(node.expression.text) && node.arguments[0]) {
          const action = node.arguments[0]
          const hasFallback = ts.isCallExpression(action) && ts.isIdentifier(action.expression) && action.expression.text === "withClientFallback"
          if (!hasFallback) {
            const inspect = (part: ts.Node) => {
              if (ts.isIdentifier(part) && actions.has(part.text)) failures.push(`${path.relative(sourceRoot, file)}: unprotected form ${part.text}`)
              ts.forEachChild(part, inspect)
            }
            inspect(action)
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  expect(failures).toEqual([])
})

it("never renders error text with a raw palette colour or reads raw caught messages", () => {
  const failures: string[] = []
  for (const file of files(path.join(sourceRoot, "modules"))) {
    const source = parse(file)
    if (/text-(?:red|rose|pink|orange)-\d/.test(source.text) && /error|Error/.test(source.text)) failures.push(path.relative(sourceRoot, file))
    const visit = (node: ts.Node) => {
      if (ts.isJsxElement(node)) {
        const role = node.openingElement.attributes.properties.find(attribute => ts.isJsxAttribute(attribute) && attribute.name.getText(source) === "role")
        if (role && /["']alert["']/.test(role.getText(source))) {
          const scope = node.getText(source)
          // The shared red Badge maps to text-danger in the UI primitive.
          if (!scope.includes("text-danger") && !/<Badge[^>]*color="red"/.test(scope)) failures.push(`${path.relative(sourceRoot, file)}: alert without danger ink`)
        }
      }
      if (ts.isCatchClause(node) && node.variableDeclaration) {
        const name = node.variableDeclaration.name.getText(source)
        if (new RegExp(`\\b${name}\\.message|String\\(${name}\\)`).test(node.block.getText(source))) failures.push(`${path.relative(sourceRoot, file)}: raw catch message`)
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  expect(failures).toEqual([])
})

it("releases explicit pending state in finally in async server-action handlers", () => {
  const failures: string[] = []
  for (const file of files(path.join(sourceRoot, "modules"))) {
    const source = parse(file)
    if (!/from "@lib\/(?:bag\/actions|data\/)/.test(source.text)) continue
    const visit = (node: ts.Node) => {
      if (ts.isFunctionLike(node) && "body" in node && node.body) {
        let awaits = false
        const resets: ts.CallExpression[] = []
        const inspect = (part: ts.Node) => {
          if (part !== node.body && ts.isFunctionLike(part)) return
          if (ts.isAwaitExpression(part)) awaits = true
          if (ts.isCallExpression(part) && ts.isIdentifier(part.expression)) {
            const name = part.expression.text
            if ((/^set(?:IsPending|Pending|IsDeleting|Removing|Adding|Busy|Updating|IsLoading)$/.test(name) && part.arguments[0]?.kind === ts.SyntaxKind.FalseKeyword) || name === "unlock") resets.push(part)
          }
          ts.forEachChild(part, inspect)
        }
        inspect(node.body)
        if (awaits) for (const reset of resets) {
          let inFinally = false
          for (let parent: ts.Node | undefined = reset.parent; parent && parent !== node; parent = parent.parent) {
            if (ts.isTryStatement(parent) && parent.finallyBlock && reset.pos >= parent.finallyBlock.pos && reset.end <= parent.finallyBlock.end) inFinally = true
          }
          if (!inFinally) failures.push(`${path.relative(sourceRoot, file)}: ${reset.expression.getText(source)}`)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  expect(failures).toEqual([])
})
