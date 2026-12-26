const { loadEnv } = require("@medusajs/utils");
if (process.env.TEST_TYPE !== "unit") loadEnv("test", process.cwd())

module.exports = {
  transform: {
    "^.+\\.[jt]s$": [
      "@swc/jest",
      {
        jsc: {
          parser: { syntax: "typescript", decorators: true },
        },
      },
    ],
  },
  testEnvironment: "node",
  moduleFileExtensions: ["js", "ts", "json"],
  modulePathIgnorePatterns: ["dist/", "<rootDir>/.medusa/"],
  setupFiles: ["./integration-tests/setup.js"],
};

if (process.env.TEST_TYPE === "integration:http") {
  module.exports.testMatch = ["**/integration-tests/http/*.spec.[jt]s"];
  // The Medusa runner turns SSL on unless the database URL contains "localhost", so a loopback DB_HOST (127.0.0.1)
  // against a local server without SSL never boots the app. Set before any runner module reads DB_HOST.
  const { normalizeDbHost } = require("./integration-tests/http-env");
  const { host, changed } = normalizeDbHost(process.env);
  if (changed) process.env.DB_HOST = host;
  module.exports.globalSetup = "./integration-tests/http-preflight.js";
  module.exports.setupFiles = [...module.exports.setupFiles, "./integration-tests/http-setup.js"];
  // Each suite starts without the database of the one before, also when the runner gave up before it dropped that.
  module.exports.setupFilesAfterEnv = ["./integration-tests/http-fresh-database.js"];
} else if (process.env.TEST_TYPE === "integration:modules") {
  module.exports.testMatch = ["**/src/modules/*/__tests__/**/*.[jt]s", "**/integration-tests/modules/*.spec.[jt]s"];
  // Refuses a DB_TEMP_NAME (or a derived _cart/_customer/_order name) the runner must not create and clear.
  module.exports.globalSetup = "./integration-tests/modules-preflight.js";
} else if (process.env.TEST_TYPE === "unit") {
  module.exports.testMatch = ["**/src/**/__tests__/**/*.unit.spec.[jt]s"];
  // Unit runs (npm run test:unit and the verify gate) share these two settings, so a worker's memory stays bounded.
  // Without them a Jest worker kept every file's garbage (heaps of 1 to 2.3 GB were measured after ordinary files)
  // and six of them pushed a shared machine into swap: tests that take under a second alone then exceeded their
  // timeouts at random. A worker whose heap is above the limit after a file is replaced by a fresh one (each file
  // reloads its modules anyway, so a fresh worker costs about a second of CPU; on a loaded machine memory, not CPU,
  // ran out: 57% CPU idle while workers waited on the memory compressor and swap).
  module.exports.workerIdleMemoryLimit = "512MB";
  // A third of the cores, at most one worker per 4 GB of RAM, never more than 8. `--maxWorkers` on the command line
  // wins.
  const os = require("os");
  const cores = typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length;
  module.exports.maxWorkers = Math.max(1, Math.min(8, Math.floor(cores / 3), Math.floor(os.totalmem() / 4 / 1024 ** 3)));
}

if (process.env.TEST_TYPE === "integration:data-requests") {
  module.exports.testMatch = ["**/integration-tests/data-requests/*.spec.[jt]s"]
}
