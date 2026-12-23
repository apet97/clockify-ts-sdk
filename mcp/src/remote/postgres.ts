import {
    Pool,
    type PoolClient,
    type PoolConfig,
    type QueryResultRow,
} from "pg";

import { OperatorError } from "../operator-error.js";

import { readMode600File, readMode600Secret } from "./crypto.js";
import type {
    QueryResult,
    SqlConnection,
    SqlPool,
    SqlQueryable,
} from "./types.js";

const ALLOWED_PG_ENVIRONMENT = new Set([
    "PGHOST",
    "PGPORT",
    "PGDATABASE",
    "PGUSER",
    "PGPASSFILE",
    "PGSSLMODE",
]);
const SERVICE_OWNED_PG_ENVIRONMENT = ["PGOPTIONS", "PGREPLICATION"] as const;
const POOL_PRESSURE_DEDUPE_MS = 30_000;
const MAX_REPORTED_POOL_COUNT = 10_000;
const MAX_CA_FILE_BYTES = 256 * 1024;
const MAX_URL_FILE_BYTES = 16 * 1024;
const MAX_PASSFILE_BYTES = 64 * 1024;

type ServiceOwnedPoolConfig = PoolConfig & { replication: string };

interface PostgresPoolOptions {
    onIdleClientError?: () => void;
    onPoolPressure?: (pressure: PostgresPoolPressure) => void | Promise<void>;
}

export interface PostgresPoolPressure {
    totalConnections: number;
    idleConnections: number;
    waitingRequests: number;
    maxConnections: number;
}

class PostgresQueryable implements SqlQueryable {
    constructor(protected readonly target: Pool | PoolClient) {}

    async query<Row extends QueryResultRow & Record<string, unknown>>(
        text: string,
        values?: readonly unknown[],
    ): Promise<QueryResult<Row>> {
        const result = await this.target.query<Row>(text, values ? [...values] : undefined);
        return { rows: result.rows, rowCount: result.rowCount };
    }
}

type ConnectionLifecycleState = "open" | "released" | "poisoned";

class PostgresConnection extends PostgresQueryable implements SqlConnection {
    private state: ConnectionLifecycleState = "open";
    private readonly onClientError: (error: Error) => void;

    constructor(
        private readonly client: PoolClient,
        notifyClientError: () => void,
    ) {
        super(client);
        this.onClientError = (error) => {
            if (this.state === "open") {
                this.state = "poisoned";
                this.client.release(error);
                notifyClientError();
            }
        };
        this.client.on("error", this.onClientError);
    }

    override async query<Row extends QueryResultRow & Record<string, unknown>>(
        text: string,
        values?: readonly unknown[],
    ): Promise<QueryResult<Row>> {
        if (this.state !== "open") throw new Error("PostgreSQL connection is no longer usable");
        try {
            return await super.query<Row>(text, values);
        } catch (error) {
            if (isClientQueryTimeout(error)) {
                this.state = "poisoned";
                this.client.release(error);
            }
            throw error;
        }
    }

    release(): void {
        if (this.state !== "open") return;
        this.state = "released";
        this.client.off("error", this.onClientError);
        this.client.release();
    }
}

export class PostgresPool extends PostgresQueryable implements SqlPool {
    private readonly onPoolPressure: PostgresPoolOptions["onPoolPressure"];
    private lastPoolPressureAt = Number.NEGATIVE_INFINITY;
    private readonly notifyClientError: () => void;

    constructor(
        private readonly pool: Pool,
        options: PostgresPoolOptions = {},
    ) {
        super(pool);
        this.onPoolPressure = options.onPoolPressure;
        this.notifyClientError = () => {
            try {
                options.onIdleClientError?.();
            } catch {
            }
        };
        this.pool.on("error", this.notifyClientError);
    }

    override async query<Row extends QueryResultRow & Record<string, unknown>>(
        text: string,
        values?: readonly unknown[],
    ): Promise<QueryResult<Row>> {
        const pending = super.query<Row>(text, values);
        this.reportPoolPressure();
        return await pending;
    }

    static fromConnectionString(
        connectionString: string,
        options: PostgresPoolOptions = {},
    ): PostgresPool {
        return PostgresPool.fromConfig(postgresUrlConfig(connectionString), options);
    }

    private static fromConfig(
        config: PoolConfig,
        options: PostgresPoolOptions = {},
    ): PostgresPool {
        return new PostgresPool(new Pool(poolConfig(config)), options);
    }

