//! SQL text for the database client: quoting, literals, and splitting scripts
//! into statements. Pure functions, no connection needed.

use serde_json::Value as JsonValue;
use std::borrow::Cow;
use std::ops::Range;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Engine {
    /// Also MariaDB
    MySql,
    Postgres,
    Sqlite,
}

// ── Quoting ─────────────────────────────────────────────────────────

pub fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push(DIGITS[(b >> 4) as usize] as char);
        out.push(DIGITS[(b & 15) as usize] as char);
    }
    out
}

/// The digits of a `0x…` value, when it is a whole number of bytes.
fn hex_digits(s: &str) -> Option<&str> {
    let digits = s.strip_prefix("0x")?;
    (digits.len() % 2 == 0 && digits.bytes().all(|b| b.is_ascii_hexdigit())).then_some(digits)
}

fn is_number(s: &str) -> bool {
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let s = s.strip_prefix(['-', '+']).unwrap_or(s);
    let (mantissa, exponent) = match s.split_once(['e', 'E']) {
        Some((m, e)) => (m, Some(e.strip_prefix(['-', '+']).unwrap_or(e))),
        None => (s, None),
    };
    let mantissa_ok = match mantissa.split_once('.') {
        Some((whole, fraction)) => (whole.is_empty() || digits(whole)) && digits(fraction),
        None => digits(mantissa),
    };
    mantissa_ok && exponent.is_none_or(digits)
}

/// Whether SQLite would give back the same text after storing it as a number.
/// Phone numbers, codes with leading zeros and very long numbers don't pass.
fn is_exact_number(s: &str) -> bool {
    s.parse::<i64>().is_ok_and(|n| n.to_string() == s)
        || s.contains('.') && s.parse::<f64>().is_ok_and(|n| n.is_finite() && n.to_string() == s)
}

/// How a column takes values that arrive as text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ValueClass {
    Number,
    Binary,
    /// SQLite column without a declared type: values keep the type they have
    Untyped,
    Other,
}

impl Engine {
    pub fn ident(self, name: &str) -> String {
        match self {
            Engine::MySql => format!("`{}`", name.replace('`', "``")),
            _ => format!("\"{}\"", name.replace('"', "\"\"")),
        }
    }

    /// A table name with its database or schema. SQLite has only one.
    pub fn table(self, database: Option<&str>, table: &str) -> String {
        match database {
            Some(db) if self != Engine::Sqlite => {
                format!("{}.{}", self.ident(db), self.ident(table))
            }
            _ => self.ident(table),
        }
    }

    /// A text literal that is right in every SQL mode of the server.
    pub fn text(self, s: &str) -> String {
        let quoted = || s.replace('\'', "''");
        match self {
            // Whether a backslash escapes depends on NO_BACKSLASH_ESCAPES
            Engine::MySql if s.contains('\\') => format!("_utf8mb4 x'{}'", hex(s.as_bytes())),
            Engine::Postgres if s.contains('\\') => {
                format!("E'{}'", quoted().replace('\\', "\\\\"))
            }
            Engine::Sqlite if s.contains('\0') => {
                format!("CAST(X'{}' AS TEXT)", hex(s.as_bytes()))
            }
            _ => format!("'{}'", quoted()),
        }
    }

    pub fn class(self, data_type: &str) -> ValueClass {
        let t = data_type.to_ascii_lowercase();
        let has = |parts: &[&str]| parts.iter().any(|p| t.contains(p));
        match self {
            // Quoted literals take the type of the column
            Engine::Postgres => ValueClass::Other,
            Engine::Sqlite if t.is_empty() => ValueClass::Untyped,
            Engine::Sqlite if t.contains("blob") => ValueClass::Binary,
            Engine::Sqlite => ValueClass::Other,
            Engine::MySql if has(&["blob", "binary", "geom", "point", "linestring", "polygon"]) => {
                ValueClass::Binary
            }
            Engine::MySql if t == "bit" || t == "year" => ValueClass::Number,
            Engine::MySql if has(&["int", "decimal", "float", "double"]) => ValueClass::Number,
            Engine::MySql => ValueClass::Other,
        }
    }

