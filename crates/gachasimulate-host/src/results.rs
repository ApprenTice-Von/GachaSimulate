use std::{
    fs::{self, File, OpenOptions},
    io::{self, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Stdio},
    sync::{
        mpsc::{self, Receiver, TryRecvError},
        Arc, Mutex,
    },
    thread::{self, JoinHandle},
    time::Instant,
};

use gachasimulate_desktop_contract::{
    Analysis, ConfirmResultSessionRequest, ConfirmResultSessionResponse, DesktopError,
    DesktopErrorCode, DisplayConfig, DisplayTheme, ResultCandidateSession, SaveResultFieldsRequest,
    SavedResultFields, DISPLAY_CONFIG_JSON_BYTE_LIMIT,
};
use gachasimulate_types::{CancelToken, MAX_ANALYSIS_JSON_BYTES};

use crate::{
    desktop_error,
    files::{remove_if_present, save_temp_path, sidecar_path, unique_id},
    transport::{read_bounded, read_line, read_stderr, worker_command, PROCESS_POLL},
    HostConfig, SimulationHost,
};

pub struct ResultSessionHost {
    config: Arc<HostConfig>,
    simulation: SimulationHost,
    state: Mutex<ResultState>,
    analyzer: Mutex<Option<AnalyzerProcess>>,
    saves: Mutex<()>,
}

#[derive(Default)]
struct ResultState {
    pending: Option<Session>,
    active: Option<Session>,
    opening: Option<CancelToken>,
    stopping: bool,
}

struct Session {
    id: String,
    sidecar: PathBuf,
}

impl ResultSessionHost {
    pub fn active_session_id(&self) -> Option<String> {
        self.state
            .lock()
            .unwrap()
            .active
            .as_ref()
            .map(|session| session.id.clone())
    }

    /// Resolves the initial directory for the GSR file picker.
    /// Uses the currently active result's parent directory when still present;
    /// otherwise ensures and returns the default `results` directory.
    pub fn default_picker_directory(&self) -> Result<PathBuf, DesktopError> {
        let active_dir = {
            let state = self.state.lock().unwrap();
            state
                .active
                .as_ref()
                .and_then(|session| session.sidecar.parent().map(Path::to_path_buf))
        };
        if let Some(dir) = active_dir.filter(|dir| dir.is_dir()) {
            return Ok(dir);
        }
        fs::create_dir_all(&self.config.results_dir)
            .map_err(|error| desktop_error(DesktopErrorCode::Io, error))?;
        Ok(self.config.results_dir.clone())
    }

    pub(crate) fn new(config: Arc<HostConfig>, simulation: SimulationHost) -> Self {
        Self {
            config,
            simulation,
            state: Mutex::default(),
            analyzer: Mutex::default(),
            saves: Mutex::default(),
        }
    }

    /// Accepts the path returned by the shell's file picker.
    pub fn select_gsr_result(
        &self,
        path: Option<&Path>,
    ) -> Result<Option<ResultCandidateSession>, DesktopError> {
        self.select_gsr_result_with_default_theme(path, None)
    }

    /// Accepts the path returned by the shell's file picker and applies
    /// `default_theme` only when no sidecar exists on disk.
    pub fn select_gsr_result_with_default_theme(
        &self,
        path: Option<&Path>,
        default_theme: Option<DisplayTheme>,
    ) -> Result<Option<ResultCandidateSession>, DesktopError> {
        path.map(|path| self.open_gsr_path_with_default_theme(path, default_theme))
            .transpose()
    }

    pub fn open_simulation_result(&self) -> Result<ResultCandidateSession, DesktopError> {
        self.open_simulation_result_with_default_theme(None)
    }

    pub fn open_simulation_result_with_default_theme(
        &self,
        default_theme: Option<DisplayTheme>,
    ) -> Result<ResultCandidateSession, DesktopError> {
        let path = self
            .simulation
            .last_completed_result_path()
            .ok_or_else(|| {
                DesktopError::new(
                    DesktopErrorCode::NotFound,
                    "No simulation result has been committed",
                )
            })?;
        self.open_gsr_path_with_default_theme(&path, default_theme)
    }

    /// Runs the analyzer synchronously for the caller. Shell commands can run
    /// this on their blocking pool. New requests cancel any previous open.
    pub fn open_gsr_path(&self, path: &Path) -> Result<ResultCandidateSession, DesktopError> {
        self.open_gsr_path_with_default_theme(path, None)
    }

