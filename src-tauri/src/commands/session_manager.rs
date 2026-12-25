use super::ftp::{self, FtpLogin};
use super::ssh_auth::{self, SshLogin};

/// Log in to an SSH server and disconnect again.
#[tauri::command]
pub async fn test_server_connection(
    app: tauri::AppHandle,
    host: String,
    port: u16,
    username: String,
    auth_type: String,
    password: Option<String>,
    pem_content: Option<String>,
    passphrase: Option<String>,
) -> Result<(), String> {
    let login = SshLogin {
        host,
        port,
        username,
        auth_type,
        password,
        pem_content,
        passphrase,
    };
    tokio::task::spawn_blocking(move || {
        ssh_auth::open_session(&login, |session| {
            super::ssh_host_key::verify(&app, session, &login.host, login.port)
        })
        .map(drop)
    })
    .await
    .map_err(|e| format!("Task error: {e}"))?
}

/// Log in to an FTP or FTPS server and disconnect again.
#[tauri::command]
pub async fn test_ftp_connection(
    host: String,
    port: u16,
    username: String,
    password: Option<String>,
    use_tls: bool,
) -> Result<(), String> {
    let login = FtpLogin {
        host,
        port,
        username,
        password: password.unwrap_or_default(),
        use_tls,
    };
    tokio::task::spawn_blocking(move || {
        ftp::connect(&login).map(|mut conn| conn.quit())
    })
    .await
    .map_err(|e| format!("Task error: {e}"))?
}