    /// A value from the UI or a CSV file as a literal for a column of `class`.
    pub fn literal(self, class: ValueClass, value: &JsonValue) -> String {
        match value {
            JsonValue::Null => "NULL".into(),
            JsonValue::Bool(b) if self == Engine::Postgres => format!("'{b}'"),
            JsonValue::Bool(b) => u8::from(*b).to_string(),
            // MySQL compares text with a bare number as numbers: '5a' = 5
            JsonValue::Number(n)
                if self == Engine::Sqlite || class == ValueClass::Number =>
            {
                n.to_string()
            }
            JsonValue::Number(n) => self.text(&n.to_string()),
            JsonValue::String(s) => match class {
                ValueClass::Number if is_number(s) => s.clone(),
                ValueClass::Untyped if is_exact_number(s) => s.clone(),
                ValueClass::Binary => match hex_digits(s) {
                    Some(digits) => format!("x'{digits}'"),
                    None => self.text(s),
                },
                _ => self.text(s),
            },
            other => self.text(&other.to_string()),
        }
    }

    /// The literal for a value typed into a filter. Unlike a write, the engine
    /// would not object to `number = 'abc'` but match the wrong rows.
    pub fn filter_literal(self, class: ValueClass, value: &str) -> Result<String, String> {
        if class == ValueClass::Number && !is_number(value) {
            return Err(format!("\"{value}\" is not a number."));
        }
        Ok(self.literal(class, &JsonValue::String(value.into())))
    }
}

/// `value` inside a LIKE pattern that uses `ESCAPE '!'`.
pub fn escape_like(value: &str) -> String {
    value.replace('!', "!!").replace('%', "!%").replace('_', "!_")
}

// ── Tokens ──────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Token {
    /// White space or a comment
    Blank,
    /// A string, quoted name, or dollar-quoted body
    Quoted,
    Word,
    Symbol,
}

struct Scanner<'a> {
    src: &'a [u8],
    pos: usize,
    engine: Engine,
    delimiter: Vec<u8>,
    /// Inside a MySQL `/*! … */`, whose content the server runs
    conditional: bool,
}

impl<'a> Scanner<'a> {
    fn new(src: &'a [u8], engine: Engine) -> Self {
        Self { src, pos: 0, engine, delimiter: b";".to_vec(), conditional: false }
    }

    fn at(&self, text: &[u8]) -> bool {
        self.src[self.pos..].starts_with(text)
    }

    fn peek(&self, ahead: usize) -> u8 {
        self.src.get(self.pos + ahead).copied().unwrap_or(0)
    }

    fn skip_past(&mut self, text: &[u8]) {
        self.pos = find(self.src, text, self.pos).map_or(self.src.len(), |i| i + text.len());
    }

    fn skip_line(&mut self) {
        self.skip_past(b"\n");
    }

    fn skip_string(&mut self, quote: u8, backslash: bool) {
        self.pos += 1;
        while self.pos < self.src.len() {
            match self.src[self.pos] {
                b'\\' if backslash => self.pos += 2,
                b if b == quote => {
                    self.pos += 1;
                    if self.peek(0) != quote || self.pos >= self.src.len() {
                        return;
                    }
                    self.pos += 1;
                }
                _ => self.pos += 1,
            }
        }
        self.pos = self.src.len();
    }

    fn skip_block_comment(&mut self) {
        self.pos += 2;
        if self.engine != Engine::Postgres {
            return self.skip_past(b"*/");
        }
        let mut depth = 1;
        while depth > 0 && self.pos < self.src.len() {
            if self.at(b"/*") {
                depth += 1;
                self.pos += 2;
            } else if self.at(b"*/") {
                depth -= 1;
                self.pos += 2;
            } else {
                self.pos += 1;
            }
        }
    }