    /// Runs the analyzer synchronously for the caller, applying `default_theme`
    /// only when the GSR has no persisted DisplayConfig sidecar on disk.
    pub fn open_gsr_path_with_default_theme(
        &self,
        path: &Path,
        default_theme: Option<DisplayTheme>,
    ) -> Result<ResultCandidateSession, DesktopError> {
        if !path.is_absolute()
            || !path
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("gsr"))
        {
            return Err(DesktopError::new(
                DesktopErrorCode::InvalidRequest,
                "Expected an absolute .gsr file path",
            ));
        }
        let filename = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| {
                DesktopError::new(DesktopErrorCode::InvalidRequest, "Invalid GSR filename")
            })?;
        let cancel = CancelToken::new();
        {
            let mut state = self.state.lock().unwrap();
            require_running(&state)?;
            if let Some(previous) = state.opening.replace(cancel.clone()) {
                previous.cancel();
            }
            state.pending = None;
        }

        let mut analyzer = self.analyzer.lock().unwrap();
        check_open(&cancel)?;
        self.stop_analyzer(&mut analyzer);
        fs::metadata(path).map_err(|error| {
            let code = if error.kind() == io::ErrorKind::NotFound {
                DesktopErrorCode::NotFound
            } else {
                DesktopErrorCode::Io
            };
            desktop_error(code, error)
        })?;
        let analysis = self.analyze(path, &cancel, &mut analyzer)?;
        check_open(&cancel)?;

        let sidecar = sidecar_path(path);
        let display = read_sidecar(&sidecar)?.unwrap_or_else(|| {
            DisplayConfig::for_missing_sidecar_with_theme(
                &analysis.result_item.name,
                default_theme.unwrap_or_default(),
            )
        });
        let candidate = ResultCandidateSession {
            session_id: unique_id()
                .map_err(|error| desktop_error(DesktopErrorCode::Internal, error))?,
            filename: filename.to_owned(),
            fields: display.fields(),
            analysis,
            display,
        };
        candidate.validate_session_and_display()?;

        let mut state = self.state.lock().unwrap();
        check_open(&cancel)?;
        state.pending = Some(Session {
            id: candidate.session_id.clone(),
            sidecar,
        });
        state.opening = None;
        Ok(candidate)
    }

    pub fn confirm_result_session(
        &self,
        request: ConfirmResultSessionRequest,
    ) -> Result<ConfirmResultSessionResponse, DesktopError> {
        let mut state = self.state.lock().unwrap();
        require_running(&state)?;
        let confirmed = state
            .pending
            .as_ref()
            .is_some_and(|session| session.id == request.session_id);
        if confirmed {
            state.active = state.pending.take();
        }
        Ok(ConfirmResultSessionResponse {
            confirmed,
            active_session_id: state.active.as_ref().map(|session| session.id.clone()),
        })
    }

    pub fn save_result_fields(
        &self,
        request: SaveResultFieldsRequest,
    ) -> Result<SavedResultFields, DesktopError> {
        let _save = self.saves.lock().unwrap();
        let sidecar = {
            let state = self.state.lock().unwrap();
            require_session(&state, &request.session_id)?
                .sidecar
                .clone()
        };
        let display = DisplayConfig::from_fields(request.fields);
        let mut temp = prepare_sidecar(&sidecar, &display)?;

        let mut state = self.state.lock().unwrap();
        require_session(&state, &request.session_id)?;
        fs::rename(&temp.0, &sidecar)
            .map_err(|error| desktop_error(DesktopErrorCode::Sidecar, error))?;
        temp.0.clear();
        if state
            .pending
            .as_ref()
            .is_some_and(|pending| pending.sidecar == sidecar)
        {
            state.pending = None;
        }
        Ok(SavedResultFields {
            session_id: request.session_id,
            display,
        })
    }

    pub(crate) fn begin_shutdown(&self) {
        let mut state = self.state.lock().unwrap();
        state.stopping = true;
        if let Some(cancel) = state.opening.take() {
            cancel.cancel();
        }
    }

    pub(crate) fn finish_shutdown(&self) {
        let mut analyzer = self.analyzer.lock().unwrap();
        self.stop_analyzer(&mut analyzer);
        let _save = self.saves.lock().unwrap();
    }

    fn analyze(
        &self,
        path: &Path,
        cancel: &CancelToken,
        slot: &mut Option<AnalyzerProcess>,
    ) -> Result<Analysis, DesktopError> {
        check_open(cancel)?;
        let worker = AnalyzerProcess::start(&self.config.worker_binary_path, path)
            .map_err(|error| desktop_error(DesktopErrorCode::Analysis, error))?;
        let worker = slot.insert(worker);
        let mut output = None;
        loop {
            if cancel.is_cancelled() {
                self.stop_analyzer(slot);
                return Err(cancelled_open());
            }
            if output.is_none() {
                match worker.stdout.try_recv() {
                    Ok(Ok(bytes)) => output = Some(bytes),
                    Ok(Err(error)) => {
                        self.stop_analyzer(slot);
                        return Err(desktop_error(DesktopErrorCode::Analysis, error));
                    }
                    Err(TryRecvError::Disconnected) => {
                        self.stop_analyzer(slot);
                        return Err(DesktopError::new(
                            DesktopErrorCode::Analysis,
                            "Could not read analyzer stdout",
                        ));
                    }
                    Err(TryRecvError::Empty) => (),
                }
            }
            let status = match worker.child.try_wait() {
                Ok(status) => status,
                Err(error) => {
                    self.stop_analyzer(slot);
                    return Err(desktop_error(DesktopErrorCode::Analysis, error));
                }
            };
            if let Some(status) = status {
                let worker = slot.take().unwrap();
                let stderr = worker.stderr.join().unwrap_or_default();
                if !status.success() {
                    return Err(DesktopError::new(
                        DesktopErrorCode::Analysis,
                        if stderr.is_empty() {
                            format!("Analyzer exited with {status}")
                        } else {
                            stderr
                        },
                    ));
                }
                let bytes = match output {
                    Some(bytes) => bytes,
                    None => worker
                        .stdout
                        .recv()
                        .map_err(|error| desktop_error(DesktopErrorCode::Analysis, error))?
                        .map_err(|error| desktop_error(DesktopErrorCode::Analysis, error))?,
                };
                if bytes.first() != Some(&b'{') {
                    return Err(DesktopError::new(
                        DesktopErrorCode::Analysis,
                        "Analyzer must return an Analysis JSON object",
                    ));
                }
                let analysis: Analysis = serde_json::from_slice(&bytes)
                    .map_err(|error| desktop_error(DesktopErrorCode::Analysis, error))?;
                // AnalyzerProcess::start already bounded stdout to MAX_ANALYSIS_JSON_BYTES.
                analysis
                    .validate_semantics()
                    .map_err(|error| desktop_error(DesktopErrorCode::Analysis, error))?;
                return Ok(analysis);
            }
            thread::sleep(PROCESS_POLL);
        }
    }

    fn stop_analyzer(&self, slot: &mut Option<AnalyzerProcess>) {
        let Some(mut worker) = slot.take() else {
            return;
        };
        let exited = match worker.child.try_wait() {
            Ok(Some(_)) => true,
            Ok(None) => {
                if let Err(error) = worker.child.kill() {
                    eprintln!("[gachasimulate-host] Could not force-kill analyzer: {error}");
                }
                let start = Instant::now();
                let mut reaped = false;
                while start.elapsed() < self.config.force_kill_timeout {
                    match worker.child.try_wait() {
                        Ok(Some(_)) => {
                            reaped = true;
                            break;
                        }
                        Ok(None) => thread::sleep(PROCESS_POLL),
                        Err(error) => {
                            eprintln!("[gachasimulate-host] Could not wait for analyzer: {error}");
                            break;
                        }
                    }
                }
                if !reaped {
                    eprintln!("[gachasimulate-host] Analyzer did not exit after force kill");
                }
                reaped
            }
            Err(error) => {
                eprintln!("[gachasimulate-host] Could not poll analyzer status: {error}");
                false
            }
        };
        if exited {
            let _ = worker.stdout.recv();
            let _ = worker.stderr.join();
        }
    }
}

