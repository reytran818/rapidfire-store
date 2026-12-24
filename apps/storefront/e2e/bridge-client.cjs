const path = require("node:path")
const readline = require("node:readline")
const { spawn } = require("node:child_process")
const { databaseChildEnvironment } = require("./database.cjs")

class Bridge {
  constructor(root, env = process.env) {
    env = databaseChildEnvironment(env)
    this.pending = new Map()
    this.sequence = 0
    this.child = spawn(process.execPath, [
      path.join(root, "node_modules/@medusajs/cli/cli.js"),
      "exec", path.join(__dirname, "fixture-server.cjs"),
    ], { cwd: path.join(root, "apps/backend"), env, stdio: ["pipe", "pipe", "ignore"] })
    readline.createInterface({ input: this.child.stdout }).on("line", (line) => {
      if (!line.startsWith("E2E_RPC:")) return
      const message = JSON.parse(line.slice(8))
      const entry = this.pending.get(message.id)
      if (!entry) return
      clearTimeout(entry.timer)
      this.pending.delete(message.id)
      if (message.error) entry.reject(new Error(message.error))
      else entry.resolve(message.result)
    })
    const rejectPending = () => {
      for (const entry of this.pending.values()) {
        clearTimeout(entry.timer)
        entry.reject(new Error("E2E fixture process exited; raw logs are suppressed"))
      }
      this.pending.clear()
    }
    this.child.on("error", rejectPending)
    this.child.on("exit", rejectPending)
  }

  call(method, input = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.sequence
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`E2E fixture command timed out: ${method}`))
      }, 120_000)
      this.pending.set(id, { resolve, reject, timer })
      this.child.stdin.write(`${JSON.stringify({ id, method, input })}\n`)
    })
  }

  async close() {
    if (this.child.exitCode !== null || this.child.signalCode) return
    this.child.stdin.end()
    await Promise.race([
      new Promise((resolve) => this.child.once("exit", resolve)),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ])
    if (this.child.exitCode === null) this.child.kill("SIGTERM")
  }
}

module.exports = { Bridge }
