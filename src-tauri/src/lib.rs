#[cfg(not(mobile))]
use std::sync::atomic::{AtomicBool, Ordering};
use std::{fs, path::PathBuf};
use tauri::Manager;
#[cfg(not(mobile))]
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    WindowEvent,
};

#[cfg(not(mobile))]
mod external_google_auth;

#[cfg(not(mobile))]
struct TrayAvailable(AtomicBool);

type SoftlyForwardBuilder = tauri::Builder<tauri::Wry>;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(not(mobile))]
    let builder = builder.manage(external_google_auth::DesktopGoogleAuthState::default());
    let builder = builder
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_google_auth::init());
    let builder = configure_platform(builder);

    #[cfg(not(mobile))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        read_local_workflow_profile,
        save_local_workflow_profile_report,
        external_google_auth::start_external_google_auth,
        external_google_auth::poll_external_google_auth
    ]);
    #[cfg(mobile)]
    let builder = builder.invoke_handler(tauri::generate_handler![
        read_local_workflow_profile,
        save_local_workflow_profile_report
    ]);

    builder
        .run(tauri::generate_context!())
        .expect("Softly Forward native runtime failed");
}

fn local_workflow_path(app: &tauri::AppHandle, file_name: &str) -> Result<PathBuf, String> {
    let config_dir = app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?;
    fs::create_dir_all(&config_dir).map_err(|error| error.to_string())?;
    Ok(config_dir.join(file_name))
}

#[tauri::command]
fn read_local_workflow_profile(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let path = local_workflow_path(&app, "workflow-profile.json")?;
    match fs::read_to_string(path) {
        Ok(contents) => Ok(Some(contents)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

#[tauri::command]
fn save_local_workflow_profile_report(
    app: tauri::AppHandle,
    contents: String,
) -> Result<(), String> {
    if contents.len() > 128_000 {
        return Err("Workflow profile report is too large.".into());
    }
    let path = local_workflow_path(&app, "workflow-profile-report.json")?;
    fs::write(path, contents).map_err(|error| error.to_string())
}

#[cfg(not(mobile))]
fn configure_platform(builder: SoftlyForwardBuilder) -> SoftlyForwardBuilder {
    builder
        .setup(|app| {
            app.manage(TrayAvailable(AtomicBool::new(false)));
            let show = MenuItem::with_id(app, "show", "Open Softly Forward", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit Softly Forward", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;

            let tray = TrayIconBuilder::new()
                .icon(
                    app.default_window_icon()
                        .expect("Softly Forward app icon is configured")
                        .clone(),
                )
                .tooltip("Softly Forward")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "show" => show_main_window(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                });

            match tray.build(app) {
                Ok(_) => app
                    .state::<TrayAvailable>()
                    .0
                    .store(true, Ordering::Relaxed),
                Err(error) => {
                    eprintln!("Softly Forward could not create a system tray icon: {error}")
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window
                    .app_handle()
                    .state::<TrayAvailable>()
                    .0
                    .load(Ordering::Relaxed)
                {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
}

#[cfg(mobile)]
fn configure_platform(builder: SoftlyForwardBuilder) -> SoftlyForwardBuilder {
    builder
}

#[cfg(not(mobile))]
fn show_main_window(app: &tauri::AppHandle<tauri::Wry>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}
