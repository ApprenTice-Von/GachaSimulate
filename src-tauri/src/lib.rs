use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
};

use gachasimulate_config_store::{ConfigStore, ConfigStoreOptions};
use gachasimulate_desktop_contract::{
    AppLink, CancelSimulationRequest, ConfigRepositoryState, ConfirmResultSessionRequest,
    ConfirmResultSessionResponse, DesktopError, DesktopErrorCode, DesktopGsrDragState,
    DisplayTheme, ExportTaskStatus, InstalledConfig, ResultCandidateSession,
    SaveResultFieldsRequest, SavedResultFields, SimulationCommandRequest, SimulationStatus,
    SimulationTaskSnapshot, DESKTOP_GSR_DRAG_EVENT_NAME, DESKTOP_OPEN_GSR_EVENT_NAME,
    EXPORT_EVENT_NAME, SIMULATION_EVENT_NAME,
};
use gachasimulate_host::{DesktopHost, HostConfig, HostOpenTarget, SimulationHost};
use tauri::{DragDropEvent, Emitter, Manager, State, WindowEvent};
use tauri_plugin_dialog::{DialogExt, FilePath};
use tauri_plugin_opener::OpenerExt;

mod export_commands;
mod logging;
mod shared_buffer;
mod single_instance;
mod window_state;

pub struct AppState {
    pub config_store: Arc<ConfigStore>,
    pub host: Arc<DesktopHost>,
    data_root: PathBuf,
    logs_dir: PathBuf,
    export_picker: tauri::async_runtime::Mutex<()>,
    shared_frames: shared_buffer::SharedFrameBuffers,
    mutation_gate: Arc<Mutex<()>>,
    pending_open_gsr: Mutex<Option<PathBuf>>,
    window_state: window_state::WindowStateTracker,
    single_instance: Mutex<Option<single_instance::SingleInstanceGuard>>,
    shutdown_in_progress: AtomicBool,
    allow_close: AtomicBool,
}

impl AppState {
    fn new(
        app_handle: tauri::AppHandle,
        data_root: PathBuf,
        worker_binary_path: PathBuf,
        ffmpeg_binary_path: PathBuf,
        initial_gsr: Option<PathBuf>,
        window_state: window_state::WindowStateTracker,
        single_instance_guard: single_instance::SingleInstanceGuard,
    ) -> Result<Self, DesktopError> {
        let configs_dir = data_root.join("configs");
        let results_dir = data_root.join("results");
        let logs_dir = data_root.join("logs");

        let mutation_gate = Arc::new(Mutex::new(()));
        let simulation_slot: Arc<OnceLock<SimulationHost>> = Arc::new(OnceLock::new());
        let sim_active_slot = simulation_slot.clone();
        let mut store_options = ConfigStoreOptions {
            simulation_active: Some(Arc::new(move || {
                sim_active_slot.get().is_some_and(|sim| {
                    matches!(
                        sim.get_simulation_state().ok().map(|s| s.status),
                        Some(
                            SimulationStatus::Starting
                                | SimulationStatus::Running
                                | SimulationStatus::Saving
                                | SimulationStatus::Cancelling
                        )
                    )
                })
            })),
            mutation_gate: Some(mutation_gate.clone()),
            ..ConfigStoreOptions::default()
        };
        if let Ok(index_url) = std::env::var("GACHASIMULATE_CONFIG_INDEX_URL") {
            if !index_url.trim().is_empty() {
                store_options.index_url = index_url;
            }
        }
        let config_store = Arc::new(ConfigStore::with_options(configs_dir, store_options)?);

        let emit_handle = app_handle.clone();
        let mut host_config = HostConfig::new(
            results_dir,
            worker_binary_path,
            Arc::new(move |event| {
                let _ = emit_handle.emit(SIMULATION_EVENT_NAME, event);
            }),
        );
        host_config.ffmpeg_binary_path = Some(ffmpeg_binary_path);
        let export_handle = app_handle.clone();
        host_config.export_event_sink = Some(Arc::new(move |event| {
            let _ = export_handle.emit(EXPORT_EVENT_NAME, event);
        }));
        let open_handle = app_handle.clone();
        host_config.opener = Some(Arc::new(move |target| match target {
            HostOpenTarget::Url(url) => open_handle
                .opener()
                .open_url(url, None::<&str>)
                .map_err(|error| DesktopError::new(DesktopErrorCode::Io, error.to_string())),
            HostOpenTarget::Directory(path) => open_handle
                .opener()
                .open_path(path.to_string_lossy().as_ref(), None::<&str>)
                .map_err(|error| DesktopError::new(DesktopErrorCode::Io, error.to_string())),
        }));

        let host = Arc::new(DesktopHost::new(host_config, config_store.clone())?);
        let _ = simulation_slot.set(host.simulation.clone());

        Ok(Self {
            config_store,
            host,
            data_root,
            logs_dir,
            export_picker: tauri::async_runtime::Mutex::new(()),
            shared_frames: shared_buffer::SharedFrameBuffers::default(),
            mutation_gate,
            pending_open_gsr: Mutex::new(initial_gsr),
            window_state,
            single_instance: Mutex::new(Some(single_instance_guard)),
            shutdown_in_progress: AtomicBool::new(false),
            allow_close: AtomicBool::new(false),
        })
    }