    static async fromEnvironment(
        env: NodeJS.ProcessEnv = process.env,
        options: PostgresPoolOptions = {},
    ): Promise<PostgresPool> {
        if (Object.prototype.hasOwnProperty.call(env, "DATABASE_URL")) {
            throw new OperatorError(
                "DATABASE_URL is not accepted; use CLOCKIFY_MCP_DATABASE_URL_FILE",
            );
        }
        if (Object.prototype.hasOwnProperty.call(env, "PGPASSWORD")) {
            throw new OperatorError("PGPASSWORD is not accepted; use a mode-0600 PGPASSFILE");
        }
        const serviceOverride = SERVICE_OWNED_PG_ENVIRONMENT.find((name) =>
            Object.prototype.hasOwnProperty.call(env, name),
        );
        if (serviceOverride) {
            throw new OperatorError(
                `${serviceOverride} is not accepted; PostgreSQL session controls are service-owned`,
            );
        }
        const unownedSettings = Object.keys(env)
            .filter(
                (name) =>
                    name.startsWith("PG") && !ALLOWED_PG_ENVIRONMENT.has(name),
            )
            .sort();
        if (unownedSettings.length > 0) {
            throw new OperatorError(
                `unsupported PostgreSQL environment settings: ${unownedSettings.join(", ")}`,
            );
        }
        const passFile = namedFile(env, "PGPASSFILE", "a mode-0600 password file");
        const caFile = namedFile(env, "CLOCKIFY_MCP_DATABASE_CA_FILE", "a mode-0600 CA file");
        const ca = caFile
            ? (await readMode600File(caFile, "PostgreSQL CA", MAX_CA_FILE_BYTES)).toString(
                  "utf8",
              )
            : undefined;
        const urlFile = namedFile(env, "CLOCKIFY_MCP_DATABASE_URL_FILE", "a mode-0600 URL file");
        if (urlFile) {
            if ([...ALLOWED_PG_ENVIRONMENT].some((name) => Object.hasOwn(env, name))) {
                throw new OperatorError(
                    "CLOCKIFY_MCP_DATABASE_URL_FILE cannot be combined with PG* connection settings",
                );
            }
            const connectionString = await readMode600Secret(
                urlFile,
                "PostgreSQL connection URL",
                MAX_URL_FILE_BYTES,
            );
            return PostgresPool.fromConfig(
                postgresUrlConfig(connectionString, ca),
                options,
            );
        }

        const host = env.PGHOST?.trim() || "127.0.0.1";
        const port = parsePort(env.PGPORT) ?? 5432;
        const user = env.PGUSER?.trim() || env.USER?.trim();
        const database = env.PGDATABASE?.trim() || user;
        const password = passFile
            ? await passwordFromPgPass(passFile, { host, port, user, database })
            : undefined;
        const ssl = parseSslMode(env.PGSSLMODE, ca);
        return PostgresPool.fromConfig({
            host,
            port,
            ...(database === undefined ? {} : { database }),
            ...(user === undefined ? {} : { user }),
            ...(password === undefined ? {} : { password }),
            ...(ssl === undefined ? {} : { ssl }),
        }, options);
    }

    async connect(): Promise<SqlConnection> {
        const pending = this.pool.connect();
        this.reportPoolPressure();
        return new PostgresConnection(await pending, this.notifyClientError);
    }

    async end(): Promise<void> {
        await this.pool.end();
    }

    private reportPoolPressure(): void {
        if (this.onPoolPressure === undefined) return;
        const pressure = poolPressure(this.pool);
        if (pressure === undefined) return;
        const now = performance.now();
        if (now - this.lastPoolPressureAt < POOL_PRESSURE_DEDUPE_MS) return;
        this.lastPoolPressureAt = now;
        try {
            const pending = this.onPoolPressure(pressure);
            if (pending !== undefined) void pending.catch(() => {});
        } catch {
        }
    }
}

/** The trimmed file name `name` holds, or undefined when it is unset. Set but blank is an error. */
function namedFile(env: NodeJS.ProcessEnv, name: string, what: string): string | undefined {
    const value = env[name]?.trim();
    if (Object.prototype.hasOwnProperty.call(env, name) && !value) {
        throw new OperatorError(`${name} must name ${what}`);
    }
    return value;
}

function poolPressure(pool: Pool): PostgresPoolPressure | undefined {
    // A new pool has a waiting request while it opens its first connection. That is no pressure.
    if (pool.totalCount < pool.options.max || pool.idleCount > 0) return undefined;
    const maxConnections = boundedPoolCount(pool.options.max, 1);
    const totalConnections = boundedPoolCount(pool.totalCount);
    const idleConnections = boundedPoolCount(pool.idleCount);
    const waitingRequests = boundedPoolCount(pool.waitingCount);
    return {
        totalConnections,
        idleConnections,
        waitingRequests,
        maxConnections,
    };
}

function boundedPoolCount(value: number, minimum = 0): number {
    if (!Number.isFinite(value)) return minimum;
    return Math.min(
        MAX_REPORTED_POOL_COUNT,
        Math.max(minimum, Math.trunc(value)),
    );
}

