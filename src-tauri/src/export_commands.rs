use std::{
    path::PathBuf,
    sync::{atomic::Ordering, Arc},
};

use gachasimulate_desktop_contract::{
    DesktopError, DesktopErrorCode, ExportCancelRequest, ExportDestinationRequest,
    ExportDestinationSelection, ExportFailRequest, ExportFinishRequest, ExportFrameAck,
    ExportOverwriteConfirmRequest, ExportOverwriteConfirmation, ExportPreparationAccepted,
    ExportPreparationRequest, ExportTaskRequest, ExportTaskSnapshot, PushExportVideoFrameRequest,
    EXPORT_HEADER_FRAME_INDEX, EXPORT_HEADER_TASK_ID,
};
use gachasimulate_host::DesktopHost;
use tauri::{ipc::InvokeBody, Manager, State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, FilePath};

use super::{run_blocking, AppState};

#[tauri::command]
pub(super) async fn prepare_export(
    state: State<'_, AppState>,
    request: ExportPreparationRequest,
) -> Result<ExportPreparationAccepted, DesktopError> {
    let host = state.host.clone();
    run_blocking(move || host.export.prepare_export(request)).await
}

#[tauri::command]
pub(super) async fn select_export_destination(
    window: WebviewWindow,
    state: State<'_, AppState>,
    request: ExportDestinationRequest,
) -> Result<ExportDestinationSelection, DesktopError> {
    let _picker = state.export_picker.try_lock().map_err(|_| {
        DesktopError::new(
            DesktopErrorCode::Conflict,
            "export folder picker is already open",
        )
    })?;
    let host = state.host.clone();
    let picker_window = window.clone();
    let result = run_blocking(move || {
        let id = request.reservation_id;
        host.export.check_destination_selection(&id)?;
        let picked = picker_window
            .dialog()
            .file()
            .set_parent(&picker_window)
            .set_title("选择导出目录")
            .blocking_pick_folder();
        if host
            .export
            .get_export_state()
            .active_reservation_id
            .as_deref()
            != Some(&id)
        {
            return Ok(ExportDestinationSelection::Returned {});
        }
        let directory: Option<PathBuf> = match picked {
            Some(FilePath::Path(path)) => Some(path),
            Some(FilePath::Url(_)) => {
                return Err(DesktopError::new(
                    DesktopErrorCode::InvalidRequest,
                    "selected export directory is not a local path",
                ));
            }
            None => None,
        };
        host.export.select_export_destination(&id, directory)
    })
    .await?;
    if let ExportDestinationSelection::Started { task_id } = &result {
        post_video_buffer(&window, &state, task_id).await?;
    }
    Ok(result)
}

#[tauri::command]
pub(super) async fn confirm_export_overwrite(
    window: WebviewWindow,
    state: State<'_, AppState>,
    request: ExportOverwriteConfirmRequest,
) -> Result<ExportOverwriteConfirmation, DesktopError> {
    let host = state.host.clone();
    let result = run_blocking(move || {
        host.export
            .confirm_export_overwrite(&request.reservation_id)
    })
    .await?;
    let ExportOverwriteConfirmation::Started { task_id } = &result;
    post_video_buffer(&window, &state, task_id).await?;
    Ok(result)
}

async fn post_video_buffer(
    window: &WebviewWindow,
    state: &AppState,
    task_id: &str,
) -> Result<(), DesktopError> {
    if !state.host.export.video_frame_buffer_needed(task_id)? {
        return Ok(());
    }
    #[cfg(windows)]
    let posted = {
        let host = state.host.clone();
        // SAFETY: only the application's main page receives this mapping.
        // Its frame producer writes before invoking push, then waits for the ack.
        unsafe {
            state
                .shared_frames
                .post(
                    window,
                    task_id.to_owned(),
                    gachasimulate_desktop_contract::EXPORT_RAW_FRAME_BYTES,
                    move |id| host.export.video_frame_buffer_needed(id).unwrap_or(false),
                )
                .await
        }
    };
    #[cfg(not(windows))]
    let posted = {
        let _ = window;
        Err(DesktopError::not_implemented())
    };
    if let Err(error) = posted {
        let host = state.host.clone();
        let id = task_id.to_owned();
        let message = error.message.clone();
        let _ = run_blocking(move || host.export.fail_task(&id, &message)).await;
        return Err(error);
    }
    Ok(())
}

#[tauri::command]
pub(super) async fn push_export_video_frame(
    window: WebviewWindow,
    state: State<'_, AppState>,
    request: PushExportVideoFrameRequest,
) -> Result<ExportFrameAck, DesktopError> {
    #[cfg(windows)]
    {
        let frame = state.shared_frames.get(&request.task_id)?;
        let task_id = request.task_id.clone();
        let result = with_buffer_release(&window, &state, &task_id, move |host| {
            frame.read_slice(request.byte_length as usize, |rgba| {
                host.export
                    .push_video_frame(&request.task_id, request.frame_index, rgba)
            })?
        })
        .await;
        result
    }
    #[cfg(not(windows))]
    {
        let _ = (window, state, request);
        Err(DesktopError::not_implemented())
    }
}