    fn queue_pending_gsr(&self, path: PathBuf) {
        if let Ok(mut slot) = self.pending_open_gsr.lock() {
            *slot = Some(path);
        }
    }

    fn take_pending_gsr(&self) -> Option<PathBuf> {
        self.pending_open_gsr
            .lock()
            .ok()
            .and_then(|mut slot| slot.take())
    }

    fn is_export_active(&self) -> bool {
        if self.export_picker.try_lock().is_err() {
            return true;
        }
        matches!(
            self.host.export.get_export_state().status,
            ExportTaskStatus::Running | ExportTaskStatus::Cancelling
        )
    }

    fn start_single_instance_listener(&self, app_handle: tauri::AppHandle) {
        if let Ok(mut slot) = self.single_instance.lock() {
            if let Some(guard) = slot.as_mut() {
                guard.start_listener(move |activation| {
                    if let Some(state) = app_handle.try_state::<AppState>() {
                        if state.shutdown_in_progress.load(Ordering::Acquire) {
                            return;
                        }
                        logging::log_info(
                            "single-instance",
                            "Received secondary instance activation.",
                        );
                        if let Some(raw_path) = activation.gsr_path {
                            let candidate = PathBuf::from(raw_path);
                            if let Some(gsr_path) =
                                single_instance::resolve_existing_gsr_path(&candidate)
                            {
                                state.queue_pending_gsr(gsr_path);
                                let _ = app_handle.emit(DESKTOP_OPEN_GSR_EVENT_NAME, ());
                            }
                        }
                    } else {
                        return;
                    }
                    focus_main_window(&app_handle);
                });
            }
        }
    }

    fn take_single_instance(&self) -> Option<single_instance::SingleInstanceGuard> {
        self.single_instance
            .lock()
            .ok()
            .and_then(|mut slot| slot.take())
    }
}

fn resolve_data_root(app: &tauri::App) -> Result<PathBuf, DesktopError> {
    if let Ok(override_dir) = std::env::var("GACHASIMULATE_DATA_DIR") {
        if !override_dir.trim().is_empty() {
            return Ok(PathBuf::from(override_dir));
        }
    }
    app.path()
        .app_local_data_dir()
        .map_err(|error| DesktopError::new(DesktopErrorCode::Io, error.to_string()))
}

