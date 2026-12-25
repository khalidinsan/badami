//! The database client against real engines. SQLite always runs. The servers
//! need a URL, with a user that may create databases:
//!
//! BADAMI_TEST_MYSQL=mysql://root:secret@127.0.0.1:3306/main_db
//! BADAMI_TEST_MARIADB=mysql://…  BADAMI_TEST_POSTGRES=postgresql://…
//! cargo test db_tests -- --ignored

use serde_json::{json, Value as JsonValue};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::db_connection::{
    open_server, open_sqlite, ConnectParams, DbClientState, DbConnection, DbPool, OpGuard,
};
use super::db_data::*;
use super::db_schema::*;
use super::db_session::{ErrorKind, Session};
use super::db_sql::Engine;
use super::db_transfer::*;

struct Db {
    state: Arc<DbClientState>,
    dir: PathBuf,
    /// A second database, which is not the default of the connection
    other: Option<&'static str>,
}

impl Drop for Db {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.dir).ok();
    }
}

fn temp_dir() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("badami-db-{:016x}", rand::random::<u64>()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

impl Db {
    async fn sqlite() -> Self {
        let dir = temp_dir();
        let path = dir.join("test.db");
        std::fs::write(&path, "").unwrap();
        let sqlite_file_path = Some(path.to_string_lossy().into_owned());
        let params = ConnectParams { sqlite_file_path, ..Default::default() };
        Self::with(dir, open_sqlite(&params).await.unwrap(), None)
    }

    async fn server(variable: &str) -> Self {
        let url = std::env::var(variable).unwrap_or_else(|_| panic!("{variable} is not set"));
        let url = reqwest::Url::parse(&url).unwrap();
        let params = ConnectParams {
            engine: url.scheme().into(),
            username: Some(url.username().into()),
            password: url.password().map(String::from),
            database_name: Some(url.path()[1..].into()),
            ..Default::default()
        };
        let host = url.host_str().unwrap();
        let pool = open_server(&params, host, url.port().unwrap(), 5).await.unwrap();
        let db = Self::with(temp_dir(), pool, Some("badami_other"));
        let setup: &[&str] = match db.engine() {
            Engine::MySql => &["DROP DATABASE IF EXISTS badami_other", "CREATE DATABASE badami_other"],
            _ => &["DROP SCHEMA IF EXISTS badami_other CASCADE", "CREATE SCHEMA badami_other"],
        };
        db.run_in(None, setup).await;
        db
    }

    fn with(dir: PathBuf, pool: DbPool, other: Option<&'static str>) -> Self {
        let state = Arc::new(DbClientState::new());
        let default_database = Some("main_db".into());
        state.insert(DbConnection { id: "c".into(), pool, default_database, tunnel: None });
        Self { state, dir, other }
    }

    fn op(&self) -> OpGuard {
        self.state.begin("c", None).unwrap()
    }

    fn engine(&self) -> Engine {
        self.op().connection.engine()
    }

    async fn script(&self, database: Option<&str>, sql: &[&str]) -> (Vec<StatementResult>, bool) {
        let statements: Vec<_> = sql.iter().map(|s| s.to_string()).collect();
        let results = Mutex::new(Vec::new());
        let op = self.op();
        let send = |r| results.lock().unwrap().push(r);
        let undone = run_script(&op, database, &statements, 1000, &send).await.unwrap();
        (results.into_inner().unwrap(), undone)
    }

    async fn run_in(&self, database: Option<&str>, sql: &[&str]) -> Vec<StatementResult> {
        let (results, _) = self.script(database, sql).await;
        for result in &results {
            assert_eq!(result.error, None, "{}", sql[result.index]);
        }
        results
    }

    async fn run(&self, sql: &[&str]) -> Vec<StatementResult> {
        self.run_in(self.other, sql).await
    }

    async fn rows(&self, sql: &str) -> Vec<Vec<JsonValue>> {
        self.run(&[sql]).await.pop().unwrap().rows
    }

    async fn page(&self, table: &str, change: impl FnOnce(&mut TableQuery)) -> TablePage {
        let mut query = TableQuery {
            pool_id: "c".into(),
            database: self.other.map(String::from),
            table: table.into(),
            filter: None,
            sort: None,
            page: 1,
            page_size: 100,
            operation_id: String::new(),
        };
        change(&mut query);
        let op = self.op();
        op.run(table_page(&op, &query)).await.unwrap()
    }

    async fn apply(&self, table: &str, changes: JsonValue) -> Result<u64, (String, JsonValue)> {
        let mut all = json!({ "updates": [], "inserts": [], "deletes": [] });
        all.as_object_mut().unwrap().extend(changes.as_object().unwrap().clone());
        let changes = serde_json::from_value(all).unwrap();
        let op = self.op();
        match apply_changes(&op, self.other, table, &changes).await {
            Ok(result) => Ok(result.rows_affected),
            Err((e, failed)) => Err((e.message, json!(failed))),
        }
    }

    fn file(&self, name: &str) -> String {
        self.dir.join(name).to_string_lossy().into_owned()
    }
}

fn values(pairs: &[(&str, JsonValue)]) -> JsonValue {
    pairs.iter().map(|(column, value)| json!({ "column": column, "value": value })).collect()
}

fn progress() -> Progress {
    Progress::new("t".into(), |_| {})
}

// ── Checks that hold for every engine ───────────────────────────────

async fn script_results(db: &Db) {
    let results = db
        .run(&[
            "-- it's a comment\nSELECT 1 AS a, 2 AS a -- end",
            "CREATE TABLE s (id INTEGER PRIMARY KEY, v VARCHAR(20))",
            "SELECT * FROM s",
            "INSERT INTO s VALUES (1, 'a'), (2, 'b'), (3, 'c')",
            "SELECT * FROM s ORDER BY id LIMIT 2",
            "UPDATE s SET v = 'x' WHERE id > 1",
        ])
        .await;
    assert_eq!(results[0].rows, [[json!(1), json!(2)]]);
    assert_eq!(results[0].rows_affected, None);
    assert!(results[1].columns.is_none());
    let empty = results[2].columns.as_ref().unwrap();
    assert_eq!(empty.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), ["id", "v"]);
    assert_eq!(results[3].rows_affected, Some(3));
    assert_eq!(results[4].rows.len(), 2);
    assert_eq!(results[5].rows_affected, Some(2));

    // Stops at the first error
    let (results, undone) =
        db.script(db.other, &["SELECT 1", "SELECT * FROM missing", "DELETE FROM s"]).await;
    assert_eq!(results.len(), 2);
    assert!(results[1].error.as_ref().unwrap().contains("missing"));
    assert!(!undone);
    assert_eq!(db.rows("SELECT COUNT(*) FROM s").await[0][0], 3);

    // An open transaction is undone and reported
    let (_, undone) = db.script(db.other, &["BEGIN", "DELETE FROM s"]).await;
    assert!(undone);
    assert_eq!(db.rows("SELECT COUNT(*) FROM s").await[0][0], 3);
    let (_, undone) = db.script(db.other, &["BEGIN", "DELETE FROM s WHERE id = 3", "COMMIT"]).await;
    assert!(!undone);
    assert_eq!(db.rows("SELECT COUNT(*) FROM s").await[0][0], 2);

    // Stops reading at the limit
    let digits = "(SELECT 0 AS n UNION SELECT 1 UNION SELECT 2 UNION SELECT 3 UNION SELECT 4 \
                  UNION SELECT 5 UNION SELECT 6 UNION SELECT 7 UNION SELECT 8 UNION SELECT 9)";
    let many = format!("SELECT a.n FROM {digits} a, {digits} b, {digits} c, {digits} d");
    let results = db.run(&[&many, "SELECT 5"]).await;
    assert_eq!((results[0].rows.len(), results[0].truncated), (1000, true));
    assert_eq!(results[1].rows, [[json!(5)]]);
}

