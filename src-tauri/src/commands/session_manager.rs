use ssh2::Session;
use std::net::TcpStream;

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
) -> Result<String, String> {
    // Run blocking SSH in a spawn_blocking so we don't block the async runtime
    tokio::task::spawn_blocking(move || {
        let addr = format!("{}:{}", host, port);
        let tcp = TcpStream::connect(&addr)
            .map_err(|e| format!("Connection failed: {}", e))?;
        tcp.set_read_timeout(Some(std::time::Duration::from_secs(10)))
            .ok();

        let mut session = Session::new()
            .map_err(|e| format!("SSH session error: {}", e))?;
        session.set_tcp_stream(tcp);
        session
            .handshake()
            .map_err(|e| format!("SSH handshake failed: {}", e))?;
        super::ssh_host_key::verify(&app, &session, &host, port)?;

        match auth_type.as_str() {
            "password" => {
                let pw = password.ok_or("Password required")?;
                session
                    .userauth_password(&username, &pw)
                    .map_err(|e| format!("Auth failed: {}", e))?;
            }
            "pem_file" | "pem_saved" => {
                let pem = pem_content.ok_or("PEM key content required")?;
                super::ssh_auth::userauth_pubkey_pem(&session, &username, &pem, None)?;
            }
            "pem_passphrase" => {
                let pem = pem_content.ok_or("PEM key content required")?;
                super::ssh_auth::userauth_pubkey_pem(
                    &session,
                    &username,
                    &pem,
                    passphrase.as_deref(),
                )?;
            }
            _ => return Err(format!("Unknown auth type: {}", auth_type)),
        }

        if session.authenticated() {
            Ok("Connected successfully".to_string())
        } else {
            Err("Authentication failed".to_string())
        }
    })
    .await
    .map_err(|e| format!("Task error: {}", e))?
}