    /// The `$tag$` that starts here, if any.
    fn dollar_tag(&self) -> Option<&'a [u8]> {
        let rest = &self.src[self.pos..];
        let len = rest[1..].iter().position(|b| !is_word(*b) || *b == b'$')?;
        (rest[len + 1] == b'$' && !rest[1].is_ascii_digit()).then(|| &rest[..len + 2])
    }

    fn at_delimiter(&self) -> bool {
        !self.conditional && self.at(&self.delimiter)
    }

    fn next(&mut self) -> Option<(Token, Range<usize>)> {
        let start = self.pos;
        let first = *self.src.get(start)?;
        let mysql = self.engine == Engine::MySql;
        let token = match first {
            b if b.is_ascii_whitespace() => {
                while self.peek(0).is_ascii_whitespace() {
                    self.pos += 1;
                }
                Token::Blank
            }
            b'-' if self.at(b"--")
                // `5--1` is a subtraction in MySQL
                && (!mysql || self.peek(2) <= b' ') =>
            {
                self.skip_line();
                Token::Blank
            }
            b'#' if mysql => {
                self.skip_line();
                Token::Blank
            }
            b'/' if mysql && (self.at(b"/*!") || self.at(b"/*M!")) => {
                self.conditional = true;
                self.pos += if self.at(b"/*!") { 3 } else { 4 };
                Token::Symbol
            }
            b'*' if self.conditional && self.at(b"*/") => {
                self.conditional = false;
                self.pos += 2;
                Token::Symbol
            }
            b'/' if self.at(b"/*") => {
                self.skip_block_comment();
                Token::Blank
            }
            b'\'' | b'"' => {
                self.skip_string(first, mysql);
                Token::Quoted
            }
            b'`' if self.engine != Engine::Postgres => {
                self.skip_string(b'`', false);
                Token::Quoted
            }
            b'[' if self.engine == Engine::Sqlite => {
                self.skip_past(b"]");
                Token::Quoted
            }
            b'$' if self.engine == Engine::Postgres && self.dollar_tag().is_some() => {
                let tag = self.dollar_tag().unwrap_or_default();
                self.pos += tag.len();
                self.skip_past(tag);
                Token::Quoted
            }
            b if is_word(b) => {
                // A delimiter such as $$ can directly follow a word
                while self.pos < self.src.len() && is_word(self.peek(0)) && !self.at_delimiter() {
                    self.pos += 1;
                }
                let escape_string = self.engine == Engine::Postgres
                    && matches!(&self.src[start..self.pos], b"e" | b"E")
                    && self.peek(0) == b'\'';
                if escape_string {
                    self.skip_string(b'\'', true);
                    Token::Quoted
                } else {
                    self.pos = self.pos.max(start + 1);
                    Token::Word
                }
            }
            _ => {
                self.pos += 1;
                Token::Symbol
            }
        };
        self.pos = self.pos.min(self.src.len());
        Some((token, start..self.pos))
    }
}

fn is_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$' || b >= 0x80
}

fn find(src: &[u8], text: &[u8], from: usize) -> Option<usize> {
    let first = *text.first()?;
    let mut pos = from;
    loop {
        pos += src.get(pos..)?.iter().position(|b| *b == first)?;
        if src[pos..].starts_with(text) {
            return Some(pos);
        }
        pos += 1;
    }
}

// ── Statements ──────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Statement<'a> {
    /// Without surrounding comments and without its delimiter
    Sql(&'a [u8]),
    /// `COPY … FROM stdin` and the data lines that follow it
    Copy { sql: &'a [u8], data: &'a [u8] },
    /// A line for the psql program, such as `\connect`
    ClientCommand(&'a [u8]),
}

pub struct Statements<'a>(Scanner<'a>);

/// Split a script into statements. Comments between them are left out.
pub fn statements(src: &[u8], engine: Engine) -> Statements<'_> {
    let src = src.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(src);
    Statements(Scanner::new(src, engine))
}

impl<'a> Statements<'a> {
    fn rest_of_line(&mut self) -> &'a [u8] {
        let start = self.0.pos;
        self.0.skip_line();
        self.0.src[start..self.0.pos].trim_ascii()
    }
}

impl<'a> Iterator for Statements<'a> {
    type Item = Statement<'a>;

    fn next(&mut self) -> Option<Statement<'a>> {
        let src = self.0.src;
        let mut span: Option<Range<usize>> = None;
        let mut words = 0;
        // Words that decide how the statement ends
        let mut creates = false;
        let mut compound = false;
        let mut depth = 0u32;
        let mut copies = false;
        let mut copy_data = false;
        let mut after_from = false;

