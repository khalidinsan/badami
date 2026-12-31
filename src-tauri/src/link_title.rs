//! The title of a web page, for a link that was saved without one.

use std::time::Duration;

use reqwest::header::{HeaderValue, CONTENT_TYPE};
use reqwest::redirect::Policy;

use crate::commands::api::decode;

const TIMEOUT: Duration = Duration::from_secs(6);
const REDIRECTS: usize = 5;
/// The title is at the start of a page
const READ_LIMIT: usize = 512 * 1024;
const LENGTH_LIMIT: usize = 200;

/// Null when there is no title or anything goes wrong: the link itself is saved already.
#[tauri::command]
pub async fn link_title(url: String) -> Option<String> {
    let url = url::Url::parse(url.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let client = reqwest::Client::builder()
        .timeout(TIMEOUT)
        .redirect(Policy::limited(REDIRECTS))
        .user_agent("Mozilla/5.0 (compatible; Badami)")
        .build()
        .ok()?;
    let mut response = client.get(url).send().await.ok()?.error_for_status().ok()?;
    let content_type = response.headers().get(CONTENT_TYPE)?.clone();
    let kind = content_type.to_str().ok()?.to_ascii_lowercase();
    if kind.split(';').next()?.trim() != "text/html" {
        return None;
    }
    let mut page = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        page.extend_from_slice(&chunk[..chunk.len().min(READ_LIMIT - page.len())]);
        if page.len() == READ_LIMIT {
            break;
        }
    }
    let content_type = if kind.contains("charset=") {
        content_type
    } else {
        let charset = charset_in(&page).unwrap_or_else(|| "utf-8".to_string());
        HeaderValue::from_str(&format!("text/html; charset={charset}")).ok()?
    };
    title_in(&decode(Some(content_type), page).await.ok()?)
}

/// What the page says about itself, such as `<meta charset="windows-1252">`
fn charset_in(page: &[u8]) -> Option<String> {
    let start = String::from_utf8_lossy(&page[..page.len().min(4096)]).to_ascii_lowercase();
    let (_, after) = start.split_once("charset=")?;
    let charset: String = after
        .trim_start_matches(['"', '\'', ' '])
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        .collect();
    (!charset.is_empty()).then_some(charset)
}

fn title_in(page: &str) -> Option<String> {
    // Keeps the places of all bytes
    let lower = page.to_ascii_lowercase();
    let from_title = || {
        let start = lower.find("<title")?;
        let start = start + lower[start..].find('>')? + 1;
        let end = start + lower[start..].find("</title")?;
        clean(&page[start..end])
    };
    let from_meta = || {
        lower.match_indices("<meta").find_map(|(start, _)| {
            let start = start + "<meta".len();
            let end = lower[start..].find('<').map_or(page.len(), |length| start + length);
            let tag = &page[start..end];
            let name = attribute(tag, "property").or_else(|| attribute(tag, "name"))?;
            if !name.eq_ignore_ascii_case("og:title") {
                return None;
            }
            clean(attribute(tag, "content")?)
        })
    };
    from_title().or_else(from_meta)
}

/// The value of `name` in the text of a tag
fn attribute<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let mut rest = tag.trim_start();
    while let Some((key, after)) = rest.split_once('=') {
        let after = after.trim_start();
        let (value, next) = match after.chars().next()? {
            quote @ ('"' | '\'') => after[1..].split_once(quote)?,
            _ => after.split_at(after.find([' ', '\t', '\r', '\n', '>']).unwrap_or(after.len())),
        };
        // An attribute without a value can stand before it
        if key.split_whitespace().next_back().is_some_and(|key| key.eq_ignore_ascii_case(name)) {
            return Some(value);
        }
        rest = next;
    }
    None
}

fn clean(text: &str) -> Option<String> {
    let text = decode_entities(text);
    let words = text.split(|c: char| c.is_whitespace() || c.is_control());
    let line = words.filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ");
    let short: String = line.chars().take(LENGTH_LIMIT).collect();
    (!short.is_empty()).then(|| short.trim_end().to_string())
}

fn decode_entities(text: &str) -> String {
    let mut decoded = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find('&') {
        decoded.push_str(&rest[..start]);
        rest = &rest[start..];
        let entity = rest.find(';').and_then(|end| Some((entity(&rest[1..end])?, end + 1)));
        let (character, length) = entity.unwrap_or(('&', 1));
        decoded.push(character);
        rest = &rest[length..];
    }
    decoded.push_str(rest);
    decoded
}