fn resolve_worker_binary(app: &tauri::App) -> PathBuf {
    let exe_name = "gachasimulate-worker.exe";
    let triple_name = "gachasimulate-worker-x86_64-pc-windows-msvc.exe";
    if let Ok(current) = std::env::current_exe() {
        if let Some(dir) = current.parent() {
            for candidate in [dir.join(exe_name), dir.join(triple_name)] {
                if candidate.is_file() {
                    return candidate;
                }
            }
        }
    }
    if let Ok(resource_dir) = app.path().resource_dir() {
        for candidate in [
            resource_dir.join(exe_name),
            resource_dir.join("bin").join(exe_name),
            resource_dir.join("bin").join(triple_name),
        ] {
            if candidate.is_file() {
                return candidate;
            }
        }
    }
    Path::new(exe_name).to_path_buf()
}

fn resolve_local_notice_file(app: &tauri::AppHandle, link: AppLink) -> Option<PathBuf> {
    let filename = match link {
        AppLink::License => "LICENSE.txt",
        AppLink::Notices => "THIRD_PARTY_NOTICES.md",
        AppLink::Project | AppLink::Issues => return None,
    };
    if let Ok(resource_dir) = app.path().resource_dir() {
        let bundled = resource_dir.join("licenses").join(filename);
        if bundled.is_file() {
            return Some(bundled);
        }
    }
    if let Ok(current) = std::env::current_exe() {
        if let Some(dir) = current.parent() {
            let sibling = dir.join("licenses").join(filename);
            if sibling.is_file() {
                return Some(sibling);
            }
        }
    }
    let dev_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join(filename);
    if dev_path.is_file() {
        return Some(dev_path);
    }
    None
}

async fn run_blocking<T, F>(task: F) -> Result<T, DesktopError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, DesktopError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|error| DesktopError::new(DesktopErrorCode::Internal, error.to_string()))?
}

fn focus_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[tauri::command]
async fn open_app_link(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    link: AppLink,
) -> Result<(), DesktopError> {
    if let Some(local_file) = resolve_local_notice_file(&app, link) {
        return run_blocking(move || {
            app.opener()
                .open_path(local_file.to_string_lossy().as_ref(), None::<&str>)
                .map_err(|error| DesktopError::new(DesktopErrorCode::Io, error.to_string()))
        })
        .await;
    }
    let host = state.host.clone();
    run_blocking(move || host.open_app_link(link)).await
}