        loop {
            if depth == 0 && self.0.pos < src.len() && self.0.at_delimiter() {
                self.0.pos += self.0.delimiter.len();
                if span.is_some() {
                    break;
                }
                continue;
            }
            if span.is_none() && self.0.engine == Engine::Postgres && self.0.at(b"\\") {
                let line = self.rest_of_line();
                // Guards that pg_dump adds for psql only
                if line.starts_with(b"\\restrict") || line.starts_with(b"\\unrestrict") {
                    continue;
                }
                return Some(Statement::ClientCommand(line));
            }
            let Some((token, range)) = self.0.next() else { break };
            if token == Token::Blank {
                continue;
            }
            let word = if token == Token::Word { &src[range.clone()] } else { b"" };
            let is = |text: &str| word.eq_ignore_ascii_case(text.as_bytes());

            if span.is_none() && self.0.engine == Engine::MySql && is("DELIMITER") {
                let line = self.rest_of_line();
                let end = line.iter().position(u8::is_ascii_whitespace).unwrap_or(line.len());
                if end > 0 {
                    self.0.delimiter = line[..end].to_vec();
                }
                continue;
            }

            span = Some(span.map_or(range.start, |s| s.start)..range.end);
            if token != Token::Word {
                continue;
            }
            words += 1;
            if words == 1 {
                creates = is("CREATE");
                copies = self.0.engine == Engine::Postgres && is("COPY");
            } else if creates && words <= 4 {
                compound |= match self.0.engine {
                    Engine::MySql => false,
                    Engine::Postgres => is("FUNCTION") || is("PROCEDURE"),
                    Engine::Sqlite => is("TRIGGER"),
                };
            }
            if compound && (is("BEGIN") || is("CASE")) {
                depth += 1;
            } else if compound && is("END") {
                depth = depth.saturating_sub(1);
            }
            copy_data |= copies && after_from && is("STDIN");
            after_from = is("FROM");
        }

        let sql = &src[span?];
        if !copy_data {
            return Some(Statement::Sql(sql));
        }
        self.0.skip_line();
        let start = self.0.pos;
        loop {
            let line_start = self.0.pos;
            if line_start >= src.len() || self.rest_of_line() == b"\\." {
                return Some(Statement::Copy { sql, data: &src[start..line_start] });
            }
        }
    }
}

/// The unquoted words of a statement in upper case, without comments.
pub fn words(sql: &str, engine: Engine) -> impl Iterator<Item = String> + '_ {
    let mut scanner = Scanner::new(sql.as_bytes(), engine);
    std::iter::from_fn(move || loop {
        let (token, range) = scanner.next()?;
        // Digits are the version in `/*!40101 SET … */`
        if token == Token::Word && !sql.as_bytes()[range.start].is_ascii_digit() {
            return Some(sql[range].to_ascii_uppercase());
        }
    })
}

pub fn first_word(sql: &str, engine: Engine) -> String {
    words(sql, engine).next().unwrap_or_default()
}

/// Whether a statement can return a result set.
pub fn can_return_rows(sql: &str, engine: Engine) -> bool {
    let mut words = words(sql, engine);
    match words.next().as_deref() {
        Some("INSERT" | "UPDATE" | "DELETE" | "MERGE" | "REPLACE") => {
            words.any(|w| w == "RETURNING")
        }
        Some(
            "SELECT" | "WITH" | "VALUES" | "TABLE" | "SHOW" | "EXPLAIN" | "DESCRIBE" | "DESC"
            | "PRAGMA" | "FETCH" | "CALL" | "EXECUTE" | "CHECK" | "ANALYZE" | "CHECKSUM" | "HELP",
        ) => true,
        _ => false,
    }
}

