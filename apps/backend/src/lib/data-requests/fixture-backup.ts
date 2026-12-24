// libpq does not parse a connection URI supplied through PGDATABASE. Split the lane URL into
// environment fields so backup failures never echo the URI or put credentials in process arguments.
export function laneBackupEnv(databaseUrl: string): Record<string, string> {
  const database = new URL(databaseUrl)
  if (!["postgres:", "postgresql:"].includes(database.protocol) || database.hostname !== "127.0.0.1" || database.port !== "5432" || database.pathname !== "/rl_data_requests_ccpa_3") throw new Error("Refusing backup outside the lane database")
  return {
    PGHOST: database.hostname,
    PGHOSTADDR: database.hostname,
    PGPORT: database.port,
    PGDATABASE: database.pathname.slice(1),
    PGUSER: decodeURIComponent(database.username),
    PGPASSWORD: decodeURIComponent(database.password),
  }
}