async fn table_paging(db: &Db) {
    let empty = db.page("s2", |_| {}).await;
    assert_eq!(empty.columns.len(), 3);
    assert_eq!((empty.rows.len(), empty.total_rows), (0, Some(0)));
    assert_eq!(empty.primary_key, ["b", "a"]);

    let backslash = db.engine().text("a\\b");
    let insert = format!(
        "INSERT INTO s2 VALUES (1, 'x', '50%'), (2, 'x', '500'), (10, 'y', NULL), (3, 'it''s', {backslash})"
    );
    db.run(&[&insert]).await;
    let page = db.page("s2", |q| q.page_size = 2).await;
    assert_eq!((page.rows.len(), page.total_rows), (2, Some(4)));
    let page = db
        .page("s2", |q| q.sort = Some(Sort { column: "a".into(), descending: true }))
        .await;
    assert_eq!(page.rows[0][0], 10);

    let count = |column: &'static str, operator: FilterOperator, value: &'static str| async move {
        let filter = Filter { column: column.into(), operator, value: value.into() };
        let page = db.page("s2", |q| q.filter = Some(filter)).await;
        assert_eq!(page.total_rows, Some(page.rows.len() as u64));
        page.rows.len()
    };
    use FilterOperator::*;
    assert_eq!(count("c", Contains, "%").await, 1);
    assert_eq!(count("c", Contains, "\\").await, 1);
    assert_eq!(count("c", StartsWith, "50").await, 2);
    assert_eq!(count("c", IsNull, "").await, 1);
    assert_eq!(count("c", IsNotNull, "").await, 3);
    assert_eq!(count("a", Gt, "9").await, 1);
    assert_eq!(count("a", Contains, "1").await, 2);
    assert_eq!(count("b", Equals, "it's").await, 1);
    assert_eq!(count("b", NotEquals, "x").await, 2);
}

/// Works on `s2 (a INTEGER, b VARCHAR, c VARCHAR, PRIMARY KEY (b, a))`.
async fn changing_rows(db: &Db) {
    let key = |a: i32, b: &str| values(&[("a", json!(a)), ("b", json!(b))]);
    // Only the row with the full key
    let set = values(&[("c", json!("C:\\new\nline ' \" é"))]);
    let update = |k, set| json!({ "updates": [{ "key": k, "set": set }] });
    assert_eq!(db.apply("s2", update(key(1, "x"), set.clone())).await, Ok(1));
    assert_eq!(db.rows("SELECT c FROM s2 WHERE a = 1").await[0][0], "C:\\new\nline ' \" é");
    assert_eq!(db.rows("SELECT c FROM s2 WHERE a = 2").await[0][0], "500");
    // The same value again still matches one row
    assert_eq!(db.apply("s2", update(key(1, "x"), set)).await, Ok(1));
    // Empty text is not NULL
    db.apply("s2", update(key(1, "x"), values(&[("c", json!(""))]))).await.unwrap();
    assert_eq!(db.rows("SELECT c FROM s2 WHERE a = 1").await[0][0], "");
    let quoted = update(key(3, "it's"), values(&[("c", json!(null))]));
    assert_eq!(db.apply("s2", quoted).await, Ok(1));

    // Nothing is kept when one change fails
    let batch = json!({
        "updates": [
            { "key": key(1, "x"), "set": values(&[("c", json!("lost"))]) },
            { "key": key(99, "x"), "set": values(&[("c", json!("lost"))]) },
        ],
        "deletes": [key(2, "x")],
    });
    let (_, failed) = db.apply("s2", batch).await.unwrap_err();
    assert_eq!(failed, json!(["update", 1]));
    assert_eq!(db.rows("SELECT COUNT(*) FROM s2 WHERE c = 'lost'").await[0][0], 0);
    assert_eq!(db.rows("SELECT COUNT(*) FROM s2").await[0][0], 4);

    // A new row can take the key of a deleted one
    let replace = json!({
        "deletes": [key(2, "x")],
        "inserts": [values(&[("a", json!(2)), ("b", json!("x")), ("c", json!("new"))])],
    });
    assert_eq!(db.apply("s2", replace).await, Ok(2));

    let duplicate = json!({ "inserts": [values(&[("a", json!(2)), ("b", json!("x"))])] });
    let (_, failed) = db.apply("s2", duplicate).await.unwrap_err();
    assert_eq!(failed, json!(["insert", 0]));
    let part = json!({ "deletes": [values(&[("a", json!(2))])] });
    assert!(db.apply("s2", part).await.unwrap_err().0.contains("\"b\" is missing"));

    // Without a key only inserts work
    db.run(&["CREATE TABLE nokey (a INTEGER, b VARCHAR(9) DEFAULT 'd')"]).await;
    assert!(db.page("nokey", |_| {}).await.primary_key.is_empty());
    db.apply("nokey", json!({ "inserts": [values(&[("a", json!("7"))]), []] })).await.unwrap();
    let rows = db.rows("SELECT a, b FROM nokey ORDER BY a IS NULL").await;
    assert_eq!(rows, [[json!(7), json!("d")], [json!(null), json!("d")]]);
    let delete = json!({ "deletes": [values(&[("a", json!(7))])] });
    assert!(db.apply("nokey", delete).await.unwrap_err().0.contains("no primary key"));
}