/// What a statement drops or empties, by name.
pub fn destroyed(sql: &str, engine: Engine) -> Vec<String> {
    let src = sql.as_bytes();
    let mut scanner = Scanner::new(src, engine);
    let mut whole = "";
    let mut seen = 0;
    let mut names = vec![String::new()];
    while let Some((token, range)) = scanner.next() {
        let text = &sql[range];
        let word = if token == Token::Word { text.to_ascii_uppercase() } else { String::new() };
        match (seen, word.as_str()) {
            _ if token == Token::Blank => continue,
            (0, "DROP" | "TRUNCATE") => seen = if word == "DROP" { 1 } else { 2 },
            // The opening and version of `/*!50001 DROP … */`
            (0, _) if token == Token::Symbol || word.starts_with(|c: char| c.is_ascii_digit()) => {}
            (0, _) => return Vec::new(),
            (1, "TABLE") => seen = 2,
            (1, "DATABASE" | "SCHEMA") => {
                whole = " (everything in it)";
                seen = 2;
            }
            (1, "TEMPORARY") => {}
            (1, _) => return Vec::new(),
            (_, "TABLE" | "IF" | "EXISTS" | "ONLY") => {}
            (_, "CASCADE" | "RESTRICT" | "RESTART" | "CONTINUE") => break,
            _ if text == "," => names.push(String::new()),
            _ if text == "*/" => break,
            _ => {
                let name = names.last_mut().expect("never empty");
                match token {
                    Token::Quoted => name.push_str(&unquote(text)),
                    _ => name.push_str(text),
                }
            }
        }
    }
    names.retain(|n| !n.is_empty());
    names.iter_mut().for_each(|n| n.push_str(whole));
    names
}

fn unquote(name: &str) -> String {
    let quote = &name[..1];
    name[1..name.len().max(2) - 1].replace(&quote.repeat(2), quote)
}

/// The character set that a MySQL `SET NAMES` statement chooses.
pub fn set_names(sql: &str, engine: Engine) -> Option<String> {
    let mut words = words(sql, engine);
    let is_names = engine == Engine::MySql
        && words.next().as_deref() == Some("SET")
        && words.next().as_deref() == Some("NAMES");
    words.next().filter(|_| is_names)
}

/// A statement as text. MySQL and MariaDB dumps hold the raw bytes of binary
/// columns, which are rewritten as hex. `utf8` tells that text in the script is
/// UTF-8, so a string that isn't must be binary. Anything else is refused.
pub fn statement_text(sql: &[u8], engine: Engine, utf8: bool) -> Result<Cow<'_, str>, String> {
    if let Ok(text) = std::str::from_utf8(sql) {
        return Ok(Cow::Borrowed(text));
    }
    let mut out = Vec::with_capacity(sql.len());
    let mut scanner = Scanner::new(sql, engine);
    let mut after_binary = false;
    while let Some((token, range)) = scanner.next() {
        let text = &sql[range];
        let binary = engine == Engine::MySql && (utf8 || after_binary);
        if binary && text[0] == b'\'' && std::str::from_utf8(text).is_err() {
            out.extend_from_slice(format!("x'{}'", hex(&unescape(text))).as_bytes());
        } else {
            out.extend_from_slice(text);
        }
        if token != Token::Blank {
            after_binary = text.eq_ignore_ascii_case(b"_binary");
        }
    }
    String::from_utf8(out)
        .map(Cow::Owned)
        .map_err(|_| "The text is not UTF-8. Save the file as UTF-8 and try again.".into())
}