#[tauri::command]
pub(super) async fn push_export_png(
    window: WebviewWindow,
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<ExportFrameAck, DesktopError> {
    let headers = request.headers();
    let task_id = headers
        .get(EXPORT_HEADER_TASK_ID)
        .and_then(|value| value.to_str().ok())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            DesktopError::new(DesktopErrorCode::InvalidRequest, "missing x-export-task-id")
        })?
        .to_owned();
    let frame_index = headers
        .get(EXPORT_HEADER_FRAME_INDEX)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u32>().ok())
        .ok_or_else(|| {
            DesktopError::new(
                DesktopErrorCode::InvalidRequest,
                "invalid x-export-frame-index",
            )
        })?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(DesktopError::new(
            DesktopErrorCode::InvalidRequest,
            "expected raw binary PNG body",
        ));
    };
    let bytes = bytes.clone();
    let id = task_id.clone();
    with_buffer_release(&window, &state, &task_id, move |host| {
        host.export.push_png(&id, frame_index, &bytes)
    })
    .await
}

#[tauri::command]
pub(super) async fn finish_export_frames(
    window: WebviewWindow,
    state: State<'_, AppState>,
    request: ExportFinishRequest,
) -> Result<(), DesktopError> {
    let id = request.task_id.clone();
    with_buffer_release(&window, &state, &id, move |host| {
        host.export.finish_frames(&request.task_id)
    })
    .await
}

#[tauri::command]
pub(super) async fn fail_export_task(
    window: WebviewWindow,
    state: State<'_, AppState>,
    request: ExportFailRequest,
) -> Result<(), DesktopError> {
    let id = request.task_id.clone();
    with_buffer_release(&window, &state, &id, move |host| {
        host.export.fail_task(&request.task_id, &request.message)
    })
    .await
}

#[tauri::command]
pub(super) async fn cancel_export(
    window: WebviewWindow,
    state: State<'_, AppState>,
    request: ExportCancelRequest,
) -> Result<(), DesktopError> {
    if let ExportCancelRequest::Task { task_id } = &request {
        let id = task_id.clone();
        with_buffer_release(&window, &state, &id, move |host| {
            host.export.cancel_export(request)
        })
        .await
    } else {
        let host = state.host.clone();
        run_blocking(move || host.export.cancel_export(request)).await
    }
}

#[tauri::command]
pub(super) async fn retry_export_cleanup(
    window: WebviewWindow,
    state: State<'_, AppState>,
    request: ExportTaskRequest,
) -> Result<(), DesktopError> {
    let id = request.task_id.clone();
    with_buffer_release(&window, &state, &id, move |host| {
        host.export.retry_cleanup(&request.task_id)
    })
    .await
}

#[tauri::command]
pub(super) async fn open_export_directory(
    state: State<'_, AppState>,
    request: ExportTaskRequest,
) -> Result<(), DesktopError> {
    let host = state.host.clone();
    run_blocking(move || host.export.open_export_directory(&request.task_id)).await
}

#[tauri::command]
pub(super) fn get_export_state(state: State<'_, AppState>) -> ExportTaskSnapshot {
    state.host.export.get_export_state()
}

#[tauri::command]
pub(super) async fn exit_after_export_cleanup(
    window: WebviewWindow,
    state: State<'_, AppState>,
    request: ExportTaskRequest,
) -> Result<(), DesktopError> {
    state
        .shutdown_in_progress
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .map_err(|_| {
            DesktopError::new(
                DesktopErrorCode::Conflict,
                "desktop is already shutting down",
            )
        })?;
    let host = state.host.clone();
    let result = run_blocking(move || host.allow_exit_from_cleanup_blocked(&request.task_id)).await;
    if let Err(error) = result {
        state.shutdown_in_progress.store(false, Ordering::Release);
        return Err(error);
    }
    #[cfg(windows)]
    let _ = release_inactive_buffers(window.app_handle(), &state).await;
    state.allow_close.store(true, Ordering::Release);
    if window.destroy().is_err() {
        window.app_handle().exit(0);
    }
    Ok(())
}

async fn with_buffer_release<T: Send + 'static>(
    window: &WebviewWindow,
    state: &AppState,
    task_id: &str,
    operation: impl FnOnce(Arc<DesktopHost>) -> Result<T, DesktopError> + Send + 'static,
) -> Result<T, DesktopError> {
    let host = state.host.clone();
    let result = run_blocking(move || operation(host)).await;
    #[cfg(windows)]
    if state.host.export.can_release_video_buffer(task_id) {
        let closed = state
            .shared_frames
            .close(window.app_handle(), task_id.to_owned())
            .await;
        if result.is_ok() {
            closed?;
        }
    }
    #[cfg(not(windows))]
    let _ = (window, task_id);
    result
}

#[cfg(windows)]
pub(super) async fn release_inactive_buffers(
    app: &tauri::AppHandle,
    state: &AppState,
) -> Result<(), DesktopError> {
    for id in state.shared_frames.task_ids() {
        if state.host.export.can_release_video_buffer(&id) {
            state.shared_frames.close(app, id).await?;
        }
    }
    Ok(())
}