async fn schema_changes(db: &Db) {
    db.run(&["CREATE TABLE \"we\"\"ird\" (a INTEGER)".replace('"', quote(db)).as_str()]).await;
    let name = format!("we{}ird", quote(db));
    let op = db.op();
    truncate_table(&op, db.other, &name).await.unwrap();
    drop_table(&op, db.other, &name).await.unwrap();
    assert!(drop_table(&op, db.other, &name).await.unwrap_err().message.contains("not exist"));
    let ddl: Vec<_> =
        ["CREATE TABLE d1 (a INTEGER)", "CREATE TABLE d1 (a INTEGER)", "CREATE TABLE d2 (a INTEGER)"]
            .map(String::from)
            .into();
    let result = execute_ddl(&op, db.other, &ddl).await.unwrap();
    assert_eq!(result.executed, 1);
    assert!(result.error.is_some());
    let tables = list_tables(&op, db.other).await.unwrap();
    assert!(tables.iter().any(|t| t.name == "d1") && !tables.iter().any(|t| t.name == "d2"));
}

fn quote(db: &Db) -> &'static str {
    if db.engine() == Engine::MySql { "`" } else { "\"" }
}

async fn csv_round_trip(db: &Db) {
    let backslash = db.engine().text("é\\");
    db.run(&[
        "CREATE TABLE people (id INTEGER PRIMARY KEY, name VARCHAR(50) NOT NULL, age INTEGER)",
        &format!("INSERT INTO people VALUES (1, 'A, \"B\"\nC', 5), (2, '', NULL), (3, {backslash}, 7)"),
    ])
    .await;
    let path = db.file("people.csv");
    let op = db.op();
    let source = ExportSource::Table { table: "people".into() };
    let result =
        export_rows(&op, db.other, &source, RowFormat::Csv, &path, &mut progress()).await.unwrap();
    assert_eq!((result.rows_exported, result.cancelled), (3, false));
    let content = std::fs::read_to_string(&path).unwrap();
    assert_eq!(content, "id,name,age\n1,\"A, \"\"B\"\"\nC\",5\n2,,\n3,é\\,7\n");

    let before = db.rows("SELECT * FROM people ORDER BY id").await;
    db.run(&["DELETE FROM people"]).await;
    let import = |path: &str, on_error| CsvImport {
        table: "people".into(),
        file_path: path.into(),
        column_mapping: ["id", "name", "age"].map(|c| (c.into(), c.into())).into(),
        skip_header: true,
        delimiter: None,
        on_error,
    };
    let result =
        import_csv(&op, db.other, &import(&path, OnError::Stop), &mut progress()).await.unwrap();
    assert_eq!((result.rows_imported, result.rows_failed), (3, 0), "{:?}", result.errors);
    assert_eq!(db.rows("SELECT * FROM people ORDER BY id").await, before);

    let bad = db.file("bad.csv");
    std::fs::write(&bad, "id,name,age\n10,ok,1\n1,duplicate,1\n11,short\n12,ok,2\n").unwrap();
    let result =
        import_csv(&op, db.other, &import(&bad, OnError::Stop), &mut progress()).await.unwrap();
    assert_eq!((result.rows_imported, result.rolled_back), (0, true));
    assert_eq!(db.rows("SELECT COUNT(*) FROM people").await[0][0], 3);
    let result =
        import_csv(&op, db.other, &import(&bad, OnError::Skip), &mut progress()).await.unwrap();
    assert_eq!((result.rows_imported, result.rows_failed, result.rolled_back), (2, 2, false));
    assert!(result.errors.iter().any(|e| e.starts_with("Line 3: ")), "{:?}", result.errors);
    assert!(result.errors.iter().any(|e| e.starts_with("Line 4: Has 2")), "{:?}", result.errors);

    // JSON keeps column order and both columns of the same name
    let path = db.file("people.json");
    let source = ExportSource::Query { sql: "SELECT id, name, id FROM people WHERE id = 3; -- x".into() };
    export_rows(&op, db.other, &source, RowFormat::Json, &path, &mut progress()).await.unwrap();
    let content = std::fs::read_to_string(&path).unwrap();
    assert_eq!(content, "[\n  {\"id\": 3, \"name\": \"é\\\\\", \"id_2\": 3}\n]\n");

    // A failed export leaves the old file alone
    let source = ExportSource::Query { sql: "SELECT * FROM missing".into() };
    export_rows(&op, db.other, &source, RowFormat::Json, &path, &mut progress()).await.unwrap_err();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), content);
    assert_no_partial_files(&db.dir);
}

