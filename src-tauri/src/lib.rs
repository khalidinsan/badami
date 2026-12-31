use tauri::Manager;

mod app_shell;
mod browser;
mod commands;
mod link_title;
mod panel;
mod quick_access;
mod quick_add;
mod search_window;
mod stored_files;

/// Return a path for a temporary copy of a file, in a new folder of its own:
/// two files with the same name must not overwrite each other.
/// This runs on the Rust side to avoid needing frontend fs permissions for $TEMP.
#[tauri::command]
fn ensure_temp_dir(filename: String) -> Result<String, String> {
    // The name comes from a server and must not lead out of the folder.
    let name = std::path::Path::new(&filename)
        .file_name()
        .ok_or("This file has no usable name.")?;
    let dir = std::env::temp_dir()
        .join("badami-fm")
        .join(format!("{:032x}", rand::random::<u128>()));
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder
        .create(&dir)
        .map_err(|e| format!("Failed to create temp dir: {e}"))?;
    Ok(dir.join(name).to_string_lossy().into_owned())
}

/// Open a local file in VS Code, or else in the system's text editor. Not in
/// the app for its type: that one runs scripts, and the file is from a server.
#[tauri::command(async)]
fn open_in_code_editor(path: String) -> Result<(), String> {
    use std::process::Command;
    let run = |program: &str, args: &[&str]| {
        Command::new(program)
            .args(args)
            .arg(&path)
            .status()
            .is_ok_and(|status| status.success())
    };
    #[cfg(target_os = "macos")]
    // Apps started from Finder don't have `code` on their PATH.
    let opened = run("code", &[])
        || run("open", &["-a", "Visual Studio Code"])
        || run("open", &["-t"]);
    #[cfg(target_os = "linux")]
    let opened = run("code", &[]) || run("xdg-open", &[]);
    #[cfg(target_os = "windows")]
    let opened = run("code.cmd", &[])
        // Runs until the user closes it.
        || Command::new("notepad.exe").arg(&path).spawn().is_ok();
    if opened {
        Ok(())
    } else {
        Err("No editor could open this file.".into())
    }
}