/// The entities that titles have in practice
fn entity(name: &str) -> Option<char> {
    if let Some(number) = name.strip_prefix('#') {
        let code = match number.strip_prefix(['x', 'X']) {
            Some(hex) => u32::from_str_radix(hex, 16),
            None => number.parse(),
        };
        return char::from_u32(code.ok()?);
    }
    Some(match name {
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        "nbsp" => ' ',
        "ndash" => '\u{2013}',
        "mdash" => '\u{2014}',
        "lsquo" => '\u{2018}',
        "rsquo" => '\u{2019}',
        "ldquo" => '\u{201C}',
        "rdquo" => '\u{201D}',
        "laquo" => '«',
        "raquo" => '»',
        "hellip" => '…',
        "middot" => '·',
        "bull" => '•',
        "copy" => '©',
        "reg" => '®',
        "trade" => '™',
        "times" => '×',
        "eacute" => 'é',
        "egrave" => 'è',
        "agrave" => 'à',
        "ccedil" => 'ç',
        "auml" => 'ä',
        "ouml" => 'ö',
        "uuml" => 'ü',
        "szlig" => 'ß',
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// The title of a page that a server on this computer answers with.
    async fn title_of(headers: &str, body: &[u8]) -> Option<String> {
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}/", server.local_addr().unwrap());
        let mut answer = format!("HTTP/1.1 {headers}\r\nConnection: close\r\n\r\n").into_bytes();
        answer.extend_from_slice(body);
        let serving = tokio::spawn(async move {
            let (mut socket, _) = server.accept().await.unwrap();
            let _ = socket.read(&mut [0; 4096]).await;
            // The reader may stop before the end
            let _ = socket.write_all(&answer).await;
        });
        let title = link_title(address).await;
        serving.await.unwrap();
        title
    }

    #[test]
    fn finds_the_title_in_a_page() {
        for (page, title) in [
            ("<html><title>\n  Tea &amp; caf&#233; &#x2014;\n list </title>", Some("Tea & café — list")),
            ("<TITLE lang=en>A &unknown; & B</TITLE>", Some("A &unknown; & B")),
            ("<title></title><meta property=\"og:title\" content=\"It's here\">", Some("It's here")),
            ("<meta itemprop content='x=y' name=og:title><p>", Some("x=y")),
            ("<meta charset=utf-8><meta content=\"Not this\" name=\"description\">", None),
            ("<title>Never ends", None),
            ("", None),
        ] {
            assert_eq!(title_in(page).as_deref(), title, "{page}");
        }
        let long = title_in(&format!("<title>{}</title>", "é".repeat(900))).unwrap();
        assert_eq!(long.chars().count(), LENGTH_LIMIT);
    }

    #[tokio::test]
    async fn reads_the_charset_and_only_the_start_of_a_page() {
        let header = "200 OK\r\nContent-Type: text/html; charset=ISO-8859-1";
        assert_eq!(title_of(header, b"<title>Caf\xe9</title>").await.unwrap(), "Café");
        let page = b"<meta charset=\"windows-1252\"><title>Caf\xe9</title>";
        assert_eq!(title_of("200 OK\r\nContent-Type: text/html", page).await.unwrap(), "Café");
        let mut page = b"<title>First</title>".to_vec();
        page.resize(3 * READ_LIMIT, b' ');
        assert_eq!(title_of("200 OK\r\nContent-Type: text/html", &page).await.unwrap(), "First");
        let mut page = vec![b' '; READ_LIMIT];
        page.extend_from_slice(b"<title>Too late</title>");
        assert_eq!(title_of("200 OK\r\nContent-Type: text/html", &page).await, None);
    }

    #[tokio::test]
    async fn everything_else_has_no_title() {
        let page = b"<title>No</title>";
        assert_eq!(title_of("200 OK\r\nContent-Type: text/plain", page).await, None);
        assert_eq!(title_of("404 Not Found\r\nContent-Type: text/html", page).await, None);
        for address in ["file:///etc/hosts", "ftp://example.com", "not a link", ""] {
            assert_eq!(link_title(address.to_string()).await, None, "{address}");
        }
    }
}