struct AnalyzerProcess {
    child: Child,
    stdout: Receiver<io::Result<Vec<u8>>>,
    stderr: JoinHandle<String>,
}

impl AnalyzerProcess {
    fn start(binary: &Path, path: &Path) -> io::Result<Self> {
        let mut child = worker_command(binary)
            .args(["analyze", "--input"])
            .arg(path)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        let output = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        let (send, stdout) = mpsc::channel();
        thread::spawn(move || {
            let mut output = BufReader::new(output);
            let result = read_line(&mut output, MAX_ANALYSIS_JSON_BYTES).and_then(|line| {
                let mut extra = [0];
                if output.read(&mut extra)? != 0 {
                    return Err(io::Error::other(
                        "Analyzer returned more than one JSON line",
                    ));
                }
                Ok(line.unwrap_or_default())
            });
            let _ = send.send(result);
        });
        Ok(Self {
            child,
            stdout,
            stderr: thread::spawn(move || read_stderr(stderr)),
        })
    }
}

fn read_sidecar(path: &Path) -> Result<Option<DisplayConfig>, DesktopError> {
    let sidecar_error = |error| desktop_error(DesktopErrorCode::Sidecar, error);
    match fs::metadata(path) {
        Ok(metadata) if metadata.is_file() => (),
        Ok(_) => {
            return Err(DesktopError::new(
                DesktopErrorCode::Sidecar,
                "DisplayConfig sidecar must be a file",
            ))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            // A dangling sidecar symlink still occupies the sidecar path.
            return match fs::symlink_metadata(path) {
                Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
                _ => Err(sidecar_error(error)),
            };
        }
        Err(error) => return Err(sidecar_error(error)),
    }
    let file = File::open(path).map_err(sidecar_error)?;
    let bytes = read_bounded(file, DISPLAY_CONFIG_JSON_BYTE_LIMIT).map_err(sidecar_error)?;
    DisplayConfig::from_sidecar_json(&bytes).map(Some)
}