fn assert_no_partial_files(dir: &Path) {
    let names = std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name());
    assert!(!names.into_iter().any(|n| n.to_string_lossy().ends_with(".part")));
}

/// Dump tables, load them twice in the same place, and compare the rows.
async fn dump_round_trip(db: &Db, tables: &[&str], compress: bool) {
    let op = db.op();
    let mut before = Vec::new();
    for table in tables {
        before.push(db.page(table, |_| {}).await.rows);
    }
    let names: Vec<_> = tables.iter().map(|t| t.to_string()).collect();
    let path = db.file("dump.sql.gz");
    let result = export_sql(&op, db.other, &names, &path, true, compress, &mut progress())
        .await
        .unwrap();
    assert!(result.rows_exported > 0);
    let preview = preview_sql(Path::new(&path), db.engine()).unwrap();
    let first_table = tables[0].to_string();
    assert!(preview.destroys.contains(&first_table), "{:?}", preview.destroys);
    for _ in 0..2 {
        let result = import_sql(&op, db.other, &path, true, &mut progress()).await.unwrap();
        assert_eq!(result.errors, Vec::<String>::new());
        assert_eq!(result.rows_imported, preview.statements as u64);
    }
    for (table, rows) in tables.iter().zip(before) {
        assert_eq!(db.page(table, |_| {}).await.rows, rows, "{table}");
    }
}

async fn failed_sql_import(db: &Db, expect_undone: bool) {
    let path = db.file("bad.sql");
    let sql = "BEGIN;\nCREATE TABLE imp (a INTEGER);\nINSERT INTO imp VALUES (1);\nCOMMIT;\n\
               INSERT INTO nowhere VALUES (1);\nINSERT INTO imp VALUES (2);\n";
    std::fs::write(&path, sql).unwrap();
    let op = db.op();
    let result = import_sql(&op, db.other, &path, true, &mut progress()).await.unwrap();
    assert_eq!((result.rolled_back, result.rows_failed), (expect_undone, 1));
    let exists = list_tables(&op, db.other).await.unwrap().iter().any(|t| t.name == "imp");
    assert_eq!(exists, !expect_undone);
    if exists {
        drop_table(&op, db.other, "imp").await.unwrap();
    }
    let result = import_sql(&op, db.other, &path, false, &mut progress()).await.unwrap();
    assert_eq!((result.rows_imported, result.rows_failed), (5, 1), "{:?}", result.errors);
    assert_eq!(db.rows("SELECT COUNT(*) FROM imp").await[0][0], 2);
}

/// On its own task, as the UI does it: SQLite blocks the task it runs on.
fn cancel_later(db: &Db, id: &'static str) -> tokio::task::JoinHandle<Result<(), String>> {
    let state = db.state.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(500)).await;
        // Other work can start meanwhile
        let op = state.begin("c", None).unwrap();
        Session::pooled(&op).await.unwrap().rows("SELECT 1").await.unwrap();
        state.cancel(id).await
    })
}

/// `slow` must run for much longer than this check waits.
async fn cancelling(db: &Db, slow: &str) {
    let statements = ["SELECT 1".to_string(), slow.to_string(), "SELECT 2".to_string()];
    let results = Mutex::new(Vec::new());
    let send = |r: StatementResult| results.lock().unwrap().push(r);
    let start = Instant::now();
    let op = db.state.begin("c", Some("slow".into())).unwrap();
    let cancel = cancel_later(db, "slow");
    run_script(&op, db.other, &statements, 10, &send).await.unwrap();
    drop(op);
    cancel.await.unwrap().unwrap();
    assert!(start.elapsed() < Duration::from_secs(4), "took {:?}", start.elapsed());
    let results = results.into_inner().unwrap();
    assert_eq!(results.len(), 2);
    assert!(results[1].cancelled && results[1].index == 1);

    // A cancelled export leaves no file
    let path = db.file("slow.csv");
    let op = db.state.begin("c", Some("export".into())).unwrap();
    let source = ExportSource::Query { sql: slow.into() };
    let mut progress = progress();
    let cancel = cancel_later(db, "export");
    let export = export_rows(&op, db.other, &source, RowFormat::Csv, &path, &mut progress);
    assert!(export.await.unwrap().cancelled);
    drop(op);
    cancel.await.unwrap().unwrap();
    assert!(!Path::new(&path).exists());
    assert_no_partial_files(&db.dir);

    // A count that takes too long is given up, and the session still works
    let op = db.op();
    let mut session = Session::pooled(&op).await.unwrap();
    let count = session.count_within(slow, Duration::from_millis(300)).await.unwrap();
    assert_eq!(count, None);
    assert_eq!(session.rows("SELECT 1").await.unwrap(), [[json!(1)]]);
}

async fn everything(db: &Db) {
    Box::pin(script_results(db)).await;
    db.run(&["CREATE TABLE s2 (a INTEGER, b VARCHAR(20), c VARCHAR(200), PRIMARY KEY (b, a))"]).await;
    Box::pin(table_paging(db)).await;
    Box::pin(changing_rows(db)).await;
    Box::pin(schema_changes(db)).await;
    Box::pin(csv_round_trip(db)).await;
    dump_round_trip(db, &["s2", "nokey", "people"], false).await;
}

// ── SQLite ──────────────────────────────────────────────────────────

