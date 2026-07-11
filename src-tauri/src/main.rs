#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, WebviewUrl};

async fn run_on_main_thread<F>(app: AppHandle, operation: F) -> Result<(), String>
where
    F: FnOnce(AppHandle) -> Result<(), String> + Send + 'static,
{
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    let app_handle = app.clone();

    app.run_on_main_thread(move || {
        let result = operation(app_handle);
        let _ = tx.blocking_send(result);
    })
    .map_err(|error| error.to_string())?;

    rx.recv()
        .await
        .ok_or_else(|| "webview operation result channel closed".to_string())?
}

#[tauri::command]
async fn create_pane_webview(
    app: AppHandle,
    label: String,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    user_agent: String,
) -> Result<(), String> {
    run_on_main_thread(app, move |app| {
        println!(
            "create_pane_webview start label={label} url={url} x={x} y={y} width={width} height={height}"
        );

        let result = (|| {
            if let Some(existing) = app.get_webview(&label) {
                existing.close().map_err(|error| error.to_string())?;
            }

            let window = app
                .get_window("main")
                .ok_or_else(|| "main window not found".to_string())?;
            let parsed_url = url
                .parse()
                .map_err(|error| format!("invalid url {url}: {error}"))?;
            let builder =
                tauri::webview::WebviewBuilder::new(label.clone(), WebviewUrl::External(parsed_url))
                    .user_agent(&user_agent)
                    .devtools(true);

            window
                .add_child(
                    builder,
                    LogicalPosition::new(x, y),
                    LogicalSize::new(width, height),
                )
                .map(|_| ())
                .map_err(|error| error.to_string())
        })();

        println!("create_pane_webview result label={label} result={result:?}");
        result
    })
    .await
}

#[tauri::command]
async fn close_pane_webview(app: AppHandle, label: String) -> Result<(), String> {
    run_on_main_thread(app, move |app| {
        if let Some(webview) = app.get_webview(&label) {
            webview.close().map_err(|error| error.to_string())?;
        }
        Ok(())
    })
    .await
}

#[tauri::command]
async fn navigate_pane_webview(app: AppHandle, label: String, url: String) -> Result<(), String> {
    run_on_main_thread(app, move |app| {
        let webview = app
            .get_webview(&label)
            .ok_or_else(|| format!("webview {label} not found"))?;
        let parsed_url = url
            .parse()
            .map_err(|error| format!("invalid url {url}: {error}"))?;

        webview
            .navigate(parsed_url)
            .map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
async fn reload_pane_webview(app: AppHandle, label: String) -> Result<(), String> {
    run_on_main_thread(app, move |app| {
        let webview = app
            .get_webview(&label)
            .ok_or_else(|| format!("webview {label} not found"))?;

        webview.reload().map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
async fn set_pane_webview_bounds(
    app: AppHandle,
    label: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    run_on_main_thread(app, move |app| {
        let webview = app
            .get_webview(&label)
            .ok_or_else(|| format!("webview {label} not found"))?;

        webview
            .set_position(LogicalPosition::new(x, y))
            .map_err(|error| error.to_string())?;
        webview
            .set_size(LogicalSize::new(width, height))
            .map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
async fn open_pane_devtools(app: AppHandle, label: String) -> Result<(), String> {
    run_on_main_thread(app, move |app| {
        let webview = app
            .get_webview(&label)
            .ok_or_else(|| format!("webview {label} not found"))?;
        webview.open_devtools();
        Ok(())
    })
    .await
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            app.handle()
                .plugin(tauri_plugin_window_state::Builder::default().build())?;
            Ok(())
        })
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            create_pane_webview,
            close_pane_webview,
            navigate_pane_webview,
            reload_pane_webview,
            set_pane_webview_bounds,
            open_pane_devtools
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