#[tauri::command]
async fn open_data_directory(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<(), DesktopError> {
    let dir = state.data_root.clone();
    run_blocking(move || {
        fs::create_dir_all(&dir)
            .map_err(|error| DesktopError::new(DesktopErrorCode::Io, error.to_string()))?;
        app.opener()
            .open_path(dir.to_string_lossy().as_ref(), None::<&str>)
            .map_err(|error| DesktopError::new(DesktopErrorCode::Io, error.to_string()))
    })
    .await
}

#[tauri::command]
async fn open_logs_directory(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<(), DesktopError> {
    let dir = state.logs_dir.clone();
    run_blocking(move || {
        fs::create_dir_all(&dir)
            .map_err(|error| DesktopError::new(DesktopErrorCode::Io, error.to_string()))?;
        app.opener()
            .open_path(dir.to_string_lossy().as_ref(), None::<&str>)
            .map_err(|error| DesktopError::new(DesktopErrorCode::Io, error.to_string()))
    })
    .await
}

#[tauri::command]
async fn list_configs(state: State<'_, AppState>) -> Result<Vec<InstalledConfig>, DesktopError> {
    let store = state.config_store.clone();
    run_blocking(move || store.list_configs()).await
}

#[tauri::command]
async fn get_config_repository_state(
    state: State<'_, AppState>,
) -> Result<ConfigRepositoryState, DesktopError> {
    let store = state.config_store.clone();
    run_blocking(move || store.get_config_repository_state()).await
}

#[tauri::command]
async fn refresh_config_repository(
    state: State<'_, AppState>,
    force: Option<bool>,
) -> Result<ConfigRepositoryState, DesktopError> {
    let store = state.config_store.clone();
    run_blocking(move || store.refresh_config_repository(force)).await
}

#[tauri::command]
async fn install_config(
    state: State<'_, AppState>,
    id: String,
) -> Result<ConfigRepositoryState, DesktopError> {
    let store = state.config_store.clone();
    run_blocking(move || store.install_config(&id)).await
}

#[tauri::command]
async fn update_config(
    state: State<'_, AppState>,
    id: String,
) -> Result<ConfigRepositoryState, DesktopError> {
    let store = state.config_store.clone();
    run_blocking(move || store.update_config(&id)).await
}

#[tauri::command]
async fn uninstall_config(
    state: State<'_, AppState>,
    id: String,
) -> Result<ConfigRepositoryState, DesktopError> {
    let store = state.config_store.clone();
    run_blocking(move || store.uninstall_config(&id)).await
}

#[tauri::command]
async fn select_local_config_directory(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<ConfigRepositoryState, DesktopError> {
    let store = state.config_store.clone();
    run_blocking(move || {
        let picked = app
            .dialog()
            .file()
            .set_title("选择本地配置目录")
            .blocking_pick_folder();
        match picked {
            Some(FilePath::Path(path)) => store.set_local_config_directory(&path),
            Some(FilePath::Url(_)) => Err(DesktopError::new(
                DesktopErrorCode::InvalidRequest,
                "Selected local configuration path is not a filesystem directory",
            )),
            None => store.get_config_repository_state(),
        }
    })
    .await
}

#[tauri::command]
fn get_logical_cpu_count(state: State<'_, AppState>) -> Result<usize, DesktopError> {
    state.host.get_logical_cpu_count()
}

#[tauri::command]
fn get_simulation_state(
    state: State<'_, AppState>,
) -> Result<SimulationTaskSnapshot, DesktopError> {
    state.host.simulation.get_simulation_state()
}

#[tauri::command]
async fn start_simulation(
    state: State<'_, AppState>,
    request: SimulationCommandRequest,
) -> Result<SimulationTaskSnapshot, DesktopError> {
    let host = state.host.clone();
    let gate = state.mutation_gate.clone();
    run_blocking(move || {
        let _guard = gate.lock().map_err(|_| {
            DesktopError::new(
                DesktopErrorCode::Internal,
                "simulation admission gate poisoned",
            )
        })?;
        host.simulation.start_simulation(request)
    })
    .await
}

#[tauri::command]
async fn cancel_simulation(
    state: State<'_, AppState>,
    request: CancelSimulationRequest,
) -> Result<SimulationTaskSnapshot, DesktopError> {
    let host = state.host.clone();
    run_blocking(move || host.simulation.cancel_simulation(request)).await
}

#[tauri::command]
async fn open_results_directory(state: State<'_, AppState>) -> Result<(), DesktopError> {
    let host = state.host.clone();
    run_blocking(move || host.open_results_directory()).await
}

#[tauri::command]
async fn select_gsr_result(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    default_theme: Option<DisplayTheme>,
) -> Result<Option<ResultCandidateSession>, DesktopError> {
    let host = state.host.clone();
    run_blocking(move || {
        let mut dialog = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("选择 GSR 结果文件")
            .add_filter("GachaSimulate 结果文件", &["gsr"]);
        if let Ok(initial_dir) = host.results.default_picker_directory() {
            dialog = dialog.set_directory(initial_dir);
        }
        let picked = dialog.blocking_pick_file();
        match picked {
            Some(FilePath::Path(path)) => host
                .results
                .select_gsr_result_with_default_theme(Some(&path), default_theme),
            Some(FilePath::Url(_)) => Err(DesktopError::new(
                DesktopErrorCode::InvalidRequest,
                "Selected result file is not a local filesystem path",
            )),
            None => Ok(None),
        }
    })
    .await
}

#[tauri::command]
async fn take_pending_gsr_result(
    state: State<'_, AppState>,
    default_theme: Option<DisplayTheme>,
) -> Result<Option<ResultCandidateSession>, DesktopError> {
    let Some(path) = state.take_pending_gsr() else {
        return Ok(None);
    };
    let host = state.host.clone();
    run_blocking(move || {
        host.results
            .open_gsr_path_with_default_theme(&path, default_theme)
            .map(Some)
    })
    .await
}

#[tauri::command]
async fn open_simulation_result(
    state: State<'_, AppState>,
    default_theme: Option<DisplayTheme>,
) -> Result<ResultCandidateSession, DesktopError> {
    let host = state.host.clone();
    run_blocking(move || {
        host.results
            .open_simulation_result_with_default_theme(default_theme)
    })
    .await
}

#[tauri::command]
async fn confirm_result_session(
    state: State<'_, AppState>,
    request: ConfirmResultSessionRequest,
) -> Result<ConfirmResultSessionResponse, DesktopError> {
    let host = state.host.clone();
    run_blocking(move || host.results.confirm_result_session(request)).await
}

#[tauri::command]
async fn save_result_fields(
    state: State<'_, AppState>,
    request: SaveResultFieldsRequest,
) -> Result<SavedResultFields, DesktopError> {
    let host = state.host.clone();
    run_blocking(move || host.results.save_result_fields(request)).await
}

fn resolve_ffmpeg_binary(app: &tauri::App) -> PathBuf {
    if let Ok(explicit) = std::env::var("GACHASIMULATE_FFMPEG_PATH") {
        if !explicit.trim().is_empty() {
            return PathBuf::from(explicit);
        }
    }
    if let Ok(resource_dir) = app.path().resource_dir() {
        let bundled = resource_dir.join("ffmpeg").join("bin").join("ffmpeg.exe");
        if bundled.is_file() {
            return bundled;
        }
    }
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("build")
        .join("ffmpeg")
        .join("win32-x64")
        .join("bin")
        .join("ffmpeg.exe")
}

fn fail_startup(logs_dir: Option<&Path>, summary: &str, detail: &str) -> ! {
    let message = match logs_dir {
        Some(dir) => format!("{summary}\n\n原因：{detail}\n\n日志目录：{}", dir.display()),
        None => format!("{summary}\n\n原因：{detail}"),
    };
    logging::show_fatal_error_dialog("GachaSimulate 启动失败", &message);
    std::process::exit(1);
}

pub fn run() {
    let run_result = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let data_root = match resolve_data_root(app) {
                Ok(dir) => dir,
                Err(error) => fail_startup(None, "无法确定应用数据目录。", &error.message),
            };
            let logs_dir = data_root.join("logs");
            let logger = logging::init_global_logger(logs_dir.clone());
            let initial_gsr = single_instance::extract_gsr_arg(std::env::args_os());

            let single_instance_guard =
                match single_instance::acquire_or_delegate(&data_root, initial_gsr.as_deref()) {
                    single_instance::AcquireOutcome::Primary(guard) => guard,
                    single_instance::AcquireOutcome::Delegated => {
                        app.handle().exit(0);
                        return Ok(());
                    }
                };

            logging::log_info(
                "startup",
                format!(
                    "Starting GachaSimulate v{} (data_root={})",
                    env!("CARGO_PKG_VERSION"),
                    data_root.display()
                ),
            );

            let main_window = match app.get_webview_window("main") {
                Some(window) => window,
                None => fail_startup(
                    logger.as_ref().map(|item| item.logs_dir()),
                    "无法初始化应用主窗口。",
                    "main window not found",
                ),
            };

            let worker_binary = resolve_worker_binary(app);
            let ffmpeg_binary = resolve_ffmpeg_binary(app);
            let tracker = window_state::WindowStateTracker::prepare(&data_root);

            let state = match AppState::new(
                app.handle().clone(),
                data_root,
                worker_binary,
                ffmpeg_binary,
                initial_gsr,
                tracker,
                single_instance_guard,
            ) {
                Ok(state) => state,
                Err(error) => fail_startup(
                    logger.as_ref().map(|item| item.logs_dir()),
                    "无法初始化 GachaSimulate 桌面服务。",
                    &error.message,
                ),
            };
            state
                .window_state
                .apply_and_show(&main_window.as_ref().window());
            app.manage(state);
            app.state::<AppState>()
                .start_single_instance_listener(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                if let Some(state) = window.try_state::<AppState>() {
                    state.window_state.record_geometry(window);
                }
            }
            WindowEvent::DragDrop(drag_event) => match drag_event {
                DragDropEvent::Enter { paths, .. } => {
                    let valid = paths
                        .iter()
                        .any(|path| single_instance::is_gsr_extension(path));
                    let _ = window.emit(
                        DESKTOP_GSR_DRAG_EVENT_NAME,
                        DesktopGsrDragState {
                            active: true,
                            valid,
                        },
                    );
                }
                DragDropEvent::Leave => {
                    let _ = window.emit(
                        DESKTOP_GSR_DRAG_EVENT_NAME,
                        DesktopGsrDragState {
                            active: false,
                            valid: false,
                        },
                    );
                }
                DragDropEvent::Drop { paths, .. } => {
                    let _ = window.emit(
                        DESKTOP_GSR_DRAG_EVENT_NAME,
                        DesktopGsrDragState {
                            active: false,
                            valid: false,
                        },
                    );
                    if let Some(gsr_path) = paths
                        .iter()
                        .find_map(|path| single_instance::resolve_existing_gsr_path(path))
                    {
                        if let Some(state) = window.try_state::<AppState>() {
                            if state.is_export_active() {
                                logging::log_info(
                                    "drag-drop",
                                    "Ignored dropped GSR file while export is active.",
                                );
                            } else {
                                logging::log_info(
                                    "drag-drop",
                                    format!("Queued dropped GSR file: {}", gsr_path.display()),
                                );
                                state.queue_pending_gsr(gsr_path);
                                let _ = window.emit(DESKTOP_OPEN_GSR_EVENT_NAME, ());
                            }
                        }
                    }
                }
                _ => {}
            },
            WindowEvent::CloseRequested { api, .. } => {
                let Some(state) = window.try_state::<AppState>() else {
                    return;
                };
                if state.allow_close.load(Ordering::Acquire) {
                    return;
                }
                api.prevent_close();
                if state
                    .shutdown_in_progress
                    .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                    .is_err()
                {
                    return;
                }
                state.window_state.save_on_close(window);
                let single_instance = state.take_single_instance();

                let host = state.host.clone();
                let window_handle = window.clone();
                tauri::async_runtime::spawn(async move {
                    let state = window_handle.state::<AppState>();
                    if let Err(error) = tauri::async_runtime::spawn_blocking(move || {
                        if let Some(mut guard) = single_instance {
                            guard.shutdown();
                        }
                        host.shutdown();
                    })
                    .await
                    {
                        logging::log_error("shutdown", format!("Shutdown task failed: {error}"));
                    }
                    let _ = export_commands::release_inactive_buffers(
                        window_handle.app_handle(),
                        &state,
                    )
                    .await;
                    logging::log_info("shutdown", "GachaSimulate shutdown completed.");
                    state.allow_close.store(true, Ordering::Release);
                    if window_handle.destroy().is_err() {
                        window_handle.app_handle().exit(0);
                    }
                });
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            open_app_link,
            open_data_directory,
            open_logs_directory,
            list_configs,
            get_config_repository_state,
            refresh_config_repository,
            install_config,
            update_config,
            uninstall_config,
            select_local_config_directory,
            get_logical_cpu_count,
            get_simulation_state,
            start_simulation,
            cancel_simulation,
            open_results_directory,
            select_gsr_result,
            take_pending_gsr_result,
            open_simulation_result,
            confirm_result_session,
            save_result_fields,
            export_commands::select_export_destination,
            export_commands::confirm_export_overwrite,
            export_commands::push_export_video_frame,
            export_commands::push_export_png,
            export_commands::finish_export_frames,
            export_commands::fail_export_task,
            export_commands::cancel_export,
            export_commands::open_export_directory,
            export_commands::get_export_state,
        ])
        .run(tauri::generate_context!());

    if let Err(error) = run_result {
        fail_startup(
            None,
            "无法启动 GachaSimulate 桌面应用。",
            &error.to_string(),
        );
    }
}
