mod commands;
mod events;
mod memstats;
mod state;

use std::sync::Mutex;

/// Roll the log at 5 MB and keep ten archives — about 50 MB, which covers a
/// full service at the ~1-2 KB/s the transcription path produces.
const LOG_MAX_FILE_SIZE: u128 = 5_000_000;
const LOG_ARCHIVE_COUNT: usize = 10;

/// Route panics through `log` so they reach the log file.
///
/// Without this a panic only reaches stderr, which is discarded in a bundled
/// app — so the single most useful thing a crash report could contain was the
/// one thing missing from it.
fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let location = info
            .location()
            .map_or_else(|| "unknown location".to_string(), ToString::to_string);
        log::error!("[PANIC] at {location}: {info}");
        previous(info);
    }));
}

#[expect(clippy::too_many_lines, reason = "app setup is inherently complex")]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Load .env file — try src-tauri/.env first, then project root ../.env
    dotenvy::dotenv().ok();
    dotenvy::from_filename("../.env").ok();
    install_panic_hook();
    tauri::Builder::default()
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(tauri_plugin_log::log::LevelFilter::Info)
                // Memory sampling is for leak-hunting, not bug reports. Keep it
                // on stdout in dev but out of the file users send us.
                .level_for("rhema_lib::memstats", tauri_plugin_log::log::LevelFilter::Warn)
                // ONNX Runtime logs one line per tensor allocation while
                // loading the embedder ("Reserving memory in BFCArena for Cpu
                // size: N"). That was 93% of the very first real export — 670 KB
                // of allocator trace burying 46 KB of signal. Warnings and
                // errors from it still come through.
                .level_for("ort", tauri_plugin_log::log::LevelFilter::Warn)
                .targets([
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir {
                        file_name: Some("rhema".into()),
                    }),
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Webview),
                ])
                // The stock 40 KB / KeepOne default *deletes* the previous file,
                // which left well under an hour of history — useless for
                // diagnosing a service that went wrong. Roll at 5 MB and keep
                // ten archives (~50 MB) so a whole service stays exportable.
                .max_file_size(LOG_MAX_FILE_SIZE)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(
                    LOG_ARCHIVE_COUNT,
                ))
                // Our own formatter rather than `.timezone_strategy()`, which
                // installs one that also swaps the field order. Milliseconds
                // matter: the [LAT] marks measure detection latency, and whole
                // seconds throw that away. Times are UTC so reports from
                // different machines line up.
                .format(|out, message, record| {
                    let now = tauri_plugin_log::TimezoneStrategy::UseUtc.get_now();
                    out.finish(format_args!(
                        "[{:04}-{:02}-{:02}][{:02}:{:02}:{:02}.{:03}][{}][{}] {}",
                        now.year(),
                        u8::from(now.month()),
                        now.day(),
                        now.hour(),
                        now.minute(),
                        now.second(),
                        now.millisecond(),
                        record.target(),
                        record.level(),
                        message
                    ));
                })
                .build(),
        )
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Mutex::new(state::AppState::new()))
        .manage(Mutex::new(rhema_detection::DetectionPipeline::new()))
        .manage(Mutex::new(commands::song_detection::SongDetectionState::new()))
        .manage(Mutex::new(rhema_broadcast::ndi::NdiRuntime::default()))
        .manage(Mutex::new(rhema_detection::DirectDetector::new()))
        .manage(Mutex::new(rhema_detection::DetectionMerger::new()))
        .manage(Mutex::new(rhema_detection::ReadingMode::new()))
        .manage(Mutex::new(rhema_detection::ConcordanceDetector::new()))
        .manage(Mutex::new(commands::remote::OscRuntime::new()))
        .manage(Mutex::new(commands::remote::HttpRuntime::new()))
        .invoke_handler(tauri::generate_handler![
            commands::bible::list_translations,
            commands::bible::list_books,
            commands::bible::get_chapter,
            commands::bible::get_verse,
            commands::bible::search_verses,
            commands::bible::get_translation_verses_for_search,
            commands::bible::get_cross_references,
            commands::bible::get_active_translation,
            commands::bible::set_active_translation,
            commands::bible::import_bible_translation,
            commands::bible::delete_user_translation,
            commands::concordance::get_concordance_entry,
            commands::concordance::search_concordance,
            commands::concordance::detect_concordance_words,
            commands::diagnostics::export_diagnostics,
            commands::detection::detect_verses,
            commands::song_detection::detect_songs,
            commands::detection::detection_status,
            commands::detection::ui_mark,
            commands::detection::semantic_search,
            commands::detection::reading_mode_status,
            commands::detection::stop_reading_mode,
            commands::audio::get_audio_devices,
            commands::audio::start_audio_test,
            commands::audio::stop_audio_test,
            commands::stt::start_transcription,
            commands::stt::stop_transcription,
            commands::broadcast::list_monitors,
            commands::broadcast::ensure_broadcast_window,
            commands::broadcast::open_broadcast_window,
            commands::broadcast::close_broadcast_window,
            commands::broadcast::start_ndi,
            commands::broadcast::stop_ndi,
            commands::broadcast::get_ndi_status,
            commands::broadcast::push_ndi_frame,
            commands::fonts::list_system_fonts,
            commands::media::allow_media_files,
            commands::remote::start_osc,
            commands::remote::stop_osc,
            commands::remote::get_osc_status,
            commands::remote::start_http,
            commands::remote::stop_http,
            commands::remote::get_http_status,
            commands::remote::update_remote_status,
            commands::songs::list_songs,
            commands::songs::get_song,
            commands::songs::create_song,
            commands::songs::update_song,
            commands::songs::update_section_lyrics,
            commands::songs::search_songs,
            commands::songs::search_songs_by_title,
            commands::songs::preview_song_import,
            commands::songs::run_song_import,
        ])
        .on_window_event(commands::broadcast::handle_output_window_event)
        .setup(|app| {
            use tauri::Manager;

            memstats::spawn();

            // Point the NDI runtime at the bundled resource dir (production).
            // The source-checkout path stays as a fallback inside the crate.
            if let Ok(resource_dir) = app.path().resource_dir() {
                let managed_ndi = app.state::<Mutex<rhema_broadcast::ndi::NdiRuntime>>();
                let mut ndi = managed_ndi.lock().unwrap();
                ndi.set_library_search_dirs(vec![resource_dir]);
            }

            // Try resource dir first (production), then dev fallback
            let db_path = app
                .path()
                .resource_dir()
                .map(|p| p.join("rhema.db"))
                .ok()
                .filter(|p| p.exists())
                .unwrap_or_else(|| {
                    std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                        .join("../data/rhema.db")
                });

            if db_path.exists() {
                let user_db_path = app
                    .path()
                    .app_data_dir()
                    .ok()
                    .map(|p| p.join("user_bibles.db"));

                let bible_db = rhema_bible::BibleDb::open_with_user_db(&db_path, user_db_path.as_deref())
                    .expect("Failed to open Bible database");

                // Songs live in their own writable database in the app data folder
                // (the bundled database is read-only and also holds the Bible).
                // First run copies the bundled songs across; the bundled file is never written.
                let songs_db_path = app
                    .path()
                    .app_data_dir()
                    .ok()
                    .map(|p| p.join("songs.db"));
                let songs_db = match songs_db_path.as_deref() {
                    Some(user_path) => rhema_songs::SongsDb::open_user_db(user_path, Some(&db_path))
                        .map_err(|e| log::error!("Failed to open songs database {}: {e}", user_path.display()))
                        .ok(),
                    None => {
                        log::error!("No app data folder available; songs cannot be saved or imported");
                        None
                    }
                };

                let managed_state = app.state::<Mutex<state::AppState>>();
                let mut state = managed_state.lock().unwrap();
                state.bible_db = Some(bible_db);
                state.songs_db = songs_db;
                drop(state);
                log::info!("Bible database loaded from {}", db_path.display());
                log::info!("Songs database ready (user copy in app data; bundled seed {})", db_path.display());
            } else {
                log::warn!("Bible database not found at {}", db_path.display());
            }

            // Optional, and slow: reading the model can also wait on a macOS
            // folder permission prompt. Keep it off the main thread, which has
            // to finish `setup` before the window can appear.
            let handle = app.handle().clone();
            std::thread::Builder::new()
                .name("semantic-loader".into())
                .spawn(move || load_semantic_search(&handle))?;

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

/// Files the optional embedding search needs.
#[derive(Debug, PartialEq, Eq)]
struct SemanticAssets {
    model: std::path::PathBuf,
    tokenizer: std::path::PathBuf,
    embeddings: std::path::PathBuf,
    ids: std::path::PathBuf,
}

impl SemanticAssets {
    /// The files under `base_dir`, if all are there and the index has verses.
    ///
    /// Only looks at file details, never opens one: opening is what makes
    /// macOS ask for folder access, and the model is no use without an index.
    fn find(base_dir: &std::path::Path) -> Option<Self> {
        let has_data =
            |path: &std::path::Path| std::fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() > 0);

        // Prefer the INT8 quantized model (~571MB) over FP32 (~2.4GB)
        let model = [
            "models/qwen3-embedding-0.6b-int8/model_quantized.onnx",
            "models/qwen3-embedding-0.6b/model.onnx",
        ]
        .iter()
        .map(|file| base_dir.join(file))
        .find(|path| has_data(path))?;
        let assets = Self {
            model,
            tokenizer: base_dir.join("models/qwen3-embedding-0.6b/tokenizer.json"),
            embeddings: base_dir.join("embeddings/kjv-qwen3-0.6b.bin"),
            ids: base_dir.join("embeddings/kjv-qwen3-0.6b-ids.bin"),
        };
        let complete = [&assets.tokenizer, &assets.embeddings, &assets.ids]
            .into_iter()
            .all(|path| has_data(path));
        complete.then_some(assets)
    }
}

/// Load the embedding model and verse index, if installed, and switch
/// semantic search on. Until then search runs on keywords and references.
fn load_semantic_search(app: &tauri::AppHandle) {
    use rhema_detection::semantic::embedder::TextEmbedder;
    use rhema_detection::semantic::index::VectorIndex;
    use tauri::Manager;

    let base_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
    let Some(assets) = SemanticAssets::find(&base_dir) else {
        log::info!(
            "Embedding re-ranking not installed (optional) — keyword + reference \
             search fully functional. Opt in with 'bun run setup:all --with-embedding'."
        );
        return;
    };

    log::info!("Loading embedding model {}", assets.model.display());
    let embedder = match rhema_detection::OnnxEmbedder::load(&assets.model, &assets.tokenizer) {
        Ok(embedder) => embedder,
        Err(e) => {
            log::warn!("Failed to load ONNX model: {e}");
            return;
        }
    };
    log::info!("ONNX embedding model loaded");

    let dim = embedder.dimension();
    let index = match rhema_detection::HnswVectorIndex::load(&assets.embeddings, &assets.ids, dim) {
        Ok(index) => index,
        Err(e) => {
            log::warn!("Failed to load verse embeddings: {e}");
            return;
        }
    };
    log::info!("Verse embeddings loaded ({} vectors)", index.len());

    if let Some(warning) = check_embedding_provenance(&assets.embeddings, &assets.model) {
        // Surface in the UI (warning banner via detection_status).
        set_embedding_warning(app, warning);
    }

    // Lock only for the swap, so detection is never held up by the loading.
    app.state::<Mutex<rhema_detection::DetectionPipeline>>()
        .lock()
        .unwrap()
        .set_semantic(rhema_detection::SemanticDetector::new(
            Box::new(embedder),
            Box::new(index),
        ));

    // The sidecar can be missing (indexes built before it existed) or wrong —
    // verify EMPIRICALLY in the background: a matched index finds a verse's own
    // text at ~1.0 similarity; the historical mismatched index scored ~0.65.
    spawn_embedding_self_check(app.clone());
}

/// Store an embedding warning in `AppState` (read by `detection_status`)
/// and push it to the webview so the banner appears without a reload.
fn set_embedding_warning(app: &tauri::AppHandle, warning: String) {
    use tauri::{Emitter, Manager};
    let managed_state = app.state::<Mutex<state::AppState>>();
    managed_state.lock().unwrap().embedding_warning = Some(warning.clone());
    let _ = app.emit("embedding_warning", warning);
}

/// Empirical index verification, run in the background after startup.
///
/// Embeds one known verse's exact KJV text and asks the index for its
/// nearest neighbour. A healthy index returns that same verse at ~1.0
/// cosine; the historical mismatched index (built with a different
/// model/pooling) scored ~0.65. This needs no provenance sidecar, so it
/// catches the most common broken state in the wild: an old index with no
/// `meta.json` at all.
fn spawn_embedding_self_check(app: tauri::AppHandle) {
    use tauri::Manager;
    tauri::async_runtime::spawn(async move {
        let _ = tokio::task::spawn_blocking(move || {
            // John 3:16 KJV — present in every index build.
            let (verse_id, verse_text) = {
                let managed_state = app.state::<Mutex<state::AppState>>();
                let app_state = managed_state.lock().unwrap();
                let Some(db) = app_state.bible_db.as_ref() else { return };
                match db.get_verse(1, 43, 3, 16) {
                    Ok(Some(v)) => (v.id, v.text),
                    _ => return,
                }
            };

            let top_hit = {
                let managed_pipeline =
                    app.state::<Mutex<rhema_detection::DetectionPipeline>>();
                let mut pipeline = managed_pipeline.lock().unwrap();
                if !pipeline.has_semantic() {
                    return;
                }
                pipeline.semantic_search(&verse_text, 1).into_iter().next()
            };

            match top_hit {
                Some((id, similarity)) if id == verse_id && similarity >= 0.98 => {
                    log::info!(
                        "Embedding index self-check OK (self-similarity {similarity:.4})"
                    );
                }
                other => {
                    let observed = other.map_or_else(
                        || "no result".to_string(),
                        |(id, sim)| format!("verse_id {id} at {sim:.2}"),
                    );
                    let warning = format!(
                        "Semantic search index failed verification: a test verse should \
                         match its own embedding at ~1.0 similarity but returned {observed}. \
                         The index was built with a different model than the app is running, \
                         so semantic results will be unreliable. Fix: delete \
                         embeddings/kjv-qwen3-0.6b* and run `bun run setup:all --with-embedding`."
                    );
                    log::warn!("{warning}");
                    set_embedding_warning(&app, warning);
                }
            }
        })
        .await;
    });
}

/// Compare the embeddings' provenance sidecar (written by the precompute
/// bin) against the ONNX model actually loaded. A mismatched index silently
/// wrecks vector-search accuracy — the shipped pre-2025 index scored
/// cosine ~0.65 against its own verses because it was built with a
/// different model/prefix than the runtime.
///
/// Returns a user-facing warning message when the index provably mismatches
/// the loaded model (surfaced as a UI banner); `None` otherwise.
fn check_embedding_provenance(
    embeddings_path: &std::path::Path,
    model_path: &std::path::Path,
) -> Option<String> {
    let meta_path = embeddings_path.with_extension("meta.json");
    // Missing/unreadable sidecar is informational only (e.g. assets built
    // before the sidecar existed). The loud warning is reserved for the one
    // real hazard: an index provably built with a DIFFERENT model.
    let Ok(raw) = std::fs::read_to_string(&meta_path) else {
        log::info!(
            "No embeddings provenance sidecar at {} — cannot verify the index matches the model. \
             Regenerating refreshes it: 'bun run setup:all --with-embedding'.",
            meta_path.display()
        );
        return None;
    };
    let Ok(meta) = serde_json::from_str::<serde_json::Value>(&raw) else {
        log::info!("Unreadable embeddings provenance sidecar at {}", meta_path.display());
        return None;
    };
    let index_model = meta.get("model_file").and_then(|v| v.as_str()).unwrap_or("");
    let loaded_model = model_path
        .file_name()
        .map(|f| f.to_string_lossy().into_owned())
        .unwrap_or_default();
    if index_model == loaded_model {
        log::info!("Embeddings provenance OK (model: {loaded_model})");
        None
    } else {
        let warning = format!(
            "Semantic search index mismatch: the verse embeddings were built with \
             \"{index_model}\" but the app loaded \"{loaded_model}\", so semantic results \
             will be unreliable. Fix: delete embeddings/kjv-qwen3-0.6b* and run \
             `bun run setup:all --with-embedding`."
        );
        log::warn!("{warning}");
        Some(warning)
    }
}

#[cfg(test)]
mod tests {
    use super::SemanticAssets;
    use std::path::{Path, PathBuf};

    const INT8: &str = "models/qwen3-embedding-0.6b-int8/model_quantized.onnx";
    const FP32: &str = "models/qwen3-embedding-0.6b/model.onnx";
    const TOKENIZER: &str = "models/qwen3-embedding-0.6b/tokenizer.json";
    const EMBEDDINGS: &str = "embeddings/kjv-qwen3-0.6b.bin";
    const IDS: &str = "embeddings/kjv-qwen3-0.6b-ids.bin";

    /// A folder that is removed when the test ends.
    struct Folder(PathBuf);

    impl Folder {
        fn with(name: &str, files: &[&str]) -> Self {
            let dir = std::env::temp_dir()
                .join(format!("rhema-semantic-{name}-{}", std::process::id()));
            let folder = Self(dir);
            for file in files {
                folder.write(file, b"data");
            }
            folder
        }

        fn write(&self, file: &str, contents: &[u8]) {
            let path = self.0.join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, contents).unwrap();
        }

        fn model(&self) -> Option<PathBuf> {
            SemanticAssets::find(&self.0).map(|assets| assets.model)
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn prefers_the_quantized_model() {
        let folder = Folder::with("int8", &[INT8, FP32, TOKENIZER, EMBEDDINGS, IDS]);
        assert_eq!(folder.model(), Some(folder.0.join(INT8)));
    }

    #[test]
    fn falls_back_to_the_full_model() {
        let folder = Folder::with("fp32", &[FP32, TOKENIZER, EMBEDDINGS, IDS]);
        assert_eq!(folder.model(), Some(folder.0.join(FP32)));
    }

    #[test]
    fn skips_the_model_when_the_index_is_empty() {
        let folder = Folder::with("empty", &[INT8, TOKENIZER, EMBEDDINGS, IDS]);
        folder.write(EMBEDDINGS, b"");
        assert_eq!(folder.model(), None);
    }

    #[test]
    fn skips_the_model_when_a_file_is_missing() {
        let folder = Folder::with("missing", &[INT8, TOKENIZER, EMBEDDINGS]);
        assert_eq!(folder.model(), None);
        assert_eq!(SemanticAssets::find(Path::new("/nonexistent")), None);
    }
}