/// Does nothing and returns false unless a browser started this process.
pub fn run_as_browser_host() -> bool {
    browser::run_as_host()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_window_state::Builder::new()
                // Intentionally exclude SIZE: tauri-plugin-window-state has a
                // HiDPI/Retina bug where it saves physical px but restores as
                // logical px, halving the window on every cycle.
                // Window always opens at the size defined in tauri.conf.json.
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
                // Opens on the screen with the pointer
                .with_denylist(&[
                    quick_access::WINDOW,
                    quick_add::WINDOW,
                    search_window::WINDOW,
                ])
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            app_shell::navigate_main_window,
            app_shell::set_window_settings,
            app_shell::acknowledge_quit,
            app_shell::confirm_quit,
            ensure_temp_dir,
            open_in_code_editor,
            commands::file_watch::watch_file,
            commands::file_watch::unwatch_file,
            commands::credential::save_server_password,
            commands::credential::get_server_password,
            commands::credential::delete_server_password,
            commands::credential::save_server_passphrase,
            commands::credential::get_server_passphrase,
            commands::credential::delete_server_passphrase,
            commands::credential::save_db_password,
            commands::credential::get_db_password,
            commands::credential::delete_db_password,
            commands::credential::encrypt_pem_key,
            commands::credential::decrypt_pem_key,
            commands::session_manager::test_server_connection,
            commands::session_manager::test_ftp_connection,
            commands::ssh::ssh_connect,
            commands::ssh::ssh_write,
            commands::ssh::ssh_resize,
            commands::ssh::ssh_disconnect,
            commands::ssh::ssh_acknowledge,
            commands::ssh::ssh_exec_command,
            commands::ssh::read_clipboard_text,
            commands::sftp::sftp_connect,
            commands::sftp::sftp_disconnect,
            commands::sftp::sftp_list_dir,
            commands::sftp::sftp_mkdir,
            commands::sftp::sftp_rename,
            commands::sftp::sftp_delete_file,
            commands::sftp::sftp_rmdir,
            commands::sftp::sftp_read_file,
            commands::sftp::sftp_write_file,
            commands::sftp::sftp_create_file,
            commands::sftp::sftp_delete_recursive,
            commands::sftp::sftp_download,
            commands::sftp::sftp_upload,
            commands::sftp::sftp_stat,
            commands::sftp::sftp_search_files,
            commands::sftp::jobs::sftp_run_task,
            commands::sftp::jobs::sftp_measure,
            commands::sftp::jobs::sftp_details,
            commands::sftp::jobs::sftp_checksum,
            commands::sftp::jobs::sftp_search_content,
            commands::sftp::jobs::sftp_symlink,
            commands::sftp::jobs::sftp_read_image,
            commands::sftp::jobs::sftp_free_space,
            commands::sftp::folders::sftp_upload_folder,
            commands::sftp::folders::sftp_download_folder,
            commands::sftp::cancel_transfer,
            commands::sftp::inspect_local_paths,
            commands::ftp::ftp_connect,
            commands::ftp::ftp_disconnect,
            commands::ftp::ftp_list_dir,
            commands::ftp::ftp_mkdir,
            commands::ftp::ftp_rename,
            commands::ftp::ftp_delete_file,
            commands::ftp::ftp_rmdir,
            commands::ftp::ftp_download,
            commands::ftp::ftp_upload,
            // Credential Manager (Phase 10)
            commands::vault::vault_init,
            commands::vault::vault_lock,
            commands::vault::vault_unlock,
            commands::vault::vault_rekey,
            commands::vault::vault_replace_device_key,
            commands::vault::vault_accept_downgrade,
            commands::vault_change::vault_upgrade,
            commands::vault_change::vault_restore,
            commands::vault_change::vault_check_change,
            commands::vault_change::vault_accept_change,
            commands::vault_change::vault_pending_change,
            commands::vault_change::credential_repair,
            commands::vault_copies::vault_backups,
            commands::vault_copies::vault_backup_delete,
            commands::vault_copies::vault_old_copies,
            commands::vault_copies::vault_old_copies_delete,
            commands::vault_lock::vault_activity,
            commands::vault_lock::vault_set_options,
            commands::vault_biometric::vault_biometric_status,
            commands::vault_biometric::vault_biometric_enable,
            commands::vault_biometric::vault_biometric_disable,
            commands::vault_biometric::vault_biometric_unlock,
            commands::vault_health::vault_health,
            commands::vault_health::vault_breach_check,
            commands::vault_export::vault_export,
            commands::vault_export::vault_read_export,
            commands::vault_import::credential_import,
            commands::credentials::vault_list,
            commands::credentials::credential_get,
            commands::credentials::credential_set_project,
            commands::credentials::credential_save,
            commands::credentials::credential_history,
            commands::credentials::credential_trash,
            commands::credentials::credential_restore,
            commands::credentials::credential_purge,
            commands::credentials::credential_favorite,
            commands::credentials::credential_mark_used,
            commands::credentials::credential_decrypt_field,
            commands::credentials::credential_copy_plain_to_clipboard,
            commands::totp::totp_generate_code,
            commands::totp::totp_validate_secret,
            commands::password_gen::generate_password,
            commands::password_gen::generate_passphrase,
            commands::password_gen::password_strength,
            quick_access::quick_access_view,
            quick_access::quick_access_search,
            quick_access::quick_access_run,
            quick_access::quick_access_hide,
            quick_access::quick_access_hold,
            quick_access::quick_access_open,
            quick_access::quick_access_status,
            quick_access::quick_access_set_enabled,
            quick_access::quick_access_set_enter,
            quick_access::quick_access_set_shortcut,
            quick_access::quick_access_pause_shortcut,
            quick_access::quick_access_typing_status,
            quick_access::quick_access_request_permission,
            quick_access::quick_access_test,
            search_window::search_window_start,
            search_window::search_window_hide,
            search_window::search_window_hold,
            quick_add::quick_add_start,
            quick_add::quick_add_show,
            quick_add::quick_add_hide,
            quick_add::quick_add_hold,
            quick_add::quick_add_resize,
            quick_add::quick_add_dropped_text,
            quick_add::quick_add_status,
            quick_add::quick_add_set_enabled,
            quick_add::quick_add_set_shortcut,
            quick_add::quick_add_pause_shortcut,
            link_title::link_title,
            stored_files::stored_file_save,
            stored_files::stored_file_import,
            stored_files::stored_file_read,
            stored_files::stored_file_path,
            stored_files::stored_file_reveal,
            stored_files::stored_files_delete,
            stored_files::stored_files_usage,
            // Browser extension
            browser::browser_status,
            browser::browser_set_enabled,
            browser::browser_set_offer_to_save,
            browser::browser_forget,
            browser::browser_answer_pairing,
            browser::browser_refuse_unlock,
            browser::browser_extension_folder,
            browser::browser_show_extension_folder,
            // AI providers
            commands::ai::ai_request,
            commands::ai::ai_cancel,
            // REST API Tool (Phase 11)
            commands::api::api_send_request,
            commands::api::api_cancel_request,
            commands::api::api_save_response,
            commands::api::api_fetch_oauth2_token,
            // Database & Sync (Phase 14)
            commands::db::db_init,
            commands::db::db_query,
            commands::db::db_execute,
            commands::db::db_execute_batch,
            commands::db::db_sync,
            commands::db::db_enable_sync,
            commands::db::db_change_sync_token,
            commands::db::db_disable_sync,
            commands::db::db_get_sync_status,
            commands::db::db_set_sync_interval,
            commands::db::open_data_folder,
            commands::db::test_sync_connection,
            // Turso Platform API helpers (Phase 14.6)
            commands::db::turso_list_organizations,
            commands::db::turso_list_regions,
            commands::db::turso_create_database,
            commands::db::turso_create_token,
            // Database Client (Phase 17)
            commands::db_connection::dbc_connect,
            commands::db_connection::dbc_disconnect,
            commands::db_connection::dbc_test_connection,
            commands::db_connection::dbc_is_connected,
            commands::db_connection::dbc_cancel,
            commands::db_schema::dbc_list_databases,
            commands::db_schema::dbc_list_tables,
            commands::db_schema::dbc_get_table_structure,
            commands::db_schema::dbc_get_create_statement,
            commands::db_schema::dbc_execute_ddl,
            commands::db_schema::dbc_drop_table,
            commands::db_schema::dbc_truncate_table,
            commands::db_schema::dbc_get_er_schema,
            commands::db_data::dbc_run_script,
            commands::db_data::dbc_table_page,
            commands::db_data::dbc_apply_changes,
            // Database Client — Transfer (Phase 17.6)
            commands::db_transfer::dbc_export_rows,
            commands::db_transfer::dbc_export_sql,
            commands::db_transfer::dbc_import_csv,
            commands::db_transfer::dbc_import_sql,
            commands::db_transfer::dbc_preview_sql,
            commands::db_transfer::dbc_preview_csv,
            // Local Dev (Phase A — discovery, resources, config gen, guards, import)
            commands::local_dev::ld_discover,
            commands::local_dev::ld_get_runtime_paths,
            commands::local_dev::ld_get_paths,
            commands::local_dev::ld_install_runtime_resources,
            commands::local_dev::ld_generate_configs,
            commands::local_dev::ld_generate_dnsmasq_conf,
            commands::local_dev::ld_mariadb_preflight,
            commands::local_dev::ld_probe_mariadb_auth,
            // Local Dev (Phase A — sites: park / link / isolate / open / nginx reload)
            commands::local_dev::sites::ld_list_sites,
            commands::local_dev::sites::ld_park,
            commands::local_dev::sites::ld_unpark,
            commands::local_dev::sites::ld_link,
            commands::local_dev::sites::ld_unlink,
            commands::local_dev::sites::ld_isolate_php,
            commands::local_dev::sites::ld_unisolate,
            commands::local_dev::sites::ld_open_site_url,
            commands::local_dev::sites::ld_reload_nginx,
            commands::local_dev::sites::ld_secure,
            commands::local_dev::sites::ld_unsecure,
            commands::local_dev::sites::ld_regenerate_site_confs,
            // Local Dev (Phase B — TLS CA + per-site certs)
            commands::local_dev::tls::ld_tls_status,
            commands::local_dev::tls::ld_tls_trust_ca,
            commands::local_dev::tls::ld_tls_ensure_ca,
            // Local Dev (Phase A — process supervisor)
            commands::local_dev::supervisor::ld_service_start,
            commands::local_dev::supervisor::ld_service_stop,
            commands::local_dev::supervisor::ld_service_restart,
            commands::local_dev::supervisor::ld_service_status,
            commands::local_dev::supervisor::ld_refresh_specs,
            commands::local_dev::supervisor::ld_stack_start,
            commands::local_dev::supervisor::ld_stack_stop,
            commands::local_dev::supervisor::ld_log_tail,
            commands::local_dev::supervisor::ld_log_problems,
            commands::local_dev::supervisor::ld_log_subscribe,
            commands::local_dev::supervisor::ld_log_unsubscribe,
            commands::local_dev::supervisor::ld_log_subscriptions,
            // Local Dev (Phase A — doctor + Mode B / DNS bootstrap scaffolds)
            commands::local_dev::ld_doctor,
            commands::local_dev::ld_dns_probe,
            commands::local_dev::ld_bootstrap_status,
            commands::local_dev::ld_bootstrap_install,
            commands::local_dev::ld_bootstrap_uninstall,
            // Local Dev (shell integration: runtime launchers on PATH)
            commands::local_dev::ld_shell_integration_status,
            commands::local_dev::ld_shell_integration_install,
            commands::local_dev::ld_shell_integration_uninstall,
            // Local Dev (standalone runtime: Badami-owned binaries + datadir move)
            commands::local_dev::provision::ld_provision_status,
            commands::local_dev::provision::ld_provision_select,
            commands::local_dev::provision::ld_provision_write_php_ini,
            commands::local_dev::datadir_migration::ld_datadir_preflight,
            commands::local_dev::datadir_migration::ld_datadir_migrate,
            commands::local_dev::runtime_updater::ld_runtime_sources,
            commands::local_dev::runtime_updater::ld_runtime_install,
            commands::local_dev::runtime_updater::ld_runtime_uninstall,
        ])
        .manage(commands::ai::AiState::new())
        .manage(commands::api::ApiState::new())
        .manage(commands::ssh::SshState::new())
        .manage(commands::sftp::SftpState::new())
        .manage(commands::sftp::TransferState::default())
        .manage(commands::ftp::FtpState::new())
        .manage(commands::vault::VaultState::new())
        .manage(commands::db::DbState::new())
        .manage(commands::file_watch::FileWatchState::new())
        .manage(commands::db_connection::DbClientState::new())
        .manage(commands::local_dev::supervisor::LocalDevState::new())
        .manage(app_shell::ShellState::new())
        .manage(quick_access::QuickAccess::default())
        .manage(search_window::SearchWindow::default())
        .manage(quick_add::QuickAdd::default())
        .on_menu_event(app_shell::handle_menu_event)
        .on_page_load(commands::ssh::close_on_page_load);

    #[cfg(target_os = "macos")]
    {
        builder = builder.menu(app_shell::app_menu);
    }

    #[cfg(debug_assertions)]
    {
        // Its default listens on every network, and it controls the whole app.
        builder = builder.plugin(
            tauri_plugin_mcp_bridge::Builder::new().bind_address("127.0.0.1").build(),
        );
    }

    builder
        .setup(|app| {
            app_shell::build_tray(app)?;
            quick_access::setup(app.handle());
            quick_add::setup(app.handle());
            stored_files::setup(app.handle());

            app.state::<commands::vault::VaultState>()
                .bind(app.handle().clone(), app.path().app_data_dir()?);
            commands::vault_lock::start(app.handle());

            // After window-state restores position, validate it is on-screen.
            // Negative or very large coordinates mean the window ended up on a
            // display that no longer exists — center it in that case.
            if let Some(win) = app.get_webview_window("main") {
                let pos_ok = win.outer_position().map(|p| p.x > -200 && p.y > -200).unwrap_or(false);
                if !pos_ok {
                    let _ = win.center();
                }
            }

            // Local Dev — background health loop + event emitter setup.
            //
            // Binds the AppHandle so supervisor commands (start/stop/restart) can
            // emit `ld://service-status` transitions without threading the
            // handle through every call. The loop itself is a macOS-only tick
            // that detects crashes → auto-restart eligible services, and emits
            // `ld://service-crashed` / `ld://service-restarted` / a dedicated
            // `ld://mariadb-crashed` topic (MariaDB never auto-restarts).
            //
            // On non-macOS `spawn_health_loop` is a no-op — the whole Local Dev
            // stack is macOS-only in intent.
            {
                let ld_state = app.state::<commands::local_dev::supervisor::LocalDevState>();
                ld_state.bind_app(app.handle().clone());
                commands::local_dev::supervisor::spawn_health_loop(app.handle().clone());
            }

            if let Err(e) = browser::start(app.handle()) {
                eprintln!("[browser] couldn't start: {e}");
            }

            Ok(())
        })
        .on_window_event(app_shell::handle_window_event)
        .build(tauri::generate_context!())
        .expect("error building tauri application")
        .run(|app, event| {
            match event {
                // macOS dock icon click when all windows are hidden → show main.
                // `RunEvent::Reopen` is macOS-only in Tauri.
                #[cfg(target_os = "macos")]
                tauri::RunEvent::Reopen { .. } => {
                    app_shell::show_main_window(app);
                }
                tauri::RunEvent::Exit => {
                    browser::stop(app);
                    quick_access::clear_on_exit();
                    app_shell::sync_on_exit(app);
                }
                _ => {}
            }
        });
}