struct SidecarTemp(PathBuf);

impl Drop for SidecarTemp {
    fn drop(&mut self) {
        if !self.0.as_os_str().is_empty() {
            let _ = remove_if_present(&self.0);
        }
    }
}

fn prepare_sidecar(path: &Path, display: &DisplayConfig) -> Result<SidecarTemp, DesktopError> {
    display.validate()?;
    let sidecar_error = |error| desktop_error(DesktopErrorCode::Sidecar, error);
    let mut json = serde_json::to_string_pretty(display)
        .map_err(|error| desktop_error(DesktopErrorCode::Sidecar, error))?;
    json.push('\n');
    if json.len() > DISPLAY_CONFIG_JSON_BYTE_LIMIT {
        json = serde_json::to_string(display)
            .map_err(|error| desktop_error(DesktopErrorCode::Sidecar, error))?;
        if json.len() > DISPLAY_CONFIG_JSON_BYTE_LIMIT {
            return Err(DesktopError::new(
                DesktopErrorCode::Sidecar,
                "DisplayConfig sidecar exceeds 16 MiB",
            ));
        }
    }
    let path = save_temp_path(path).map_err(sidecar_error)?;
    let file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&path)
        .map_err(sidecar_error)?;
    let temp = SidecarTemp(path);
    // Drop the file handle before the cleanup guard, including on write errors.
    let mut file = file;
    file.write_all(json.as_bytes())
        .and_then(|()| file.flush())
        .and_then(|()| file.sync_all())
        .map_err(sidecar_error)?;
    Ok(temp)
}

fn require_running(state: &ResultState) -> Result<(), DesktopError> {
    if state.stopping {
        Err(DesktopError::new(
            DesktopErrorCode::Conflict,
            "Desktop host is shutting down",
        ))
    } else {
        Ok(())
    }
}

fn require_session<'a>(state: &'a ResultState, id: &str) -> Result<&'a Session, DesktopError> {
    require_running(state)?;
    state
        .active
        .as_ref()
        .filter(|session| session.id == id)
        .ok_or_else(|| {
            DesktopError::new(
                DesktopErrorCode::Conflict,
                "Result session is no longer active",
            )
        })
}

fn check_open(cancel: &CancelToken) -> Result<(), DesktopError> {
    if cancel.is_cancelled() {
        Err(cancelled_open())
    } else {
        Ok(())
    }
}

fn cancelled_open() -> DesktopError {
    DesktopError::new(DesktopErrorCode::Cancelled, "Result opening was cancelled")
}
