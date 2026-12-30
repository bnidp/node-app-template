# A database

```sh
git apply docs/database.md
npm install pg@8.23.1 && npm install --save-dev @types/pg@8.23.1
```

This adds PostgreSQL to the app: the address from `DATABASE_URL` (or the file `DATABASE_URL_FILE` names), a
bounded pool that is closed after the last request, and `app migrate`, which a hook runs before the pods of a
release start. The platform makes the database because of `database: {postgres: {}}`.

`db` is a `Pool` of `pg`: pass it to `serve` and on to `newApp`. A query does not end with its request: set `statement_timeout` in `connect` when yours can be slow. Never log its address.
A migration only adds: during a canary, and after a rollback, the version before runs on the new schema.
`/healthz` and `/readyz` do not ask the database: when it is away, requests have to fail as counted 5xx.

Written for the template as it was; when the app has changed, read the diff instead. It passed
`mise run conformance`, which starts a PostgreSQL of the platform's version and runs the hook twice.

```diff
diff --git a/.dockerignore b/.dockerignore
index 8f3471e..7121775 100644
--- a/.dockerignore
+++ b/.dockerignore
@@ -6,3 +6,4 @@
 !tsconfig.json
 !tsconfig.build.json
 !src
+!migrations
diff --git a/Containerfile b/Containerfile
index 61d0618..90af521 100644
--- a/Containerfile
+++ b/Containerfile
@@ -23,6 +23,7 @@ ENV NODE_ENV=production
 COPY --from=build /src/package.json ./
 COPY --from=build /src/node_modules ./node_modules
 COPY --from=build /src/dist ./dist
+COPY migrations ./migrations
 USER 65532:65532
 # By itself Node.js takes a heap of at least 256 MiB for granted, whatever the memory limit is, and is killed
 # before it collects garbage. The rest is for buffers, code and stacks.
diff --git a/deploy/values.yaml b/deploy/values.yaml
index 068597d..5a77a17 100644
--- a/deploy/values.yaml
+++ b/deploy/values.yaml
@@ -1,5 +1,35 @@
 # Values of charts/app (bnidp/platform). The platform provides the image (tag and digest), the host and the
 # platform labels: they are not set here.
+database:
+  postgres: {}
+
+hooks:
+  # Before the pods of a release: a migration that fails stops it.
+  migrate:
+    when: before
+    backoffLimit: 2
+    activeDeadlineSeconds: 120
+    containers:
+      migrate:
+        args: [migrate]
+        env: &env
+          PORT:
+            value: "8080"
+          METRICS_PORT:
+            value: "9090"
+          LOG_LEVEL:
+            value: info
+          SHUTDOWN_DELAY_SECS:
+            value: "5"
+          REQUEST_TIMEOUT_SECS:
+            value: "20"
+        resources: &resources
+          requests:
+            cpu: 50m
+            memory: 96Mi
+          limits:
+            memory: 192Mi
+
 containers:
   app:
     ports:
@@ -7,18 +37,7 @@ containers:
         port: 8080
       metrics:
         port: 9090
-    env:
-      PORT:
-        value: "8080"
-      METRICS_PORT:
-        value: "9090"
-      LOG_LEVEL:
-        value: info
-      SHUTDOWN_DELAY_SECS:
-        value: "5"
-      # With the delay above it has to fit in terminationGracePeriodSeconds, 30 unless set.
-      REQUEST_TIMEOUT_SECS:
-        value: "20"
+    env: *env
     healthChecks:
       liveness:
         httpGet:
@@ -31,12 +50,7 @@ containers:
           port: http
         periodSeconds: 5
     # Requests and a memory limit, no CPU limit.
-    resources:
-      requests:
-        cpu: 50m
-        memory: 96Mi
-      limits:
-        memory: 192Mi
+    resources: *resources
     securityContext:
       runAsNonRoot: true
       readOnlyRootFilesystem: true
diff --git a/migrations/0001_greetings.sql b/migrations/0001_greetings.sql
new file mode 100644
index 0000000..1a09209
--- /dev/null
+++ b/migrations/0001_greetings.sql
@@ -0,0 +1,5 @@
+CREATE TABLE greetings (
+    id         bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
+    name       text        NOT NULL,
+    created_at timestamptz NOT NULL DEFAULT now()
+);
diff --git a/src/config.ts b/src/config.ts
index 4957667..ac8d83a 100644
--- a/src/config.ts
+++ b/src/config.ts
@@ -9,6 +9,8 @@ export interface Config {
   readonly port: number;
   readonly metricsPort: number;
   readonly logLevel: LogLevel;
+  /** Address and password of the database; the platform sets it. Never logged. */
+  readonly databaseUrl: string;
   /**
    * How long to keep serving after SIGTERM with /readyz failing, so that the endpoint is removed from the
    * Service before connections are refused.
@@ -32,6 +34,7 @@ export function readConfig(env: Environment): Config {
     port: parsed(env, 'PORT', parsePort),
     metricsPort: parsed(env, 'METRICS_PORT', parsePort),
     logLevel: parsed(env, 'LOG_LEVEL', parseLevel),
+    databaseUrl: setting(env, 'DATABASE_URL'),
     shutdownDelayMs: parsed(env, 'SHUTDOWN_DELAY_SECS', parseSeconds),
     requestTimeoutMs: parsed(env, 'REQUEST_TIMEOUT_SECS', parsePositiveSeconds),
   };
diff --git a/src/main.ts b/src/main.ts
index ae79818..e87e926 100644
--- a/src/main.ts
+++ b/src/main.ts
@@ -7,6 +7,7 @@ import { newApp } from './app.ts';
 import { readConfig, type Config } from './config.ts';
 import { newLogger } from './log.ts';
 import { newMetrics, newMetricsServer } from './metrics.ts';
+import { connect, migrate } from './store.ts';

 /** `[::]`: IPv6 and, with the Linux default bindv6only=0, IPv4 too. */
 const ALL_ADDRESSES = '::';
@@ -48,10 +49,14 @@ async function overdue(ms: number): Promise<never> {

 process.on('uncaughtException', fail);
 const args = process.argv.slice(2);
-if (args.length > 0) {
-  fail(new Error(`unknown arguments ${JSON.stringify(args)}`));
+const migrating = args.length === 1 && args[0] === 'migrate';
+if (args.length > 0 && !migrating) {
+  fail(new Error(`unknown arguments ${JSON.stringify(args)}; usage: main.js [migrate]`));
 }
 const config = readConfig(process.env);
-await serve(config, newLogger(config.logLevel, stdout));
+const logger = newLogger(config.logLevel, stdout);
+const db = await connect(config.databaseUrl, logger);
+await (migrating ? migrate(db) : serve(config, logger));
+await db.end();
 // The metrics listener stops with the process: scrapes need no draining.
 process.exit(0);
diff --git a/src/store.ts b/src/store.ts
new file mode 100644
index 0000000..163d4b8
--- /dev/null
+++ b/src/store.ts
@@ -0,0 +1,58 @@
+import { readdirSync, readFileSync } from 'node:fs';
+
+import { Pool } from 'pg';
+import type { Logger } from 'pino';
+
+/** Fails when the database does not answer, so that a version that cannot reach it never gets ready. */
+export async function connect(url: string, logger: Logger): Promise<Pool> {
+  const db = new Pool({
+    connectionString: url,
+    // Of one pod. Postgres takes 100, and a canary doubles the pods.
+    max: 5,
+    // A connection is not kept for ever: the database can move behind its name.
+    maxLifetimeSeconds: 30 * 60,
+    idleTimeoutMillis: 5 * 60_000,
+    // A request fails rather than wait longer for a connection.
+    connectionTimeoutMillis: 5_000,
+  });
+  // An idle connection that breaks is replaced; without a listener it would end the process.
+  db.on('error', (error) => {
+    logger.warn(error, 'an idle database connection broke');
+  });
+  await db.query('SELECT 1');
+  return db;
+}
+
+const DIRECTORY = new URL('../migrations/', import.meta.url);
+
+/**
+ * Applies the files of migrations/ that the database does not have yet, by name. During a canary and after a
+ * rollback the version before runs on the new schema: a migration only adds. What nothing uses any more goes
+ * in a later release.
+ */
+export async function migrate(db: Pool): Promise<void> {
+  const files = readdirSync(DIRECTORY)
+    .filter((file) => file.endsWith('.sql'))
+    .sort();
+  const client = await db.connect();
+  try {
+    await client.query('BEGIN');
+    // One at a time; the lock ends with the transaction.
+    await client.query('SELECT pg_advisory_xact_lock(1)');
+    await client.query(
+      'CREATE TABLE IF NOT EXISTS migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
+    );
+    for (const file of files) {
+      const added = await client.query('INSERT INTO migrations (name) VALUES ($1) ON CONFLICT DO NOTHING', [
+        file,
+      ]);
+      if (added.rowCount === 1) {
+        await client.query(readFileSync(new URL(file, DIRECTORY), 'utf8'));
+      }
+    }
+    await client.query('COMMIT');
+  } finally {
+    // The connection is closed and not reused: that also rolls back what was not committed.
+    client.release(true);
+  }
+}
diff --git a/test/config.test.ts b/test/config.test.ts
index ece1e87..2a23d1a 100644
--- a/test/config.test.ts
+++ b/test/config.test.ts
@@ -10,6 +10,7 @@ const COMPLETE: Environment = {
   PORT: '8080',
   METRICS_PORT: '9090',
   LOG_LEVEL: 'warn',
+  DATABASE_URL: 'postgresql://localhost/app',
   SHUTDOWN_DELAY_SECS: '2',
   REQUEST_TIMEOUT_SECS: '20',
 };
@@ -22,6 +23,7 @@ test('a complete configuration', () => {
     port: 8080,
     metricsPort: 9090,
     logLevel: 'warn',
+    databaseUrl: 'postgresql://localhost/app',
     shutdownDelayMs: 2_000,
     requestTimeoutMs: 20_000,
   });
```