#[tokio::test(flavor = "multi_thread")]
async fn sqlite_everything() {
    let db = Db::sqlite().await;
    Box::pin(everything(&db)).await;
    failed_sql_import(&db, true).await;
    Box::pin(waiting_for_a_lock(&db)).await;
    cancelling(
        &db,
        "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n) SELECT COUNT(*) FROM n",
    )
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn sqlite_values_and_dump() {
    let db = Db::sqlite().await;
    db.run(&[
        "CREATE TABLE parent (id INTEGER PRIMARY KEY, x)",
        "CREATE TABLE v (id INTEGER PRIMARY KEY, big BIGINT, r REAL, t TEXT, b BLOB, dyn, \
         up TEXT GENERATED ALWAYS AS (upper(t)) STORED, parent_id INTEGER REFERENCES parent)",
        "CREATE TRIGGER tr AFTER INSERT ON parent BEGIN UPDATE v SET t = 'x;y' WHERE id = -1; END",
        "CREATE INDEX v_t ON v (t)",
        "INSERT INTO parent VALUES (1, 'p')",
        "INSERT INTO v (id, big, r, t, b, dyn, parent_id) VALUES \
         (1, 9223372036854775807, 1.5, 'it''s;', X'00FF', '5', 1), \
         (2, 5, 9e999, '', X'', 5, NULL), (3, NULL, NULL, CAST(X'FF41' AS TEXT), 'text', X'01', 1)",
        "CREATE VIEW vw AS SELECT id FROM v",
    ])
    .await;
    let page = db.page("v", |_| {}).await;
    assert_eq!(
        page.rows[0],
        [
            json!(1), json!("9223372036854775807"), json!(1.5), json!("it's;"), json!("0x00FF"),
            json!("5"), json!("IT'S;"), json!(1)
        ]
    );
    assert_eq!(page.rows[1][2], "Infinity");
    assert_eq!(page.rows[1][5], 5);
    // Text that is not UTF-8 must not end in a panic
    assert_eq!(page.rows[2][3], "\u{FFFD}A");
    assert_eq!(page.columns[1].type_name, "BIGINT");
    db.run(&["DELETE FROM v WHERE id = 3"]).await;

    let op = db.op();
    let structure = table_structure(&op, None, "v").await.unwrap();
    assert_eq!(structure.columns[0].extra.as_deref(), Some("auto_increment"));
    assert_eq!(structure.columns[6].extra.as_deref(), Some("generated"));
    assert_eq!(structure.foreign_keys[0].ref_column, "id");
    assert_eq!(structure.indexes[0].columns, ["t"]);
    assert_eq!(er_schema(&op, None).await.unwrap()[1].foreign_keys[0].ref_table, "parent");
    dump_round_trip(&db, &["v", "parent", "vw"], true).await;
    let types = db.rows("SELECT typeof(dyn), typeof(b), r FROM v ORDER BY id").await;
    assert_eq!(types[0][..2], [json!("text"), json!("blob")]);
    assert_eq!(types[1], [json!("integer"), json!("blob"), json!("Infinity")]);
    drop_table(&op, None, "vw").await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn sqlite_missing_file_is_not_created() {
    let dir = temp_dir();
    let path = dir.join("typo.db");
    let sqlite_file_path = Some(path.to_string_lossy().into_owned());
    let params = ConnectParams { sqlite_file_path, ..Default::default() };
    assert!(open_sqlite(&params).await.is_err());
    assert!(!path.exists());
    std::fs::remove_dir_all(dir).ok();
}

// ── MySQL and MariaDB ───────────────────────────────────────────────

async fn mysql_family(variable: &str) {
    let db = Db::server(variable).await;
    Box::pin(everything(&db)).await;
    failed_sql_import(&db, false).await;
    Box::pin(waiting_for_a_lock(&db)).await;
    // SLEEP would end normally when it is stopped
    let columns = "information_schema.COLUMNS";
    let slow = format!("SELECT COUNT(*) FROM {columns} a, {columns} b, {columns} c, {columns} d");
    cancelling(&db, &slow).await;

    // Statements run in the chosen database, not in the default one
    let row = &db.rows("SELECT DATABASE()").await[0];
    assert_eq!(row[0], "badami_other");
    assert_eq!(db.run_in(None, &["SELECT DATABASE()"]).await[0].rows[0][0], "main_db");
    let op = db.op();
    let databases = list_databases(&op).await.unwrap();
    assert_eq!(databases.iter().find(|d| d.is_default).unwrap().name, "main_db");

    db.run(&[
        "CREATE TABLE types (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, t1 TINYINT(1), tu TINYINT UNSIGNED, \
         bu BIGINT UNSIGNED, bi BIGINT, de DECIMAL(30,10), f FLOAT, d DOUBLE, bt BIT(10), dt DATE, \
         dtm DATETIME(3), ts TIMESTAMP NULL, tm TIME, y YEAR, js JSON, bin BINARY(3), bl BLOB, \
         e ENUM('a','b'), s SET('x','y'), tx TEXT, g POINT, \
         gen INT GENERATED ALWAYS AS (t1 + 196) STORED)",
        "INSERT INTO types (id, t1, tu, bu, bi, de, f, d, bt, dt, dtm, ts, tm, y, js, bin, bl, e, s, tx, g) VALUES \
         (200, 5, 255, 18446744073709551615, -9223372036854775808, 12345678901234567890.0123456789, 1.1, \
          2.5e300, b'1000000001', '2024-02-29', '2024-02-29 12:00:00.123', '2024-02-29 12:00:00', '-100:00:01', \
          2024, '{\"a\": 1}', x'00FF01', x'FFFE00275C', 'b', 'x,y', 'it''s \\\\ ok', ST_GeomFromText('POINT(1 2)'))",
        "INSERT INTO types (id, t1) VALUES (5, 0)",
    ])
    .await;
    let page = db.page("types", |_| {}).await;
    assert_eq!(page.rows[0][0], 5);
    assert!(page.rows[0][2..21].iter().all(JsonValue::is_null));
    let row = &page.rows[1];
    let expected = [
        json!(200), json!(5), json!(255), json!("18446744073709551615"), json!("-9223372036854775808"),
        json!("12345678901234567890.0123456789"), json!(1.1), json!(2.5e300), json!(513), json!("2024-02-29"),
        json!("2024-02-29 12:00:00.123"), json!("2024-02-29 12:00:00"), json!("-100:00:01"), json!(2024),
        json!("{\"a\": 1}"), json!("0x00FF01"), json!("0xFFFE00275C"), json!("b"), json!("x,y"),
        json!("it's \\ ok"),
    ];
    for (i, value) in expected.iter().enumerate() {
        assert_eq!(&row[i], value, "{}", page.columns[i].name);
    }
    assert!(row[20].as_str().unwrap().starts_with("0x"));
    assert_eq!(row[21], 201);
    assert_eq!(page.columns[1].type_name, "TINYINT(1)");
    assert_eq!(page.columns[3].type_name, "BIGINT UNSIGNED");

    // Write every value back as it was shown, and as typed text
    let key = values(&[("id", json!(200))]);
    let set: Vec<_> = (1..21).map(|i| (page.columns[i].name.as_str(), row[i].clone())).collect();
    let update = json!({ "updates": [{ "key": key, "set": values(&set) }] });
    assert_eq!(db.apply("types", update).await, Ok(1));
    assert_eq!(&db.page("types", |_| {}).await.rows[1], row);
    let typed: Vec<_> = (1..9)
        .map(|i| (page.columns[i].name.as_str(), json!(row[i].as_str().map_or(row[i].to_string(), String::from))))
        .collect();
    let update = json!({ "updates": [{ "key": key, "set": values(&typed) }] });
    assert_eq!(db.apply("types", update).await, Ok(1));
    assert_eq!(&db.page("types", |_| {}).await.rows[1], row);
    // Refused, not stored as something else
    let wrong = json!({ "updates": [{ "key": key, "set": values(&[("tu", json!("abc"))]) }] });
    assert!(db.apply("types", wrong).await.is_err());

    db.run(&[
        "CREATE TABLE child (id INT PRIMARY KEY, type_id INT UNSIGNED, KEY k (type_id), \
         CONSTRAINT fk1 FOREIGN KEY (type_id) REFERENCES types (id) ON DELETE CASCADE)",
        "CREATE TRIGGER trg BEFORE INSERT ON child FOR EACH ROW BEGIN SET NEW.id = NEW.id; SET @x = 'a;b'; END",
        "INSERT INTO child VALUES (1, 200)",
        "CREATE VIEW vw AS SELECT id FROM types",
        "CREATE PROCEDURE two() BEGIN SELECT 1; SELECT 2; END",
    ])
    .await;
    let structure = table_structure(&op, db.other, "child").await.unwrap();
    assert_eq!(structure.foreign_keys[0].on_delete.as_deref(), Some("CASCADE"));
    assert_eq!(structure.indexes[0].index_type, "PRIMARY");
    let results = db.run(&["CALL two()", "SHOW TABLES", "EXPLAIN SELECT * FROM types", "DESCRIBE types"]).await;
    assert_eq!(results.iter().map(|r| r.index).collect::<Vec<_>>(), [0, 0, 1, 2, 3]);
    dump_round_trip(&db, &["types", "vw", "child"], true).await;
    assert_eq!(db.rows("SHOW TRIGGERS").await.len(), 1);

    // MyISAM can't roll back, and the user is told so
    db.run(&["CREATE TABLE my (id INT PRIMARY KEY, v INT) ENGINE=MyISAM", "INSERT INTO my VALUES (1, 1)"]).await;
    let batch = json!({ "updates": [
        { "key": values(&[("id", json!(1))]), "set": values(&[("v", json!(2))]) },
        { "key": values(&[("id", json!(9))]), "set": values(&[("v", json!(2))]) },
    ]});
    assert!(db.apply("my", batch).await.unwrap_err().0.contains("does not support transactions"));

    lost_connection(&db, "KILL CONNECTION_ID()").await;
}

/// `end_me` ends the connection that runs it. The server is still there, so
/// this must not count as a lost server.
async fn lost_connection(db: &Db, end_me: &str) {
    let op = db.op();
    let error = execute_ddl(&op, db.other, &[end_me.into()]).await;
    if let Err(e) = error {
        assert_ne!(e.kind, ErrorKind::Lost);
    }
    assert_eq!(db.rows("SELECT 1").await, [[json!(1)]]);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs BADAMI_TEST_MYSQL"]
async fn mysql() {
    mysql_family("BADAMI_TEST_MYSQL").await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs BADAMI_TEST_MARIADB"]
async fn mariadb() {
    mysql_family("BADAMI_TEST_MARIADB").await;
}

// ── Postgres ────────────────────────────────────────────────────────

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs BADAMI_TEST_POSTGRES"]
async fn postgres() {
    let db = Db::server("BADAMI_TEST_POSTGRES").await;
    Box::pin(everything(&db)).await;
    failed_sql_import(&db, true).await;
    Box::pin(waiting_for_a_lock(&db)).await;
    cancelling(&db, "SELECT 1 FROM pg_sleep(20)").await;

    let op = db.op();
    let schemas = list_databases(&op).await.unwrap();
    assert_eq!(schemas.iter().find(|d| d.is_default).unwrap().name, "public");
    assert!(schemas.iter().all(|d| d.kind == "schema" && !d.name.starts_with("pg_")));

    db.run(&[
        "CREATE TYPE mood AS ENUM ('sad', 'it''s ok')",
        "CREATE DOMAIN posint AS integer CHECK (VALUE > 0)",
        "CREATE TABLE types (id bigserial PRIMARY KEY, i2 int2, i8 int8, f4 float4, f8 float8, n numeric(30,10), \
         b bool, t text, vc varchar(9), ch char(3), by bytea, d date, ts timestamp, tz timestamptz, tm time, \
         iv interval, u uuid, j json, jb jsonb, ia int[], ta text[], m mood, ma mood[], ip inet, r int4range, \
         mo money, bi bit(3), po posint, x xml, pt point, \
         g int GENERATED ALWAYS AS (i2 + 1) STORED, CONSTRAINT chk CHECK (i2 < 30000))",
        "INSERT INTO types (id, i2, i8, f4, f8, n, b, t, vc, ch, by, d, ts, tz, tm, iv, u, j, jb, ia, ta, m, ma, \
         ip, r, mo, bi, po, x, pt) VALUES (1, 2, 9223372036854775807, 1.1, 'NaN', 12345678901234567890.5, true, \
         E'it''s \\\\ ok\\n', '', 'a', '\\x00ff', '2024-02-29', '2024-02-29 12:00:00.5', \
         '2024-02-29 12:00:00+07', '12:00', '1 day 2 hours', '00000000-0000-0000-0000-000000000001', \
         '{\"a\":  1}', '{\"a\": 1}', '{1,NULL,3}', '{\"a b\",\"c\"}', 'it''s ok', '{sad}', '10.0.0.1', '[1,5)', \
         12.5, '101', 7, '<a/>', '(1,2)')",
        "INSERT INTO types (id) VALUES (2)",
        "SELECT setval('types_id_seq', 40)",
    ])
    .await;
    let page = db.page("types", |_| {}).await;
    let row = &page.rows[0];
    let expected = [
        json!(1), json!(2), json!("9223372036854775807"), json!(1.1), json!("NaN"),
        json!("12345678901234567890.5000000000"), json!(true), json!("it's \\ ok\n"), json!(""), json!("a  "),
        json!("\\x00ff"), json!("2024-02-29"), json!("2024-02-29 12:00:00.5"), json!("2024-02-29 05:00:00+00"),
        json!("12:00:00"), json!("1 day 02:00:00"), json!("00000000-0000-0000-0000-000000000001"),
        json!("{\"a\":  1}"), json!("{\"a\": 1}"), json!("{1,NULL,3}"), json!("{\"a b\",c}"), json!("it's ok"),
        json!("{sad}"), json!("10.0.0.1"), json!("[1,5)"), json!("$12.50"), json!("101"), json!(7), json!("<a/>"),
        json!("(1,2)"), json!(3),
    ];
    for (i, value) in expected.iter().enumerate() {
        assert_eq!(&row[i], value, "{}", page.columns[i].name);
    }
    assert!(page.rows[1][1..].iter().all(JsonValue::is_null));

    let results = db.run(&["SELECT m, ma, i8 FROM types", "SELECT m, ma FROM types WHERE false"]).await;
    let types = |i: usize| {
        let columns = results[i].columns.as_ref().unwrap();
        columns.iter().map(|c| c.type_name.to_lowercase()).collect::<Vec<_>>()
    };
    assert_eq!(types(0), ["mood", "mood[]", "int8"]);
    assert_eq!(types(1), ["mood", "mood[]"]);

    let key = values(&[("id", json!(1))]);
    let set: Vec<_> = (1..30).map(|i| (page.columns[i].name.as_str(), row[i].clone())).collect();
    let typed: Vec<_> = set
        .iter()
        .map(|(c, v)| (*c, json!(v.as_str().map_or(v.to_string(), String::from))))
        .collect();
    for set in [set, typed] {
        let update = json!({ "updates": [{ "key": key, "set": values(&set) }] });
        assert_eq!(db.apply("types", update).await, Ok(1));
        assert_eq!(&db.page("types", |_| {}).await.rows[0], row);
    }

    db.run(&[
        "CREATE TABLE a (id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY, b_id int, UNIQUE (id, b_id))",
        "CREATE TABLE b (id int PRIMARY KEY, a_id int REFERENCES a (id) ON DELETE CASCADE)",
        "INSERT INTO a (b_id) VALUES (1)",
        "INSERT INTO b VALUES (1, 1)",
        "ALTER TABLE a ADD CONSTRAINT to_b FOREIGN KEY (b_id) REFERENCES b (id)",
        "CREATE INDEX b_idx ON b (lower(a_id::text)) WHERE id > 0",
        "CREATE VIEW vw AS SELECT id FROM a",
        "CREATE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$",
        "CREATE TRIGGER trg BEFORE INSERT ON b FOR EACH ROW EXECUTE FUNCTION f()",
    ])
    .await;
    let structure = table_structure(&op, db.other, "a").await.unwrap();
    assert_eq!(structure.columns[0].extra.as_deref(), Some("identity"));
    assert_eq!(structure.foreign_keys[0].ref_table, "b");
    let index = table_structure(&op, db.other, "b").await.unwrap().indexes;
    assert_eq!(index[1].columns, ["lower(a_id::text)"]);
    let er = er_schema(&op, db.other).await.unwrap();
    assert_eq!(er.iter().find(|t| t.name == "b").unwrap().foreign_keys.len(), 1);

    dump_round_trip(&db, &["types", "vw", "b", "a"], true).await;
    // Numbering goes on where it was, and constraints and indexes are back
    let results = db
        .run(&[
            "INSERT INTO types DEFAULT VALUES RETURNING id",
            "INSERT INTO a (b_id) VALUES (NULL) RETURNING id",
            "SELECT count(*) FROM pg_indexes WHERE schemaname = 'badami_other' AND tablename IN ('a', 'b')",
        ])
        .await;
    assert_eq!(results[0].rows, [[json!(41)]]);
    assert_eq!(results[0].rows_affected, Some(1));
    assert_eq!(results[1].rows, [[json!(2)]]);
    assert_eq!(results[2].rows, [[json!(4)]]);
    assert_eq!(table_structure(&op, db.other, "a").await.unwrap().foreign_keys.len(), 1);

    // Functions of other schemas work in scripts, edits and CSV imports
    db.run_in(None, &[
        "CREATE OR REPLACE FUNCTION public.badami_f() RETURNS int LANGUAGE sql AS 'SELECT 7'",
    ])
    .await;
    db.run(&[
        "CREATE TABLE uses (id int PRIMARY KEY, v int)",
        "CREATE FUNCTION set_v() RETURNS trigger LANGUAGE plpgsql AS \
         $$ BEGIN NEW.v := badami_f(); RETURN NEW; END $$",
        "CREATE TRIGGER t BEFORE INSERT ON uses FOR EACH ROW EXECUTE FUNCTION set_v()",
    ])
    .await;
    assert_eq!(db.rows("SELECT badami_f(), current_schema()").await, [[json!(7), json!("badami_other")]]);
    db.apply("uses", json!({ "inserts": [values(&[("id", json!(1))])] })).await.unwrap();
    let path = db.file("uses.csv");
    std::fs::write(&path, "id\n2\n").unwrap();
    let import = CsvImport {
        table: "uses".into(),
        file_path: path,
        column_mapping: HashMap::from([("id".into(), "id".into())]),
        skip_header: true,
        delimiter: None,
        on_error: OnError::Stop,
    };
    let result = import_csv(&op, db.other, &import, &mut progress()).await.unwrap();
    assert_eq!(result.errors, Vec::<String>::new());
    assert_eq!(db.rows("SELECT v FROM uses").await, [[json!(7)], [json!(7)]]);

    // As pg_dump writes it
    let path = db.file("copy.sql");
    let sql = "\\restrict x\nSELECT pg_catalog.set_config('search_path', '', false);\n\
               CREATE TABLE badami_other.cp (a integer, b text);\n\
               COPY badami_other.cp (a, b) FROM stdin;\n1\tit's; ok\n2\t\\N\n\\.\n\n\
               ALTER TABLE ONLY badami_other.cp ADD PRIMARY KEY (a);\n\\unrestrict x\n";
    std::fs::write(&path, sql).unwrap();
    let result = import_sql(&op, db.other, &path, true, &mut progress()).await.unwrap();
    assert_eq!((result.errors, result.rows_imported), (Vec::new(), 4));
    assert_eq!(db.rows("SELECT * FROM cp ORDER BY a").await, [[json!(1), json!("it's; ok")], [json!(2), json!(null)]]);
    std::fs::write(&path, "COPY cp FROM stdin;\nbad\tx\n\\.\nSELECT 1;\n").unwrap();
    let result = import_sql(&op, db.other, &path, false, &mut progress()).await.unwrap();
    assert_eq!((result.rows_imported, result.rows_failed), (1, 1));
    std::fs::write(&path, "\\connect other\nSELECT 1;\n").unwrap();
    let result = import_sql(&op, db.other, &path, true, &mut progress()).await.unwrap();
    assert!(result.errors[0].contains("\\connect other is a psql command"));

    lost_connection(&db, "SELECT pg_terminate_backend(pg_backend_pid())").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_csv_can_map_columns_by_the_first_row() {
    let db = Db::sqlite().await;
    db.run(&["CREATE TABLE t (a INTEGER, b TEXT)"]).await;
    let path = db.file("no-header.csv");
    std::fs::write(&path, "1;x\n2;y\n").unwrap();
    let preview = preview_csv(&path, Some(";"), 5).unwrap();
    assert_eq!((preview.headers, preview.total_rows), (vec!["1".to_string(), "x".into()], 1));
    let import = CsvImport {
        table: "t".into(),
        file_path: path,
        column_mapping: HashMap::from([("1".into(), "a".into()), ("x".into(), "b".into())]),
        skip_header: false,
        delimiter: Some(";".into()),
        on_error: OnError::Stop,
    };
    let result = import_csv(&db.op(), None, &import, &mut progress()).await.unwrap();
    assert_eq!(result.rows_imported, 2, "{:?}", result.errors);
}

/// While another session holds a lock, changes fail in time and say why.
async fn waiting_for_a_lock(db: &Db) {
    db.run(&["CREATE TABLE lk (id INTEGER PRIMARY KEY, v INTEGER)", "INSERT INTO lk VALUES (1, 1)"])
        .await;
    let op = db.op();
    let mut other = Session::dedicated(&op, db.other).await.unwrap();
    other.exec("BEGIN").await.unwrap();
    other.exec("UPDATE lk SET v = 2 WHERE id = 1").await.unwrap();

    let start = Instant::now();
    let update = json!({ "updates": [
        { "key": values(&[("id", json!(1))]), "set": values(&[("v", json!(3))]) },
    ]});
    let (message, _) = db.apply("lk", update.clone()).await.unwrap_err();
    assert!(message.starts_with("Another session holds a lock"), "{message}");
    assert!(message.contains("your edits are kept"), "{message}");
    let sql = ["ALTER TABLE lk ADD COLUMN w INTEGER".to_string()];
    let ddl_op = db.op();
    let result = execute_ddl(&ddl_op, db.other, &sql).await.unwrap();
    let message = result.error.unwrap();
    assert!(message.starts_with("Another session holds a lock on this table"), "{message}");
    let error = truncate_table(&ddl_op, db.other, "lk").await.unwrap_err();
    assert!(error.message.starts_with("Another session holds a lock"), "{}", error.message);
    let error = drop_table(&ddl_op, db.other, "lk").await.unwrap_err();
    assert!(error.message.starts_with("Another session holds a lock"), "{}", error.message);
    assert!(start.elapsed() < Duration::from_secs(50), "took {:?}", start.elapsed());

    other.rollback().await;
    assert_eq!(db.apply("lk", update).await, Ok(1));
}

#[tokio::test(flavor = "multi_thread")]
async fn sqlite_text_in_untyped_columns_is_kept() {
    let db = Db::sqlite().await;
    db.run(&["CREATE TABLE t (id INTEGER PRIMARY KEY, a)"]).await;
    let insert = |v: &str| values(&[("a", json!(v))]);
    let rows = ["0812345678", "92233720368547758070", "1.50", "42"].map(insert);
    db.apply("t", json!({ "inserts": rows })).await.unwrap();
    let rows = db.rows("SELECT a FROM t ORDER BY id").await.concat();
    assert_eq!(rows, [json!("0812345678"), json!("92233720368547758070"), json!("1.50"), json!(42)]);
}