/// The bytes that a quoted MySQL string stands for.
fn unescape(quoted: &[u8]) -> Vec<u8> {
    let inner = &quoted[1..quoted.len().max(2) - 1];
    let mut out = Vec::with_capacity(inner.len());
    let mut bytes = inner.iter().copied();
    while let Some(b) = bytes.next() {
        match b {
            b'\\' => match bytes.next() {
                Some(b'0') => out.push(0),
                Some(b'n') => out.push(b'\n'),
                Some(b'r') => out.push(b'\r'),
                Some(b't') => out.push(b'\t'),
                Some(b'b') => out.push(8),
                Some(b'Z') => out.push(26),
                Some(other) => out.push(other),
                None => {}
            },
            b'\'' => {
                bytes.next();
                out.push(b'\'');
            }
            _ => out.push(b),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use Engine::*;

    fn split(sql: &str, engine: Engine) -> Vec<String> {
        statements(sql.as_bytes(), engine)
            .map(|s| match s {
                Statement::Sql(sql) => String::from_utf8_lossy(sql).into_owned(),
                other => format!("{other:?}"),
            })
            .collect()
    }

    #[test]
    fn a_leading_comment_does_not_hide_the_statement() {
        let sql = "-- it's a table; really\nDROP TABLE a;\n/* it's; */ CREATE TABLE a (x int); -- end";
        for engine in [MySql, Postgres, Sqlite] {
            assert_eq!(split(sql, engine), ["DROP TABLE a", "CREATE TABLE a (x int)"]);
        }
    }

    #[test]
    fn delimiters_inside_quotes_do_not_split() {
        assert_eq!(split(r"SELECT 'a;''b', ';\\'; SELECT 2", MySql).len(), 2);
        assert_eq!(split(r"SELECT 'it\'s; ok'; SELECT 2", MySql).len(), 2);
        // A backslash is an ordinary character here
        assert_eq!(split(r"SELECT 'C:\'; SELECT 2", Postgres).len(), 2);
        assert_eq!(split(r"SELECT E'a\';b'; SELECT 2", Postgres).len(), 2);
        assert_eq!(split(r"SELECT 'C:\'; SELECT 2", Sqlite).len(), 2);
        assert_eq!(split("SELECT `a;b`, \"c;d\"; SELECT 2", MySql).len(), 2);
        assert_eq!(split("SELECT [a;b]; SELECT 2", Sqlite).len(), 2);
    }

    #[test]
    fn mysql_comment_rules() {
        assert_eq!(split("SELECT 5--1; # it's\nSELECT 2;", MySql), ["SELECT 5--1", "SELECT 2"]);
        // Kept, because the server runs the content
        assert_eq!(
            split("/*!40101 SET NAMES utf8 */;\nSELECT 1;", MySql),
            ["/*!40101 SET NAMES utf8 */", "SELECT 1"]
        );
        assert_eq!(first_word("/*!40101 SET NAMES utf8 */", MySql), "SET");
    }

    #[test]
    fn mysql_delimiter_command() {
        let sql = "DELIMITER ;;\n/*!50003 CREATE*/ /*!50003 TRIGGER t BEFORE INSERT ON a FOR EACH ROW \
                   BEGIN -- don't\n SET NEW.x = 1; END */;;\nDELIMITER ;\nSELECT 1;";
        let parts = split(sql, MySql);
        assert_eq!(parts.len(), 2);
        assert!(parts[0].ends_with("END */"));
        assert_eq!(parts[1], "SELECT 1");
        assert_eq!(
            split("delimiter $$\nCREATE PROCEDURE p() BEGIN SELECT 1; END$$\ndelimiter ;", MySql),
            ["CREATE PROCEDURE p() BEGIN SELECT 1; END"]
        );
    }

    #[test]
    fn postgres_bodies() {
        let sql = "CREATE FUNCTION f() RETURNS int AS $body$ BEGIN; RETURN $$a;$$; END $body$ LANGUAGE plpgsql;\
                   SELECT $1; SELECT a$b FROM t; /* a /* b; */ c; */ SELECT 4";
        assert_eq!(split(sql, Postgres).len(), 4);
        let atomic = "CREATE OR REPLACE FUNCTION f() RETURNS int BEGIN ATOMIC SELECT CASE WHEN true THEN 1 END; SELECT 2; END; SELECT 1";
        assert_eq!(split(atomic, Postgres).len(), 2);
    }

    #[test]
    fn sqlite_trigger() {
        let sql = "CREATE TEMP TRIGGER t AFTER INSERT ON a BEGIN UPDATE b SET x = CASE WHEN 1 THEN 2 END; DELETE FROM c; END; SELECT 1; BEGIN; END;";
        assert_eq!(split(sql, Sqlite).len(), 4);
    }

    #[test]
    fn postgres_copy_data_and_client_commands() {
        let sql = b"\\restrict abc\n\\connect shop\nCOPY public.t (a, b) FROM stdin;\n1\tit's; ok\n2\t\\N\n\\.\n\nSELECT 1;\nCOPY t FROM stdin;\n\\.\n";
        let parts: Vec<_> = statements(sql, Postgres).collect();
        assert_eq!(
            parts,
            [
                Statement::ClientCommand(b"\\connect shop"),
                Statement::Copy {
                    sql: b"COPY public.t (a, b) FROM stdin",
                    data: b"1\tit's; ok\n2\t\\N\n"
                },
                Statement::Sql(b"SELECT 1"),
                Statement::Copy { sql: b"COPY t FROM stdin", data: b"" },
            ]
        );
    }

    #[test]
    fn incomplete_input_ends() {
        for sql in ["", ";;", "SELECT 'a", "SELECT 'a\\", "/* a", "$a$ b", "$", "'", "SELECT 1$", "/*! a", "\\", "\u{FEFF}"] {
            for engine in [MySql, Postgres, Sqlite] {
                assert!(split(sql, engine).len() <= 1, "{sql}");
            }
        }
    }

    #[test]
    fn finds_what_a_file_destroys() {
        assert_eq!(destroyed("DROP TABLE IF EXISTS `a``b`, c.d CASCADE", MySql), ["a`b", "c.d"]);
        assert_eq!(destroyed("/*!50001 DROP TABLE IF EXISTS `v`*/", MySql), ["v"]);
        assert_eq!(destroyed("TRUNCATE ONLY \"x\".\"y\" RESTART IDENTITY", Postgres), ["x.y"]);
        assert_eq!(destroyed("DROP DATABASE shop", MySql), ["shop (everything in it)"]);
        assert!(destroyed("DROP INDEX i", Sqlite).is_empty());
        assert!(destroyed("SELECT 'DROP TABLE x'", Sqlite).is_empty());
    }

    #[test]
    fn names_and_text_are_quoted_per_engine() {
        assert_eq!(MySql.table(Some("a"), "b`c"), "`a`.`b``c`");
        assert_eq!(Postgres.table(Some("a"), "b\"c"), "\"a\".\"b\"\"c\"");
        assert_eq!(Sqlite.table(Some("main"), "t"), "\"t\"");
        assert_eq!(MySql.text("it's"), "'it''s'");
        assert_eq!(MySql.text("C:\\"), "_utf8mb4 x'433A5C'");
        assert_eq!(Postgres.text("C:\\'"), "E'C:\\\\'''");
        assert_eq!(Sqlite.text("C:\\"), "'C:\\'");
    }

    #[test]
    fn values_follow_the_column_type() {
        let number = ValueClass::Number;
        assert_eq!(MySql.literal(number, &json!("18446744073709551615")), "18446744073709551615");
        assert_eq!(MySql.literal(number, &json!("1.50")), "1.50");
        // Not a number: left to the server to refuse
        assert_eq!(MySql.literal(number, &json!("1 OR 1=1")), "'1 OR 1=1'");
        assert_eq!(MySql.literal(ValueClass::Other, &json!(5)), "'5'");
        assert_eq!(MySql.literal(ValueClass::Binary, &json!("0x00ff")), "x'00ff'");
        assert_eq!(MySql.literal(ValueClass::Binary, &json!("0xzz")), "'0xzz'");
        assert_eq!(Postgres.literal(ValueClass::Other, &json!(true)), "'true'");
        assert_eq!(Sqlite.literal(ValueClass::Other, &json!(5)), "5");
        for (value, literal) in [("5", "5"), ("-1.5", "-1.5"), ("0812", "'0812'"), ("1.50", "'1.50'")] {
            assert_eq!(Sqlite.literal(ValueClass::Untyped, &json!(value)), literal);
        }
        let long = "92233720368547758070";
        assert_eq!(Sqlite.literal(ValueClass::Untyped, &json!(long)), format!("'{long}'"));
        assert!(MySql.filter_literal(number, "abc").is_err());
        assert_eq!(MySql.class("smallint"), number);
        assert_eq!(MySql.class("longblob"), ValueClass::Binary);
        assert_eq!(MySql.class("varchar"), ValueClass::Other);
    }

    #[test]
    fn raw_bytes_in_a_mysql_dump_become_hex() {
        let sql = b"INSERT INTO t VALUES (_binary '\xff\\0\\'''\\\\','caf\xc3\xa9')";
        assert_eq!(
            statement_text(sql, MySql, false).unwrap(),
            "INSERT INTO t VALUES (_binary x'FF0027275C','café')"
        );
        assert_eq!(statement_text(b"SELECT '\xff'", MySql, true).unwrap(), "SELECT x'FF'");
        assert!(statement_text(b"SELECT '\xff'", MySql, false).is_err());
        assert!(statement_text(b"SELECT '\xff'", Postgres, true).is_err());
        assert_eq!(set_names("/*!40101 SET NAMES latin1 */", MySql).unwrap(), "LATIN1");
        assert_eq!(set_names("SET time_zone = '+00:00'", MySql), None);
    }
}