function poolConfig(config: PoolConfig): ServiceOwnedPoolConfig {
    return {
        ...config,
        application_name: "clockify115-mcp",
        client_encoding: "UTF8",
        options: "-c search_path=public",
        replication: "false",
        sslnegotiation: "postgres",
        max: 10,
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 5_000,
        query_timeout: 10_000,
        statement_timeout: 8_000,
        lock_timeout: 3_000,
        idle_in_transaction_session_timeout: 10_000,
    };
}

function postgresUrlConfig(value: string, ca?: string): PoolConfig {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw new OperatorError("PostgreSQL connection URL is invalid");
    }
    if (
        (url.protocol !== "postgres:" && url.protocol !== "postgresql:") ||
        url.hash
    ) {
        throw new OperatorError("PostgreSQL connection URL must use postgres or postgresql");
    }
    for (const name of url.searchParams.keys()) {
        const normalized = name.toLowerCase();
        if (normalized === "sslmode" && name !== "sslmode") {
            throw new OperatorError("PostgreSQL connection URL sslmode must be lowercase");
        }
        if (normalized !== "sslmode") {
            throw new OperatorError(
                "PostgreSQL connection URL must not set a parameter other than sslmode; connection policy is service-owned",
            );
        }
    }
    const sslModes = url.searchParams.getAll("sslmode");
    if (sslModes.length > 1) {
        throw new OperatorError("PostgreSQL connection URL must set sslmode at most once");
    }
    const ssl = parseSslMode(sslModes[0], ca);
    url.searchParams.delete("sslmode");
    return {
        connectionString: url.href,
        ...(ssl === undefined ? {} : { ssl }),
    };
}

function parsePort(value: string | undefined): number | undefined {
    if (!value?.trim()) return undefined;
    const port = Number(value);
    if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
        throw new OperatorError("PGPORT must be an integer between 1 and 65535");
    }
    return port;
}

function parseSslMode(
    value: string | undefined,
    ca?: string,
): PoolConfig["ssl"] | undefined {
    if (value === undefined) {
        if (ca !== undefined) {
            throw new OperatorError("PostgreSQL CA requires PGSSLMODE=verify-full");
        }
        return undefined;
    }
    const mode = value.trim();
    if (ca !== undefined && mode !== "verify-full") {
        throw new OperatorError("PostgreSQL CA requires PGSSLMODE=verify-full");
    }
    switch (mode) {
        case "disable":
            return false;
        case "require":
            return { rejectUnauthorized: false };
        case "verify-full":
            return {
                rejectUnauthorized: true,
                ...(ca === undefined ? {} : { ca }),
            };
        default:
            throw new OperatorError(
                "PGSSLMODE must be disable, require, or verify-full",
            );
    }
}

interface PgPassTarget {
    host: string;
    port: number;
    user: string | undefined;
    database: string | undefined;
}

async function passwordFromPgPass(
    path: string,
    target: PgPassTarget,
): Promise<string> {
    if (!target.user || !target.database) {
        throw new OperatorError("PGPASSFILE requires PGUSER and PGDATABASE (or USER defaults)");
    }
    const contents = await readMode600File(path, "PostgreSQL password", MAX_PASSFILE_BYTES);
    const text = contents.toString("utf8");
    if (text.includes("\0")) throw new OperatorError("PGPASSFILE contains invalid data");
    for (const line of text.split(/\r?\n/u)) {
        if (!line || line.startsWith("#")) continue;
        const fields = splitPgPassLine(line);
        if (
            pgPassFieldMatches(fields.host, target.host) &&
            pgPassFieldMatches(fields.port, target.port.toString()) &&
            pgPassFieldMatches(fields.database, target.database) &&
            pgPassFieldMatches(fields.user, target.user)
        ) {
            const password = fields.password;
            if (!password) throw new OperatorError("matching PGPASSFILE password is empty");
            return password;
        }
    }
    throw new OperatorError("PGPASSFILE has no entry matching the configured database");
}

interface PgPassEntry {
    host: string;
    port: string;
    database: string;
    user: string;
    password: string;
}

function splitPgPassLine(line: string): PgPassEntry {
    const fields: string[] = [];
    let field = "";
    let escaped = false;
    for (const character of line) {
        if (escaped) {
            field += character;
            escaped = false;
        } else if (character === "\\") {
            escaped = true;
        } else if (character === ":") {
            fields.push(field);
            field = "";
        } else {
            field += character;
        }
    }
    fields.push(field);
    const [host, port, database, user, password] = fields;
    if (
        escaped ||
        fields.length !== 5 ||
        host === undefined ||
        port === undefined ||
        database === undefined ||
        user === undefined ||
        password === undefined
    ) {
        throw new OperatorError("PGPASSFILE contains a malformed entry");
    }
    return { host, port, database, user, password };
}

function pgPassFieldMatches(pattern: string, value: string): boolean {
    return pattern === "*" || pattern === value;
}

function isClientQueryTimeout(error: unknown): error is Error {
    return error instanceof Error && error.message === "Query read timeout";
}
